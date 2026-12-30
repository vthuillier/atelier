// Le pilote automatique : un agent Ollama qui essaie des réglages, les mesure, les fait juger,
// et ne garde un réglage que s'il bat nettement celui en place, sur deux graines différentes.
// Il ne modifie jamais le code, ne télécharge rien et ne supprime rien : il écrit seulement
// config/models.tuned.json (supprimable à tout moment) et son journal dans data/tuner/.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT, TUNED_PRESETS, loadBasePresets, type MediaKind, type Preset, type Settings } from '../config.ts';
import type { DrawThingsClient } from '../providers/drawthings/client.ts';
import { OllamaClient } from '../providers/ollama/client.ts';
import { buildPreset, defaults, keyOf, mutate, overlayFor, sanitize, type Candidate, type Variant } from './space.ts';
import { contactSheet, measure, type Metrics } from './metrics.ts';
import { judge, ollamaJson, type Verdict } from './judge.ts';
import { renderCase, type BenchCase } from './runner.ts';
import { scoreOf, type Weights } from './score.ts';

export interface Target {
  kind: MediaKind;
  description: string;
  video: boolean;
  /** Durée de calcul visée par cas (au-delà, la note baisse) et durée maximale (au-delà, échec). */
  targetRenderSeconds: number;
  maxRenderSeconds: number;
  cases: BenchCase[];
  variants: Record<string, Variant>;
  champion: Candidate;
}

export interface TunerConfig {
  idleMinutes: number;
  pauseMinutes: number;
  promoteMargin: number;
  judgeRepeats: number;
  atelierUrl: string;
  seeds: [number, number];
  weights: Weights;
  targets: Record<string, Target>;
}

export interface Trial {
  at: string;
  target: string;
  key: string;
  candidate: Candidate;
  case: string;
  seed: number;
  file?: string;
  seconds?: number;
  metrics?: Metrics;
  verdict?: Verdict;
  score: number;
  error?: string;
}

interface Promotion {
  at: string;
  target: string;
  from: Candidate;
  to: Candidate;
  before: number;
  after: number;
  previousOverlay: unknown;
}

interface State {
  champions: Record<string, Candidate>;
  next: number;
  promotions: Promotion[];
}

/** Levée quand Atelier a besoin de Draw Things : l'essai en cours est abandonné, sans être noté. */
export class Yielded extends Error {}

export const TUNER_DIR = resolve(ROOT, 'data/tuner');
const JOURNAL = join(TUNER_DIR, 'journal.jsonl');
const STATE = join(TUNER_DIR, 'state.json');
const REPORT = join(TUNER_DIR, 'RAPPORT.md');

export function loadTunerConfig(): TunerConfig {
  const data = JSON.parse(readFileSync(resolve(ROOT, 'config/tuner.json'), 'utf8')) as TunerConfig & { $comment?: string };
  delete data.$comment;
  return data;
}

function writeAtomic(file: string, content: string) {
  writeFileSync(`${file}.tmp`, content);
  renameSync(`${file}.tmp`, file);
}

const log = (...args: unknown[]) => console.log(new Date().toLocaleString('fr-FR'), '·', ...args);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : -Infinity);

export class Autopilot {
  private readonly trials = new Map<string, Trial>();
  private state: State;

  private readonly settings: Settings;
  private readonly config: TunerConfig;
  private readonly drawThings: DrawThingsClient;
  private readonly ollama: OllamaClient;

  constructor(settings: Settings, config: TunerConfig, drawThings: DrawThingsClient) {
    this.settings = settings;
    this.config = config;
    this.drawThings = drawThings;
    this.ollama = new OllamaClient(settings.ollama);
    mkdirSync(TUNER_DIR, { recursive: true });
    if (existsSync(JOURNAL)) {
      for (const line of readFileSync(JOURNAL, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const t = JSON.parse(line) as Trial;
          this.trials.set(`${t.target}|${t.key}|${t.case}|${t.seed}`, t);
        } catch {
          // ligne abîmée (arrêt brutal pendant l'écriture) : ignorée
        }
      }
    }
    this.state = existsSync(STATE)
      ? (JSON.parse(readFileSync(STATE, 'utf8')) as State)
      : { champions: {}, next: 0, promotions: [] };
  }

  champion(target: string): Candidate {
    return this.state.champions[target] ?? this.config.targets[target]!.champion;
  }

  // ——— Coordination avec Atelier et avec l'utilisateur ———

  async atelierBusy(): Promise<boolean> {
    try {
      const res = await fetch(new URL('/api/busy', this.config.atelierUrl), { signal: AbortSignal.timeout(2000) });
      return ((await res.json()) as { busy?: boolean }).busy === true;
    } catch {
      return false; // Atelier éteint : personne n'attend Draw Things
    }
  }

  // ——— Un cycle : mesurer le champion, essayer un candidat, promouvoir s'il gagne ———

  /** Exécute un cycle sur la cible suivante (à tour de rôle). Renvoie un résumé lisible. */
  async cycle(only?: string): Promise<string> {
    const names = Object.keys(this.config.targets);
    const name = only ?? names[this.state.next % names.length]!;
    if (!only) this.state.next = (this.state.next + 1) % names.length;
    this.saveState();
    const target = this.config.targets[name];
    if (!target) throw new Error(`Cible inconnue : ${name}`);

    const available = await this.availableVariants(target);
    const champion = this.champion(name);
    if (!available.has(champion.variant)) return `${name} : modèle du réglage actuel introuvable, cible ignorée`;

    const [s1, s2] = this.config.seeds;
    const champ1 = await this.evaluate(name, champion, s1);
    const candidate = await this.propose(name, available);
    if (!candidate) return `${name} : plus rien de nouveau à essayer autour du réglage actuel`;
    log(`${name} : essai ${keyOf(candidate)}`);
    const cand1 = await this.evaluate(name, candidate, s1);
    let summary = `${name} : ${keyOf(candidate)} → ${fmt(cand1)} (actuel ${fmt(champ1)})`;
    if (cand1 > champ1 + this.config.promoteMargin) {
      log(`${name} : prometteur, confirmation avec une seconde graine`);
      const champ2 = await this.evaluate(name, champion, s2);
      const cand2 = await this.evaluate(name, candidate, s2);
      const before = (champ1 + champ2) / 2;
      const after = (cand1 + cand2) / 2;
      if (after > before + this.config.promoteMargin) {
        this.promote(name, champion, candidate, before, after);
        summary += ` — ADOPTÉ (${fmt(before)} → ${fmt(after)} sur deux graines)`;
      } else summary += ` — non confirmé (${fmt(after)} contre ${fmt(before)})`;
    }
    this.writeReport();
    return summary;
  }

  /** Variantes dont tous les fichiers sont déjà installés (le pilote ne télécharge jamais rien). */
  private async availableVariants(target: Target): Promise<Set<string>> {
    const files = new Set(await this.drawThings.listFiles());
    const base = loadBasePresets(this.settings)[target.kind];
    const ok = new Set<string>();
    for (const [name, variant] of Object.entries(target.variants)) {
      const p = { ...base, ...variant.preset } as Preset;
      const needed = [...(p.requires ?? [p.model]), ...(p.refiner ? [p.refiner.model] : []), ...(p.loras ?? []).map((l) => l.file)];
      if (needed.every((f) => files.has(f))) ok.add(name);
    }
    return ok;
  }

  /** Note moyenne d'un candidat sur tous les cas, pour une graine (résultats déjà connus réutilisés). */
  private async evaluate(name: string, candidate: Candidate, seed: number): Promise<number> {
    const target = this.config.targets[name]!;
    const key = keyOf(candidate);
    const scores: number[] = [];
    for (const bench of target.cases) {
      const id = `${name}|${key}|${bench.name}|${seed}`;
      const trial = this.trials.get(id) ?? (await this.runTrial(name, target, candidate, bench, seed));
      scores.push(trial.score);
    }
    return scores.some((s) => !Number.isFinite(s)) ? -Infinity : mean(scores);
  }

  private async runTrial(name: string, target: Target, candidate: Candidate, bench: BenchCase, seed: number): Promise<Trial> {
    const variant = target.variants[candidate.variant]!;
    const preset = buildPreset(loadBasePresets(this.settings)[target.kind], variant, candidate.params);
    const key = keyOf(candidate);
    const dir = join(TUNER_DIR, 'essais', name);
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '');
    const file = join(dir, `${stamp}-${bench.name}-${seed}.${target.video ? 'mp4' : 'png'}`);
    const trial: Trial = { at: new Date().toISOString(), target: name, key, candidate, case: bench.name, seed, score: -Infinity };

    await this.ollama.unload(); // 16 Go : le modèle de langage libère la mémoire pendant le calcul
    const abort = new AbortController();
    let yielded = false;
    const watch = setInterval(() => {
      void this.atelierBusy().then((busy) => {
        if (busy && !abort.signal.aborted) {
          yielded = true;
          abort.abort();
        }
      });
    }, 5000);
    const timeout = setTimeout(() => abort.abort(), target.maxRenderSeconds * 1000);
    let rendered: { seconds: number; frames: number } | null = null;
    try {
      log(`${name} : calcul « ${bench.name} » (graine ${seed})`);
      rendered = await renderCase(this.drawThings, preset, bench, seed, file, target.video, abort.signal);
    } catch (error) {
      if (yielded) throw new Yielded('Atelier a besoin de Draw Things');
      trial.error = abort.signal.aborted ? `trop long (> ${target.maxRenderSeconds} s)` : error instanceof Error ? error.message : String(error);
      log(`${name} : échec « ${bench.name} » : ${trial.error}`);
    } finally {
      clearInterval(watch);
      clearTimeout(timeout);
    }
    if (rendered) {
      // Une panne de mesure ou du juge n'est pas la faute du réglage : on lève l'erreur sans rien enregistrer.
      const metrics = await measure(file, target.video);
      const sheet = await contactSheet(file, target.video, rendered.frames);
      const verdict = await judge(this.settings.ollama, sheet, bench.prompt, target.video, this.config.judgeRepeats);
      Object.assign(trial, { file: file.slice(ROOT.length + 1), seconds: Math.round(rendered.seconds), metrics, verdict });
      trial.score = scoreOf(this.config.weights, verdict, metrics, rendered.seconds, target.targetRenderSeconds, target.video);
      log(`${name} : « ${bench.name} » ${Math.round(rendered.seconds)} s, note ${fmt(trial.score)} — ${verdict.comment}`);
    }
    this.trials.set(`${name}|${key}|${bench.name}|${seed}`, trial);
    appendFileSync(JOURNAL, `${JSON.stringify({ ...trial, score: Number.isFinite(trial.score) ? trial.score : null })}\n`);
    return trial;
  }

  // ——— Choisir le prochain essai ———

  private history(name: string) {
    const byKey = new Map<string, Trial[]>();
    for (const t of this.trials.values()) {
      if (t.target !== name || t.seed !== this.config.seeds[0]) continue;
      byKey.set(t.key, [...(byKey.get(t.key) ?? []), t]);
    }
    return [...byKey.values()].map((ts) => ({
      candidate: ts[0]!.candidate,
      score: ts.some((t) => !Number.isFinite(t.score) || t.score === null) ? null : mean(ts.map((t) => t.score)),
      seconds: Math.round(mean(ts.map((t) => t.seconds ?? 0))),
      notes: ts.map((t) => t.error ?? t.verdict?.comment ?? '').join(' / ').slice(0, 200),
    }));
  }

  private async propose(name: string, available: Set<string>): Promise<Candidate | null> {
    const target = this.config.targets[name]!;
    const variants = Object.fromEntries(Object.entries(target.variants).filter(([v]) => available.has(v)));
    const champion = this.champion(name);
    const tried = new Set(this.history(name).map((h) => keyOf(h.candidate)));
    tried.add(keyOf(champion));

    // 1. Toute variante installée est essayée au moins une fois avec ses réglages d'origine.
    for (const [v, variant] of Object.entries(variants)) {
      const c = { variant: v, params: defaults(variant) };
      if (![...tried].some((k) => k.startsWith(`${v}:`))) return c;
    }
    // 2. Un essai sur trois : petit pas au hasard autour du réglage actuel (évite de tourner en rond).
    const explore = (this.history(name).length % 3) === 2;
    if (!explore) {
      const idea = await this.askModel(name, target, variants, champion).catch((e: unknown) => {
        log(`${name} : proposition du modèle illisible (${e instanceof Error ? e.message : e}), pas au hasard`);
        return null;
      });
      if (idea && !tried.has(keyOf(idea))) return idea;
    }
    for (let i = 0; i < 40; i++) {
      const c = mutate(variants, champion);
      if (!tried.has(keyOf(c))) return c;
    }
    return null;
  }

  private async askModel(name: string, target: Target, variants: Record<string, Variant>, champion: Candidate): Promise<Candidate | null> {
    const ranges = Object.entries(variants)
      .map(([v, variant]) => `- ${v}: ${Object.entries(variant.params).map(([k, s]) => ('values' in s ? `${k} ∈ {${s.values.join(', ')}}` : `${k} ∈ [${s.min}…${s.max}] step ${s.step}`)).join('; ')}`)
      .join('\n');
    const rows = this.history(name)
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1))
      .slice(0, 20)
      .map((h) => `${keyOf(h.candidate)} → score ${h.score === null ? 'FAILED' : h.score.toFixed(3)}, ${h.seconds}s/case. ${h.notes}`)
      .join('\n');
    const schema = {
      type: 'object',
      properties: {
        reasoning: { type: 'string' },
        variant: { type: 'string', enum: Object.keys(variants) },
        params: { type: 'object' },
      },
      required: ['reasoning', 'variant', 'params'],
    };
    const answer = await ollamaJson<{ reasoning?: string; variant?: string; params?: unknown }>(
      this.settings.ollama,
      [
        {
          role: 'system',
          content:
            'You tune generation settings for a local diffusion model. Goal: the best visual quality and prompt adherence, ' +
            `with render time near ${target.targetRenderSeconds}s per case (never above ${target.maxRenderSeconds}s). ` +
            'Propose ONE new experiment that has not been tried, changing one or two settings at a time, based on the results. ' +
            'Prefer directions that improved the score; avoid ones that failed.',
        },
        {
          role: 'user',
          content: `Target: ${target.description}\nAllowed settings per variant:\n${ranges}\n\nCurrent best: ${keyOf(champion)}\n\nResults so far (best first):\n${rows || '(none yet)'}`,
        },
      ],
      schema,
    );
    await this.ollama.unload();
    if (answer.reasoning) log(`${name} : idée du modèle — ${answer.reasoning.slice(0, 240)}`);
    return sanitize(variants, answer, champion);
  }

  // ——— Adopter, annuler, rendre compte ———

  private readOverlay(): Record<string, unknown> {
    return existsSync(TUNED_PRESETS) ? (JSON.parse(readFileSync(TUNED_PRESETS, 'utf8')) as Record<string, unknown>) : {};
  }

  private writeOverlay(overlay: Record<string, unknown>) {
    const body = { $comment: 'Écrit par le pilote automatique (npm run autopilot). Supprimer ce fichier = revenir à models.json.', ...overlay };
    delete (overlay as { $comment?: unknown }).$comment;
    writeAtomic(TUNED_PRESETS, `${JSON.stringify(body, null, 2)}\n`);
  }

  private promote(name: string, from: Candidate, to: Candidate, before: number, after: number) {
    const target = this.config.targets[name]!;
    const variant = target.variants[to.variant]!;
    const preset = buildPreset(loadBasePresets(this.settings)[target.kind], variant, to.params);
    const overlay = this.readOverlay();
    delete overlay.$comment;
    const previousOverlay = overlay[target.kind] ?? null;
    overlay[target.kind] = overlayFor(variant, preset);
    this.writeOverlay(overlay);
    this.state.champions[name] = to;
    this.state.promotions.push({ at: new Date().toISOString(), target: name, from, to, before, after, previousOverlay });
    this.saveState();
    log(`${name} : NOUVEAU RÉGLAGE ADOPTÉ ${keyOf(to)} (${fmt(before)} → ${fmt(after)})`);
  }

  /** Annule la dernière adoption d'une cible (retour exact au réglage précédent). */
  rollback(name: string): string {
    const index = this.state.promotions.findLastIndex((p) => p.target === name);
    if (index < 0) return `${name} : aucune adoption à annuler`;
    const p = this.state.promotions[index]!;
    const kind = this.config.targets[name]!.kind;
    const overlay = this.readOverlay();
    delete overlay.$comment;
    if (p.previousOverlay === null) delete overlay[kind];
    else overlay[kind] = p.previousOverlay;
    this.writeOverlay(overlay);
    this.state.champions[name] = p.from;
    this.state.promotions.splice(index, 1);
    this.saveState();
    this.writeReport();
    return `${name} : retour à ${keyOf(p.from)}`;
  }

  private saveState() {
    writeAtomic(STATE, `${JSON.stringify(this.state, null, 2)}\n`);
  }

  writeReport() {
    const lines = ['# Pilote automatique — rapport', '', `Mis à jour le ${new Date().toLocaleString('fr-FR')}.`, ''];
    for (const name of Object.keys(this.config.targets)) {
      const hist = this.history(name).sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
      lines.push(`## ${name}`, '', `Réglage en place : \`${keyOf(this.champion(name))}\``, '');
      if (!hist.length) {
        lines.push('Aucun essai pour l’instant.', '');
        continue;
      }
      lines.push('| Réglage | Note | Durée / cas | Remarques |', '|---|---|---|---|');
      for (const h of hist.slice(0, 15)) lines.push(`| \`${keyOf(h.candidate)}\` | ${h.score === null ? 'échec' : h.score.toFixed(3)} | ${h.seconds} s | ${h.notes.replace(/\|/g, '/')} |`);
      lines.push('');
    }
    const promos = this.state.promotions.slice(-10).reverse();
    lines.push('## Adoptions', '');
    if (!promos.length) lines.push('Aucune pour l’instant.');
    for (const p of promos) lines.push(`- ${new Date(p.at).toLocaleString('fr-FR')} — **${p.target}** : \`${keyOf(p.from)}\` → \`${keyOf(p.to)}\` (${fmt(p.before)} → ${fmt(p.after)})`);
    writeAtomic(REPORT, `${lines.join('\n')}\n`);
  }

  status(): string {
    const out = Object.keys(this.config.targets).map((n) => `${n} : ${keyOf(this.champion(n))} (${this.history(n).length} réglages essayés)`);
    return [...out, `Adoptions : ${this.state.promotions.length}`, `Rapport : ${REPORT}`].join('\n');
  }
}

function fmt(n: number): string {
  return Number.isFinite(n) ? n.toFixed(3) : 'échec';
}

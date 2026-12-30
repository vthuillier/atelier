// L'espace de réglages que le pilote automatique a le droit d'explorer, et les fonctions pures qui s'en servent.
// Tout est borné ici : l'agent ne peut proposer qu'une variante déclarée et des valeurs dans les plages permises.
import { deepMerge, type Preset } from '../config.ts';

export type ParamSpec = { min: number; max: number; step: number } | { values: string[] };
export type ParamValue = number | string;
export type Params = Record<string, ParamValue>;

/** Une variante = un modèle (ou un duo de modèles) avec ses réglages fixes et ce qu'on peut faire varier. */
export interface Variant {
  preset: Partial<Preset>;
  params: Record<string, ParamSpec>;
}

export interface Candidate {
  variant: string;
  params: Params;
}

/** Réglages que l'on sait appliquer à un préréglage Draw Things. */
export const KNOWN_PARAMS = ['steps', 'guidance', 'shift', 'sampler', 'refinerStart', 'loraWeight', 'imageStrength'] as const;

function snap(value: number, spec: { min: number; max: number; step: number }): number {
  const clamped = Math.min(spec.max, Math.max(spec.min, value));
  const snapped = spec.min + Math.round((clamped - spec.min) / spec.step) * spec.step;
  return Number(snapped.toFixed(4));
}

/** Ramène une proposition (souvent imparfaite) dans l'espace permis : valeurs bornées, clés inconnues ignorées. */
export function sanitize(variants: Record<string, Variant>, raw: unknown, fallback: Candidate): Candidate {
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as { variant?: unknown; params?: unknown };
  const name = typeof input.variant === 'string' && input.variant in variants ? input.variant : fallback.variant;
  const variant = variants[name]!;
  const given = (typeof input.params === 'object' && input.params !== null ? input.params : {}) as Record<string, unknown>;
  const base = name === fallback.variant ? fallback.params : defaults(variant);
  const params: Params = {};
  for (const [key, spec] of Object.entries(variant.params)) {
    const value = given[key] ?? base[key];
    if ('values' in spec) params[key] = typeof value === 'string' && spec.values.includes(value) ? value : spec.values[0]!;
    else params[key] = snap(typeof value === 'number' && Number.isFinite(value) ? value : Number(value) || spec.min, spec);
  }
  return { variant: name, params };
}

/** Valeurs de départ d'une variante : celles de son préréglage quand elles existent, sinon le bas de la plage. */
export function defaults(variant: Variant): Params {
  const p = variant.preset;
  const known: Params = {};
  if (p.steps !== undefined) known.steps = p.steps;
  if (p.guidance !== undefined) known.guidance = p.guidance;
  if (p.shift !== undefined) known.shift = p.shift;
  if (p.sampler !== undefined) known.sampler = p.sampler;
  if (p.refiner) known.refinerStart = p.refiner.start;
  if (p.loras?.[0]) known.loraWeight = p.loras[0].weight ?? 1;
  if (p.imageStrength !== undefined) known.imageStrength = p.imageStrength;
  const out: Params = {};
  for (const [key, spec] of Object.entries(variant.params)) {
    out[key] = known[key] ?? ('values' in spec ? spec.values[0]! : spec.min);
  }
  return out;
}

/** Préréglage complet à essayer : préréglage d'origine + variante + réglages proposés. */
export function buildPreset(base: Preset, variant: Variant, params: Params): Preset {
  const p = deepMerge(structuredClone(base), structuredClone(variant.preset)) as Preset;
  for (const [key, value] of Object.entries(params)) {
    if (key === 'steps') p.steps = Number(value);
    else if (key === 'guidance') p.guidance = Number(value);
    else if (key === 'shift') p.shift = Number(value);
    else if (key === 'sampler') p.sampler = String(value);
    else if (key === 'imageStrength') p.imageStrength = Number(value);
    else if (key === 'refinerStart' && p.refiner) p.refiner = { ...p.refiner, start: Number(value) };
    else if (key === 'loraWeight' && p.loras) p.loras = p.loras.map((l) => ({ ...l, weight: Number(value) }));
  }
  return p;
}

/** Ce qu'il faut écrire dans models.tuned.json pour qu'Atelier utilise ce candidat. */
export function overlayFor(variant: Variant, preset: Preset): Partial<Preset> {
  const keys = new Set<string>([...Object.keys(variant.preset), 'steps', 'guidance', 'shift', 'sampler', 'refiner', 'loras', 'imageStrength']);
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const value = (preset as unknown as Record<string, unknown>)[key];
    out[key] = value === undefined && (key === 'refiner' || key === 'loras') ? (key === 'refiner' ? null : []) : value;
  }
  for (const [k, v] of Object.entries(out)) if (v === undefined) delete out[k];
  return out as Partial<Preset>;
}

/** Identifiant stable d'un candidat (pour ne jamais refaire deux fois le même essai). */
export function keyOf(c: Candidate): string {
  const params = Object.keys(c.params).sort().map((k) => `${k}=${c.params[k]}`).join(',');
  return `${c.variant}:${params}`;
}

/** Petit pas aléatoire autour d'un candidat : change un ou deux réglages d'un cran. */
export function mutate(variants: Record<string, Variant>, from: Candidate, random: () => number = Math.random): Candidate {
  const variant = variants[from.variant]!;
  const keys = Object.keys(variant.params);
  const params: Params = { ...from.params };
  const changes = keys.length > 1 && random() < 0.4 ? 2 : 1;
  for (let i = 0; i < changes && keys.length; i++) {
    const key = keys[Math.floor(random() * keys.length)]!;
    const spec = variant.params[key]!;
    if ('values' in spec) params[key] = spec.values[Math.floor(random() * spec.values.length)]!;
    else params[key] = snap(Number(params[key]) + (random() < 0.5 ? -1 : 1) * spec.step * (1 + Math.floor(random() * 2)), spec);
  }
  return { variant: from.variant, params };
}

// Lecture des réglages : config/settings.json, puis config/settings.local.json par-dessus (facultatif).
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export const ROOT = resolve(import.meta.dirname, '..');

export interface Settings {
  server: { host: string; port: number };
  ollama: {
    url: string;
    model: string;
    think: boolean;
    contextLength: number;
    maxAgentSteps: number;
    unloadBeforeGeneration: boolean;
  };
  drawThings: { address: string; sharedSecret: string | null; presets: string };
  web: {
    provider: 'wikipedia' | 'searxng' | 'duckduckgo';
    searxngUrl: string | null;
    maxResults: number;
    maxPageChars: number;
    timeoutMs: number;
  };
  storage: { runs: string };
}

/** animate = vidéo à partir d'une image (modèle image → vidéo dédié). */
export type MediaKind = 'image' | 'edit' | 'video' | 'animate';

export interface Preset {
  label: string;
  model: string;
  requires?: string[];
  width: number;
  height: number;
  steps: number;
  guidance: number;
  shift: number;
  sampler: string;
  seedMode: string;
  resolutionDependentShift: boolean;
  negativePrompt: string;
  maxReferences?: number;
  /** Vidéo depuis une image : force appliquée (1 = Draw Things ignore l'image ; ≈0,8 = fidèle et animée). */
  imageStrength?: number;
  /** TeaCache : saute les étapes presque inutiles (plus rapide, un peu moins de détails). Absent = désactivé. */
  /** Second modèle qui prend le relais en fin de calcul (ex. Wan 2.2 A14B : Low Noise Expert). start = fraction des étapes. */
  refiner?: { model: string; start: number } | null;
  /** LoRA appliqués (ex. Lightning : 4 étapes). mode : All, Base (1er modèle) ou Refiner (2e modèle). */
  loras?: { file: string; weight?: number; mode?: 'All' | 'Base' | 'Refiner' }[];
  teaCache?: { start?: number; end?: number; threshold?: number; maxSkipSteps?: number };
  frames?: number;
  maxFrames?: number;
  fps?: number;
}

/** Préréglages facultatifs d'images ultra réalistes (Chroma1 HD), choisis par l'outil generate_image :
 *  photoFast = rapide (~5 min), photo = précis (~11 min). */
export type Presets = Record<MediaKind, Preset> & { photo?: Preset; photoFast?: Preset };

/** Niveau de réalisme demandé à generate_image : absent = FLUX.3 klein. */
export type PhotoMode = 'fast' | 'precise';

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Fusion profonde : les clés de `override` remplacent celles de `base`. */
export function deepMerge<T>(base: T, override: unknown): T {
  // null remplace aussi (ex. retirer un second modèle) ; seule une clé absente garde la valeur de base.
  if (!isObject(base) || !isObject(override)) return (override === undefined ? base : override) as T;
  const out: Json = { ...base };
  for (const [key, value] of Object.entries(override)) {
    out[key] = key in out ? deepMerge(out[key], value) : value;
  }
  return out as T;
}

function readJson(path: string): Json {
  const data = JSON.parse(readFileSync(path, 'utf8')) as Json;
  delete data.$comment;
  return data;
}

export function loadSettings(): Settings {
  const base = readJson(resolve(ROOT, 'config/settings.json'));
  const localPath = resolve(ROOT, 'config/settings.local.json');
  return deepMerge(base, existsSync(localPath) ? readJson(localPath) : {}) as unknown as Settings;
}

/** Réglages trouvés par le pilote automatique (src/tuner), appliqués par-dessus models.json. Supprimer ce fichier = revenir aux réglages d'origine. */
export const TUNED_PRESETS = resolve(ROOT, 'config/models.tuned.json');

/** Préréglages d'origine (models.json seul, sans les ajustements du pilote automatique). */
export function loadBasePresets(settings: Settings): Presets {
  return readJson(resolve(ROOT, settings.drawThings.presets)) as unknown as Presets;
}

export function loadPresets(settings: Settings): Presets {
  const base = readJson(resolve(ROOT, settings.drawThings.presets));
  return deepMerge(base, existsSync(TUNED_PRESETS) ? readJson(TUNED_PRESETS) : {}) as unknown as Presets;
}

/** Préréglages relus automatiquement quand models.json ou models.tuned.json change (sans redémarrer). */
export function presetSource(settings: Settings): () => Presets {
  const files = [resolve(ROOT, settings.drawThings.presets), TUNED_PRESETS];
  let stamp = '';
  let cached: Presets | null = null;
  return () => {
    const now = files.map((f) => (existsSync(f) ? statSync(f).mtimeMs : 0)).join('|');
    if (!cached || now !== stamp) {
      try {
        cached = loadPresets(settings);
        stamp = now;
      } catch (error) {
        if (!cached) throw error; // fichier en cours d'écriture : on garde la version précédente
      }
    }
    return cached;
  };
}

/** Chemin absolu d'un dossier de stockage déclaré dans les réglages. */
export function storagePath(settings: Settings, key: keyof Settings['storage']): string {
  return resolve(ROOT, settings.storage[key]);
}

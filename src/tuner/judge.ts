// Le juge : le modèle Ollama regarde une planche d'images et note le résultat (sortie JSON imposée par un schéma).
import type { Settings } from '../config.ts';

export interface Verdict {
  promptMatch: number;
  quality: number;
  artifacts: number;
  motion: number;
  comment: string;
  /** Synthèse sur 10. */
  overall: number;
}

const SCHEMA = {
  type: 'object',
  properties: {
    prompt_match: { type: 'integer', minimum: 0, maximum: 10 },
    visual_quality: { type: 'integer', minimum: 0, maximum: 10 },
    artifacts: { type: 'integer', minimum: 0, maximum: 10 },
    motion: { type: 'integer', minimum: 0, maximum: 10 },
    comment: { type: 'string' },
  },
  required: ['prompt_match', 'visual_quality', 'artifacts', 'motion', 'comment'],
};

/** Appel Ollama non diffusé, à réponse JSON contrainte par un schéma. */
export async function ollamaJson<T>(
  config: Settings['ollama'],
  messages: { role: string; content: string; images?: string[] }[],
  schema: object,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch(new URL('/api/chat', config.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: config.model, messages, format: schema, stream: false, think: false, options: { temperature: 0.2, num_ctx: config.contextLength } }),
    signal: signal ?? AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw new Error(`Ollama : HTTP ${res.status}`);
  const data = (await res.json()) as { message?: { content?: string } };
  return JSON.parse(data.message?.content ?? '{}') as T;
}

const clamp10 = (n: unknown) => Math.min(10, Math.max(0, Number(n) || 0));

/** Le juge varie d'un appel à l'autre (≈ ±0,75 sur 10) : on fait la moyenne de plusieurs avis. */
export async function judge(config: Settings['ollama'], sheet: Buffer, prompt: string, isVideo: boolean, repeats = 3): Promise<Verdict> {
  const all: Verdict[] = [];
  for (let i = 0; i < Math.max(1, repeats); i++) all.push(await judgeOnce(config, sheet, prompt, isVideo));
  const avg = (f: (v: Verdict) => number) => Number((all.reduce((a, v) => a + f(v), 0) / all.length).toFixed(2));
  return {
    promptMatch: avg((v) => v.promptMatch),
    quality: avg((v) => v.quality),
    artifacts: avg((v) => v.artifacts),
    motion: avg((v) => v.motion),
    overall: avg((v) => v.overall),
    comment: all[0]!.comment,
  };
}

async function judgeOnce(config: Settings['ollama'], sheet: Buffer, prompt: string, isVideo: boolean): Promise<Verdict> {
  const what = isVideo
    ? 'These are 6 frames of a short generated video, in order (left to right, top to bottom).'
    : 'This is a generated image.';
  const raw = await ollamaJson<Record<string, unknown>>(
    config,
    [
      {
        role: 'system',
        content:
          'You are a strict quality reviewer for AI-generated images and videos. Score honestly; do not be generous. ' +
          'artifacts: 0 = none, 10 = severe (noise, blur smears, melted limbs, extra fingers, flashes). ' +
          'motion: how clearly and naturally the requested action happens (for a still image, give 5).',
      },
      { role: 'user', content: `${what}\nRequested: ${prompt}\nScore it.`, images: [sheet.toString('base64')] },
    ],
    SCHEMA,
  );
  const v = {
    promptMatch: clamp10(raw.prompt_match),
    quality: clamp10(raw.visual_quality),
    artifacts: clamp10(raw.artifacts),
    motion: clamp10(raw.motion),
    comment: String(raw.comment ?? '').slice(0, 300),
  };
  const parts = isVideo ? [v.promptMatch, v.quality, 10 - v.artifacts, v.motion] : [v.promptMatch, v.quality, 10 - v.artifacts];
  return { ...v, overall: parts.reduce((a, b) => a + b, 0) / parts.length };
}

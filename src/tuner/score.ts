// Note finale d'un essai, entre 0 et 1 environ. Les poids viennent de config/tuner.json.
import type { Metrics } from './metrics.ts';
import type { Verdict } from './judge.ts';

export interface Weights {
  judge: number;
  motion: number;
  sharpness: number;
  flicker: number;
  speed: number;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function scoreOf(w: Weights, verdict: Verdict, m: Metrics, seconds: number, targetSeconds: number, isVideo: boolean): number {
  let score = w.judge * (verdict.overall / 10) + w.sharpness * clamp01((7 - m.blur) / 3);
  if (isVideo) score += w.motion * clamp01(m.motion / 8) - w.flicker * clamp01((m.flicker - 1) / 2);
  score -= w.speed * clamp01(seconds / targetSeconds - 1);
  return Number(score.toFixed(4));
}

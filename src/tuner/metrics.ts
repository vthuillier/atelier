// Mesures objectives d'une vidéo ou d'une image, calculées par ffmpeg (aucun modèle, donc reproductibles).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface Metrics {
  /** Différence moyenne entre images successives (0 = figé). Vidéo seulement. */
  motion: number;
  /** Flou moyen (blurdetect) : ≈4,4 net, ≈5,8 bruit inutilisable. */
  blur: number;
  /** Saut moyen de luminosité d'une image à l'autre : < 1 normal, ≈3 = scintillement. Vidéo seulement. */
  flicker: number;
}

async function frameValues(file: string, filter: string, key: string): Promise<number[]> {
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', `${filter},metadata=print:key=${key}:file=-`, '-f', 'null', '-'], {
    maxBuffer: 32 * 1024 * 1024,
  });
  return [...stdout.matchAll(new RegExp(`${key.replace(/\./g, '\\.')}=([0-9.]+)`, 'g'))].map((m) => Number(m[1]));
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export async function measure(file: string, isVideo: boolean): Promise<Metrics> {
  const blur = mean(await frameValues(file, 'blurdetect', 'lavfi.blur'));
  if (!isVideo) return { motion: 0, blur, flicker: 0 };
  const [ydif, yavg] = await Promise.all([
    frameValues(file, 'signalstats', 'lavfi.signalstats.YDIF'),
    frameValues(file, 'signalstats', 'lavfi.signalstats.YAVG'),
  ]);
  const jumps = yavg.slice(1).map((v, i) => Math.abs(v - yavg[i]!));
  return { motion: mean(ydif.slice(1)), blur, flicker: mean(jumps) };
}

/** Planche de 6 images régulièrement espacées (ou l'image seule), en JPEG, pour le juge. */
export async function contactSheet(file: string, isVideo: boolean, frames: number): Promise<Buffer> {
  const picks = isVideo ? [0, 1, 2, 3, 4, 5].map((i) => Math.round((i * (frames - 1)) / 5)) : [0];
  const select = picks.map((n) => `eq(n\\,${n})`).join('+');
  const vf = isVideo ? `select='${select}',scale=320:-2,tile=3x2` : 'scale=768:-2';
  const { stdout } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', vf, '-frames:v', '1', '-q:v', '4', '-f', 'mjpeg', '-'], {
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
  });
  return stdout as unknown as Buffer;
}

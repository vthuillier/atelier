// Calcule un cas d'essai avec un préréglage donné, directement auprès de Draw Things.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT, type Preset } from '../config.ts';
import type { DrawThingsClient } from '../providers/drawthings/client.ts';
import { buildConfiguration } from '../providers/drawthings/configuration.ts';
import { rgbToTensor, tensorToRgb } from '../providers/drawthings/tensor.ts';
import { decodeImage, encodeMp4, encodePng, probeSize } from '../media/ffmpeg.ts';
import { framesFor, sizeForAspect } from '../media/studio.ts';
import { writeFileSync } from 'node:fs';

export interface BenchCase {
  name: string;
  prompt: string;
  /** Image de départ (chemin depuis la racine du projet) : animation d'image. */
  image?: string;
  seconds?: number;
  width?: number;
  height?: number;
}

export interface Rendered {
  seconds: number;
  frames: number;
}

export async function renderCase(
  drawThings: DrawThingsClient,
  preset: Preset,
  bench: BenchCase,
  seed: number,
  outFile: string,
  isVideo: boolean,
  signal: AbortSignal,
): Promise<Rendered> {
  let width = bench.width ?? preset.width;
  let height = bench.height ?? preset.height;
  let image: Uint8Array | undefined;
  if (bench.image) {
    const file = readFileSync(resolve(ROOT, bench.image));
    const size = await probeSize(file);
    [width, height] = sizeForAspect(size.width, size.height, preset.width * preset.height);
    image = rgbToTensor(await decodeImage(file, width, height));
  }
  const frames = isVideo ? framesFor(bench.seconds ?? 2, preset) : undefined;
  const config = buildConfiguration({ preset, width, height, seed, frames, strength: image ? (preset.imageStrength ?? 1) : 1 });
  const started = Date.now();
  const result = await drawThings.generate(
    { prompt: bench.prompt, negativePrompt: preset.negativePrompt, configuration: config.bytes, image },
    () => undefined,
    signal,
  );
  const rgb = result.images.flatMap((t) => tensorToRgb(t));
  if (!rgb.length) throw new Error('Draw Things n\'a renvoyé aucune image');
  if (isVideo) await encodeMp4(rgb, preset.fps ?? 24, outFile);
  else writeFileSync(outFile, await encodePng(rgb[0]!));
  return { seconds: (Date.now() - started) / 1000, frames: rgb.length };
}

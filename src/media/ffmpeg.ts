// Conversions d'images et de vidéos avec ffmpeg (aucune dépendance native côté Node).
import { spawn } from 'node:child_process';
import type { RgbImage } from '../providers/drawthings/tensor.ts';

function run(args: string[], input?: Uint8Array, tool: 'ffmpeg' | 'ffprobe' = 'ffmpeg'): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const proc = spawn(tool, ['-hide_banner', '-loglevel', 'error', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    proc.stdout.on('data', (d: Buffer) => out.push(d));
    proc.stderr.on('data', (d: Buffer) => err.push(d));
    proc.on('error', (e) => fail(new Error(`${tool} introuvable : ${e.message}`)));
    proc.on('close', (code) =>
      code === 0 ? ok(Buffer.concat(out)) : fail(new Error(`${tool} (${code}) : ${Buffer.concat(err).toString().trim()}`)),
    );
    proc.stdin.on('error', () => {}); // ffmpeg peut fermer l'entrée avant la fin : l'erreur remonte via « close ».
    proc.stdin.end(input ? Buffer.from(input.buffer, input.byteOffset, input.byteLength) : undefined);
  });
}

/**
 * Lit n'importe quelle image (PNG, JPEG, WebP, HEIC…) et la recadre au format demandé
 * (remplit le cadre puis coupe ce qui dépasse, sans déformer).
 */
export async function decodeImage(file: Uint8Array, width: number, height: number): Promise<RgbImage> {
  const filter = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
  const data = await run(['-i', 'pipe:0', '-frames:v', '1', '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], file);
  return { width, height, data: new Uint8Array(data) };
}

/** Dimensions d'origine d'une image, pour garder ses proportions. */
export async function probeSize(file: Uint8Array): Promise<{ width: number; height: number }> {
  const args = ['-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', '-i', 'pipe:0'];
  const out = await run(args, file, 'ffprobe');
  const match = /(\d+)x(\d+)/.exec(out.toString());
  if (!match) throw new Error('Image illisible');
  return { width: Number(match[1]), height: Number(match[2]) };
}

export function encodePng(image: RgbImage): Promise<Buffer> {
  return run(
    ['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${image.width}x${image.height}`, '-i', 'pipe:0', '-frames:v', '1', '-f', 'image2', '-c:v', 'png', 'pipe:1'],
    image.data,
  );
}

export function encodeJpeg(image: RgbImage, quality = 5): Promise<Buffer> {
  return run(
    ['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${image.width}x${image.height}`, '-i', 'pipe:0', '-frames:v', '1', '-q:v', String(quality), '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'],
    image.data,
  );
}

/** Assemble les images d'une vidéo en MP4 H.264 lisible partout (navigateur, QuickTime). */
export async function encodeMp4(frames: RgbImage[], fps: number, outputPath: string): Promise<void> {
  const first = frames[0];
  if (!first) throw new Error('Aucune image à assembler');
  const all = new Uint8Array(frames.length * first.data.length);
  frames.forEach((f, i) => all.set(f.data, i * first.data.length));
  await run(
    [
      '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${first.width}x${first.height}`, '-r', String(fps), '-i', 'pipe:0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'medium', '-movflags', '+faststart', outputPath,
    ],
    all,
  );
}

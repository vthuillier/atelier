// Test rapide du client Draw Things : génère une petite image et l'écrit dans data/smoke.png.
// Usage : node scripts/smoke-drawthings.ts [image|video]
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadSettings, loadPresets, ROOT } from '../src/config.ts';
import { DrawThingsClient } from '../src/providers/drawthings/client.ts';
import { buildConfiguration } from '../src/providers/drawthings/configuration.ts';
import { tensorToRgb } from '../src/providers/drawthings/tensor.ts';
import { encodePng, encodeMp4 } from '../src/media/ffmpeg.ts';

const kind = process.argv[2] === 'video' ? 'video' : 'image';
const settings = loadSettings();
const preset = loadPresets(settings)[kind];
const client = new DrawThingsClient(settings.drawThings.address, settings.drawThings.sharedSecret);
console.log('Fichiers vus par le serveur :', (await client.listFiles()).length);
const config = kind === 'video'
  ? buildConfiguration({ preset, width: Number(process.env.W ?? 832), height: Number(process.env.H ?? 448), steps: Number(process.env.STEPS ?? 30), frames: Number(process.env.FRAMES ?? 17), seed: 42 })
  : buildConfiguration({ preset, width: 512, height: 512, steps: 6, seed: 42 });
const t0 = Date.now();
const result = await client.generate(
  { prompt: kind === 'video' ? 'A red paper boat floating on a calm blue lake, gentle ripples, morning light' : 'A red apple on a wooden table, soft window light, photorealistic', negativePrompt: preset.negativePrompt, configuration: config.bytes },
  (p) => process.stdout.write(`\r${p.stage} ${p.step ?? ''}        `),
);
console.log(`\n${result.images.length} tenseur(s) en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
const frames = result.images.flatMap(tensorToRgb);
mkdirSync(resolve(ROOT, 'data'), { recursive: true });
if (kind === 'video') {
  await encodeMp4(frames, preset.fps ?? 24, resolve(ROOT, 'data/smoke.mp4'));
  console.log(`${frames.length} images → data/smoke.mp4`);
} else {
  writeFileSync(resolve(ROOT, 'data/smoke.png'), await encodePng(frames[0]!));
  console.log(`${frames[0]!.width}x${frames[0]!.height} → data/smoke.png`);
}
client.close();

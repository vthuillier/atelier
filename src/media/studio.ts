// Le connecteur vers Draw Things : créer une image, retoucher à partir de références, créer une vidéo.
// Tout ce qui touche aux dimensions, aux aperçus et à l'enregistrement des fichiers est ici.
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Presets, Preset, PhotoMode } from '../config.ts';
import type { DrawThingsClient, Hint, Progress } from '../providers/drawthings/client.ts';
import { buildConfiguration, snap64 } from '../providers/drawthings/configuration.ts';
import { rgbToTensor, tensorToRgb, type RgbImage } from '../providers/drawthings/tensor.ts';
import { decodeImage, encodeJpeg, encodeMp4, encodePng, probeSize } from './ffmpeg.ts';
import type { Format, MediaItem, Run } from '../jobs/runs.ts';

const IMAGE_SIZES: Record<Format, [number, number]> = {
  square: [1024, 1024],
  portrait: [832, 1216],
  landscape: [1216, 832],
  wide: [1344, 768],
};

const VIDEO_SIZES: Record<Format, [number, number]> = {
  square: [640, 640],
  portrait: [448, 832],
  landscape: [832, 448],
  wide: [832, 448],
};

/** Wan veut un nombre d'images de la forme 4k + 1. */
export function framesFor(seconds: number, preset: Preset): number {
  const fps = preset.fps ?? 24;
  const wanted = Math.round((seconds * fps) / 4) * 4 + 1;
  return Math.max(5, Math.min(preset.maxFrames ?? 121, wanted));
}

/** Taille ≈ 1 mégapixel qui garde les proportions de l'image source. */
export function sizeForAspect(width: number, height: number, pixels = 1024 * 1024): [number, number] {
  const ratio = width / height;
  return [snap64(Math.sqrt(pixels * ratio)), snap64(Math.sqrt(pixels / ratio))];
}

export interface StudioDeps {
  drawThings: DrawThingsClient;
  /** Préréglages actuels (relus s'ils changent sur le disque). */
  presets: () => Presets;
  /** Appelé juste avant chaque calcul Draw Things (ex. : décharger le modèle Ollama). */
  beforeGeneration: () => Promise<void>;
}

export class Studio {
  private readonly deps: StudioDeps;

  constructor(deps: StudioDeps) {
    this.deps = deps;
  }

  get presets() {
    return this.deps.presets();
  }

  async generateImage(run: Run, prompt: string, photoMode?: PhotoMode): Promise<MediaItem[]> {
    const { photo, photoFast, image } = this.presets;
    const preset = (photoMode === 'fast' ? photoFast : photoMode === 'precise' ? photo : undefined) ?? image;
    const [width, height] = IMAGE_SIZES[run.record.request.format];
    const items: MediaItem[] = [];
    for (let i = 0; i < run.record.request.count; i++) {
      const label = run.record.request.count > 1 ? `Image ${i + 1}/${run.record.request.count}` : 'Image';
      const seed = run.record.request.seed !== undefined ? run.record.request.seed + i : undefined;
      items.push(...(await this.render(run, { preset, prompt, width, height, seed, label, kind: 'image' })));
    }
    return items;
  }

  /** Retouche : la première image sert de canevas, les suivantes de références (jusqu'à 10 pour FLUX.3). */
  async editImage(run: Run, prompt: string, sources: MediaItem[]): Promise<MediaItem[]> {
    const preset = this.presets.edit;
    const [first, ...others] = sources.slice(0, preset.maxReferences ?? 10);
    if (!first) throw new Error('Aucune image à retoucher');
    const original = await probeSize(readFileSync(join(this.runDir(run, first), first.file)));
    const [width, height] = sizeForAspect(original.width, original.height);
    const canvas = await this.loadTensor(run, first, width, height);
    const hints: Hint[] = others.length
      ? [{ type: 'shuffle', tensors: await Promise.all(others.map(async (m) => ({ tensor: await this.loadTensor(run, m, width, height), weight: 1 }))) }]
      : [];
    const items: MediaItem[] = [];
    for (let i = 0; i < run.record.request.count; i++) {
      const label = run.record.request.count > 1 ? `Retouche ${i + 1}/${run.record.request.count}` : 'Retouche';
      items.push(...(await this.render(run, { preset, prompt, width, height, label, kind: 'image', image: canvas, hints })));
    }
    return items;
  }

  /** Vidéo à partir d'un texte, ou d'une image de départ si `start` est fourni. */
  async generateVideo(run: Run, prompt: string, start?: MediaItem): Promise<MediaItem[]> {
    // Avec une image de départ : modèle image → vidéo dédié (preset « animate »), qui garde vraiment
    // la première image. Wan 2.2 TI2V 5B ne le fait pas dans Draw Things (vérifié dans son code).
    const preset = start ? this.presets.animate ?? this.presets.video : this.presets.video;
    let [width, height] = VIDEO_SIZES[run.record.request.format];
    let image: Uint8Array | undefined;
    if (start) {
      const original = await probeSize(readFileSync(join(this.runDir(run, start), start.file)));
      [width, height] = sizeForAspect(original.width, original.height, preset.width * preset.height);
      image = await this.loadTensor(run, start, width, height);
    }
    const frames = framesFor(run.record.request.seconds, preset);
    const strength = image ? (preset.imageStrength ?? 0.8) : 1;
    return this.render(run, { preset, prompt, width, height, frames, label: 'Vidéo', kind: 'video', image, strength });
  }

  private runDir(run: Run, item: MediaItem): string {
    return item.runId === run.id ? run.dir : join(run.dir, '..', item.runId);
  }

  private async loadTensor(run: Run, item: MediaItem, width: number, height: number): Promise<Uint8Array> {
    const file = readFileSync(join(this.runDir(run, item), item.file));
    return rgbToTensor(await decodeImage(file, width, height));
  }

  private async render(
    run: Run,
    job: {
      preset: Preset;
      prompt: string;
      width: number;
      height: number;
      label: string;
      kind: 'image' | 'video';
      seed?: number;
      frames?: number;
      strength?: number;
      image?: Uint8Array;
      hints?: Hint[];
    },
  ): Promise<MediaItem[]> {
    await this.deps.beforeGeneration();
    const config = buildConfiguration({
      preset: job.preset,
      width: job.width,
      height: job.height,
      seed: job.seed,
      frames: job.frames,
      strength: job.strength ?? 1,
    });
    const total = job.preset.steps;
    let lastPreview = 0;
    const onProgress = (p: Progress) => {
      const stages: Record<string, string> = {
        textEncoded: 'Lecture du prompt',
        imageEncoded: 'Préparation',
        sampling: `${job.label} : calcul`,
        imageDecoded: 'Décodage',
        download: 'Téléchargement du modèle',
      };
      run.emit({ type: 'progress', label: stages[p.stage] ?? p.stage, step: p.step ?? 0, total });
      if (p.preview && Date.now() - lastPreview > 1500) {
        lastPreview = Date.now();
        void this.previewDataUrl(p.preview).then((dataUrl) => dataUrl && run.emit({ type: 'preview', dataUrl }));
      }
    };
    const result = await this.deps.drawThings.generate(
      {
        prompt: job.prompt,
        negativePrompt: job.preset.negativePrompt,
        configuration: config.bytes,
        image: job.image,
        hints: job.hints,
      },
      onProgress,
      run.abort.signal,
    );
    const frames = result.images.flatMap((t) => tensorToRgb(t));
    const meta = { prompt: job.prompt, seed: config.seed, model: job.preset.label };
    if (job.kind === 'video') return [await this.saveVideo(run, frames, job.preset.fps ?? 24, meta)];
    return Promise.all(frames.map((frame) => this.saveImage(run, frame, meta)));
  }

  private async previewDataUrl(tensor: Uint8Array): Promise<string | null> {
    try {
      const [frame] = tensorToRgb(tensor);
      if (!frame) return null;
      return `data:image/jpeg;base64,${(await encodeJpeg(frame, 8)).toString('base64')}`;
    } catch {
      return null; // les aperçus sont un bonus : on ignore ceux qu'on ne sait pas lire
    }
  }

  private nextName(run: Run, ext: string): { id: string; file: string } {
    const n = run.record.outputs.length + 1;
    return { id: `${run.id}/out-${n}`, file: `out-${n}.${ext}` };
  }

  async saveImage(run: Run, image: RgbImage, meta: { prompt?: string; seed?: number; model?: string }): Promise<MediaItem> {
    const { id, file } = this.nextName(run, 'png');
    writeFileSync(join(run.dir, file), await encodePng(image));
    const item = this.item(run, { id, file, kind: 'image', width: image.width, height: image.height, ...meta });
    run.emit({ type: 'media', item });
    return item;
  }

  private async saveVideo(run: Run, frames: RgbImage[], fps: number, meta: { prompt?: string; seed?: number; model?: string }): Promise<MediaItem> {
    const { id, file } = this.nextName(run, 'mp4');
    await encodeMp4(frames, fps, join(run.dir, file));
    const first = frames[0]!;
    const item = this.item(run, { id, file, kind: 'video', width: first.width, height: first.height, ...meta });
    run.emit({ type: 'media', item });
    return item;
  }

  private item(run: Run, data: Omit<MediaItem, 'runId' | 'url' | 'origin' | 'createdAt'>): MediaItem {
    return {
      ...data,
      runId: run.id,
      origin: 'generated',
      url: `/media/${run.id}/${data.file}`,
      createdAt: new Date().toISOString(),
    };
  }
}

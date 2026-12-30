// Construit la configuration FlatBuffers (GenerationConfiguration) envoyée à Draw Things.
import { Builder } from 'flatbuffers';
import { GenerationConfiguration, LoRA, LoRAMode, SamplerType, SeedMode } from './generated/config.js';
import type { Preset } from '../../config.ts';

export interface GenerationOptions {
  preset: Preset;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  /** 1 = partir de zéro. Plus bas = rester proche de l'image de départ (img2img classique). */
  strength?: number;
  frames?: number;
}

/** Arrondit au multiple de 64 le plus proche (Draw Things travaille par blocs de 64 px). */
export function snap64(value: number): number {
  return Math.max(64, Math.round(value / 64) * 64);
}

function enumValue<T extends Record<string, string | number>>(table: T, name: string, label: string): number {
  const value = table[name as keyof T];
  if (typeof value !== 'number') throw new Error(`${label} inconnu : ${name}`);
  return value;
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 0xffffffff);
}

export function buildConfiguration(options: GenerationOptions): { bytes: Uint8Array; width: number; height: number; seed: number } {
  const { preset } = options;
  const width = snap64(options.width ?? preset.width);
  const height = snap64(options.height ?? preset.height);
  const seed = options.seed ?? randomSeed();
  const b = new Builder(1024);
  const model = b.createString(preset.model);
  const refiner = preset.refiner ? b.createString(preset.refiner.model) : 0;
  const loraOffsets = (preset.loras ?? []).map((l) =>
    LoRA.createLoRA(b, b.createString(l.file), l.weight ?? 1, enumValue(LoRAMode, l.mode ?? 'All', 'Mode de LoRA')),
  );
  const loras = loraOffsets.length ? GenerationConfiguration.createLorasVector(b, loraOffsets) : 0;

  GenerationConfiguration.startGenerationConfiguration(b);
  GenerationConfiguration.addStartWidth(b, width / 64);
  GenerationConfiguration.addStartHeight(b, height / 64);
  GenerationConfiguration.addSeed(b, seed >>> 0);
  GenerationConfiguration.addSteps(b, options.steps ?? preset.steps);
  GenerationConfiguration.addGuidanceScale(b, preset.guidance);
  GenerationConfiguration.addStrength(b, options.strength ?? 1);
  GenerationConfiguration.addModel(b, model);
  GenerationConfiguration.addSampler(b, enumValue(SamplerType, preset.sampler, 'Échantillonneur'));
  GenerationConfiguration.addSeedMode(b, enumValue(SeedMode, preset.seedMode, 'Mode de seed'));
  GenerationConfiguration.addBatchCount(b, 1);
  GenerationConfiguration.addBatchSize(b, 1);
  GenerationConfiguration.addShift(b, preset.shift);
  GenerationConfiguration.addResolutionDependentShift(b, preset.resolutionDependentShift);
  GenerationConfiguration.addMaskBlur(b, 1.5);
  GenerationConfiguration.addPreserveOriginalAfterInpaint(b, true);
  if (options.frames) GenerationConfiguration.addNumFrames(b, options.frames);
  if (loras) GenerationConfiguration.addLoras(b, loras);
  if (preset.refiner) {
    GenerationConfiguration.addRefinerModel(b, refiner);
    GenerationConfiguration.addRefinerStart(b, preset.refiner.start);
  }
  if (preset.teaCache) {
    const t = preset.teaCache;
    GenerationConfiguration.addTeaCache(b, true);
    GenerationConfiguration.addTeaCacheStart(b, t.start ?? 5);
    GenerationConfiguration.addTeaCacheEnd(b, t.end ?? -1);
    GenerationConfiguration.addTeaCacheThreshold(b, t.threshold ?? 0.06);
    GenerationConfiguration.addTeaCacheMaxSkipSteps(b, t.maxSkipSteps ?? 3);
  }
  b.finish(GenerationConfiguration.endGenerationConfiguration(b));
  return { bytes: b.asUint8Array(), width, height, seed };
}

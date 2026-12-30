import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ByteBuffer } from 'flatbuffers';
import { rgbToTensor, tensorToRgb } from '../src/providers/drawthings/tensor.ts';
import { buildConfiguration, snap64 } from '../src/providers/drawthings/configuration.ts';
import { GenerationConfiguration } from '../src/providers/drawthings/generated/config.js';
import { loadPresets, loadSettings } from '../src/config.ts';

const presets = loadPresets(loadSettings());

test('tenseur : aller-retour RGB ↔ fp16 sans perte visible', () => {
  const width = 3, height = 2;
  const data = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 37) % 256);
  const tensor = rgbToTensor({ width, height, data });
  assert.equal(tensor.byteLength, 68 + width * height * 3 * 2);
  const [back] = tensorToRgb(tensor);
  assert.equal(back?.width, width);
  assert.equal(back?.height, height);
  for (let i = 0; i < data.length; i++) assert.ok(Math.abs(back!.data[i]! - data[i]!) <= 1, `pixel ${i}`);
});

test('tenseur : un lot de N images donne N images (vidéo)', () => {
  const one = rgbToTensor({ width: 2, height: 2, data: new Uint8Array(12).fill(128) });
  const header = new Uint32Array(one.buffer.slice(0, 68));
  header[5] = 3; // batch
  const body = one.subarray(68);
  const video = new Uint8Array(68 + body.length * 3);
  video.set(new Uint8Array(header.buffer));
  for (let f = 0; f < 3; f++) video.set(body, 68 + f * body.length);
  assert.equal(tensorToRgb(video).length, 3);
});

test('tenseur : refuse les données compressées fpzip', () => {
  const bytes = new Uint8Array(68);
  new DataView(bytes.buffer).setUint32(0, 1012247, true);
  assert.throws(() => tensorToRgb(bytes), /compress/i);
});

test('snap64 arrondit au multiple de 64, jamais en dessous de 64', () => {
  assert.equal(snap64(1000), 1024);
  assert.equal(snap64(830), 832);
  assert.equal(snap64(10), 64);
});

test('configuration FlatBuffers : valeurs du préréglage image', () => {
  const { bytes, width, height, seed } = buildConfiguration({ preset: presets.image, width: 1216, height: 832, seed: 42 });
  const config = GenerationConfiguration.getRootAsGenerationConfiguration(new ByteBuffer(bytes));
  assert.deepEqual([width, height, seed], [1216, 832, 42]);
  assert.equal(config.startWidth(), 1216 / 64);
  assert.equal(config.startHeight(), 832 / 64);
  assert.equal(config.seed(), 42);
  assert.equal(config.steps(), presets.image.steps);
  assert.equal(config.model(), presets.image.model);
});

test('configuration FlatBuffers : nombre d’images pour la vidéo', () => {
  const { bytes } = buildConfiguration({ preset: presets.video, frames: 25 });
  const config = GenerationConfiguration.getRootAsGenerationConfiguration(new ByteBuffer(bytes));
  assert.equal(config.numFrames(), 25);
  assert.equal(config.model(), presets.video.model);
});

test('configuration : un échantillonneur inconnu est refusé clairement', () => {
  assert.throws(() => buildConfiguration({ preset: { ...presets.image, sampler: 'Nope' } }), /Échantillonneur inconnu/);
});

test('configuration : TeaCache transmis seulement s’il est demandé', () => {
  const read = (preset: typeof presets.video) =>
    GenerationConfiguration.getRootAsGenerationConfiguration(new ByteBuffer(buildConfiguration({ preset }).bytes));
  assert.equal(read(presets.video).teaCache(), Boolean(presets.video.teaCache));
  const on = read({ ...presets.video, teaCache: { threshold: 0.1, maxSkipSteps: 2 } });
  assert.equal(on.teaCache(), true);
  assert.ok(Math.abs(on.teaCacheThreshold() - 0.1) < 1e-6);
  assert.equal(on.teaCacheMaxSkipSteps(), 2);
});

test('configuration : second modèle (refiner) transmis avec son point de relais', () => {
  const preset = { ...presets.video, refiner: { model: 'lne.ckpt', start: 0.1 } };
  const config = GenerationConfiguration.getRootAsGenerationConfiguration(new ByteBuffer(buildConfiguration({ preset }).bytes));
  assert.equal(config.refinerModel(), 'lne.ckpt');
  assert.ok(Math.abs(config.refinerStart() - 0.1) < 1e-6);
  const none = GenerationConfiguration.getRootAsGenerationConfiguration(new ByteBuffer(buildConfiguration({ preset: presets.video }).bytes));
  assert.equal(none.refinerModel(), null);
});

test('configuration : LoRA transmis avec poids et mode (base / refiner)', () => {
  const preset = { ...presets.video, loras: [{ file: 'hne.ckpt', weight: 1, mode: 'Base' as const }, { file: 'lne.ckpt', mode: 'Refiner' as const }] };
  const config = GenerationConfiguration.getRootAsGenerationConfiguration(new ByteBuffer(buildConfiguration({ preset }).bytes));
  assert.equal(config.lorasLength(), 2);
  assert.equal(config.loras(0)?.file(), 'hne.ckpt');
  assert.equal(config.loras(0)?.mode(), 1);
  assert.equal(config.loras(1)?.mode(), 2);
  assert.equal(config.loras(1)?.weight(), 1);
  assert.throws(() => buildConfiguration({ preset: { ...presets.video, loras: [{ file: 'x', mode: 'Nope' as 'All' }] } }), /Mode de LoRA/);
});

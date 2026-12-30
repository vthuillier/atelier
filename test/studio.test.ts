import { test } from 'node:test';
import assert from 'node:assert/strict';
import { framesFor, sizeForAspect } from '../src/media/studio.ts';
import { loadPresets, loadSettings, deepMerge } from '../src/config.ts';

const presets = loadPresets(loadSettings());

test('framesFor : toujours 4k + 1 et borné par maxFrames', () => {
  for (const seconds of [1, 2, 3, 4, 5, 30]) {
    const frames = framesFor(seconds, presets.video);
    assert.equal((frames - 1) % 4, 0, `${seconds}s → ${frames}`);
    assert.ok(frames <= (presets.video.maxFrames ?? 121));
  }
  assert.equal(framesFor(1, presets.video), 25);
  assert.equal(framesFor(2, presets.video), 49);
});

test('sizeForAspect garde les proportions à ≈1 Mpx, en multiples de 64', () => {
  const [w, h] = sizeForAspect(4000, 3000);
  assert.equal(w % 64, 0);
  assert.equal(h % 64, 0);
  assert.ok(Math.abs(w / h - 4 / 3) < 0.06);
  assert.ok(Math.abs(w * h - 1024 * 1024) / (1024 * 1024) < 0.1);
});

test('deepMerge : les réglages locaux remplacent sans écraser le reste', () => {
  const merged = deepMerge({ a: 1, nested: { x: 1, y: 2 }, list: [1, 2] }, { nested: { y: 3 }, list: [9] });
  assert.deepEqual(merged, { a: 1, nested: { x: 1, y: 3 }, list: [9] });
});

test('les préréglages sont complets', () => {
  for (const kind of ['image', 'edit', 'video'] as const) {
    const p = presets[kind];
    assert.ok(p.model && p.steps > 0 && p.width > 0 && p.height > 0, kind);
  }
});

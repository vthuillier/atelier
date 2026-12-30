import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deepMerge, loadBasePresets, loadSettings } from '../src/config.ts';
import { buildPreset, defaults, keyOf, mutate, overlayFor, sanitize, type Variant } from '../src/tuner/space.ts';
import { scoreOf } from '../src/tuner/score.ts';

const tuner = JSON.parse(readFileSync(new URL('../config/tuner.json', import.meta.url), 'utf8'));
const variants: Record<string, Variant> = tuner.targets.animate.variants;
const champion = tuner.targets.animate.champion;
const base = loadBasePresets(loadSettings()).animate;

test('pilote : une proposition hors limites est ramenée dans l’espace permis', () => {
  const c = sanitize(variants, { variant: 'wan22-14b-lightning', params: { steps: 99, shift: -3, loraWeight: 1.04, sampler: 'Inventé', hack: 'rm -rf' } }, champion);
  assert.equal(c.params.steps, 12);
  assert.equal(c.params.shift, 3);
  assert.equal(c.params.loraWeight, 1);
  assert.equal(c.params.sampler, 'UniPCTrailing');
  assert.equal('hack' in c.params, false);
  assert.equal(sanitize(variants, { variant: 'inconnue' }, champion).variant, champion.variant);
  assert.equal(sanitize(variants, 'n’importe quoi', champion).variant, champion.variant);
});

test('pilote : les pas au hasard restent dans les plages déclarées', () => {
  let c = champion;
  for (let i = 0; i < 300; i++) {
    c = mutate(variants, c);
    const s = c.params.steps as number;
    assert.ok(s >= 4 && s <= 12 && s % 2 === 0, `steps=${s}`);
    assert.ok((c.params.refinerStart as number) >= 0.1 && (c.params.refinerStart as number) <= 0.5);
  }
});

test('pilote : le préréglage construit applique relais et poids des LoRA', () => {
  const p = buildPreset(base, variants['wan22-14b-lightning']!, { ...champion.params, refinerStart: 0.3, loraWeight: 0.8, steps: 6 });
  assert.equal(p.steps, 6);
  assert.equal(p.refiner?.start, 0.3);
  assert.ok(p.loras?.every((l) => l.weight === 0.8));
  assert.equal(p.fps, base.fps, 'les champs non concernés viennent de models.json');
});

test('pilote : repasser au petit modèle retire bien le second modèle et les LoRA', () => {
  const small = variants['wan21-1.3b-funinp']!;
  const overlay = overlayFor(small, buildPreset(base, small, defaults(small)));
  assert.equal(overlay.refiner, null);
  assert.deepEqual(overlay.loras, []);
  const merged = deepMerge({ ...base, refiner: { model: 'x', start: 0.1 } }, overlay);
  assert.equal(merged.refiner, null, 'null remplace la valeur de base');
  assert.equal(merged.model, 'wan_2.1_1.3b_v1.1_fun_inp_q8p.ckpt');
});

test('pilote : identifiant stable quel que soit l’ordre des réglages', () => {
  assert.equal(keyOf({ variant: 'v', params: { b: 1, a: 2 } }), keyOf({ variant: 'v', params: { a: 2, b: 1 } }));
});

test('pilote : la note récompense la qualité et pénalise lenteur, flou et scintillement', () => {
  const w = tuner.weights;
  const good = { promptMatch: 8, quality: 8, artifacts: 1, motion: 8, comment: '', overall: 8.25 };
  const m = { motion: 6, blur: 4.5, flicker: 0.5 };
  const ref = scoreOf(w, good, m, 300, 360, true);
  assert.ok(scoreOf(w, good, m, 720, 360, true) < ref, 'plus lent');
  assert.ok(scoreOf(w, good, { ...m, blur: 5.8 }, 300, 360, true) < ref, 'plus flou');
  assert.ok(scoreOf(w, good, { ...m, flicker: 3 }, 300, 360, true) < ref, 'scintille');
  assert.ok(scoreOf(w, { ...good, overall: 4 }, m, 300, 360, true) < ref, 'moins bien jugé');
});

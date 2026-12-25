// How parts move together, for the Assemble tab, the movie and the PDF.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { assembly, offset } from '../extensions/3d-builder/viewer/steps.js';

/** parts: { id: [from corner, to corner, explode] } */
function build(parts, steps) {
  const stage = { size: 200, parts: new Map(Object.entries(parts).map(([id, [min, max, explode]]) => {
    const size = max.map((v, i) => v - min[i]);
    const geometry = new THREE.BoxGeometry(...size).translate(...min.map((v, i) => v + size[i] / 2));
    return [id, { id, data: { explode }, geometry, assembled: new THREE.Matrix4() }];
  })) };
  const plan = assembly(stage, { parts: Object.keys(parts).map((id) => ({ id })), steps: steps.map(([...ids]) => ({ title: '', text: '', parts: ids })) });
  return { plan, at: (step, id, out) => offset(plan[step].arriving.find((a) => a.part.id === id), plan[step], out).toArray().map((v) => Math.round(v) || 0) };
}
const BASE = [[-60, -60, 0], [60, 60, 14], [0, 0, 0]], POST = [[-5, -10, 4], [5, 10, 150], [0, 0, 45]];

test('a pin slides straight into what it joins, however far that is lifted off in the exploded view', () => {
  const { plan, at } = build({ base: BASE, post: POST, right: [[0, 0, 100], [8, 4, 104], [50, 0, 45]], left: [[-8, 0, 100], [0, 4, 104], [-50, 0, 45]] }, [['base'], ['post'], ['right', 'left']]);
  assert.deepEqual([at(1, 'post', 1), at(2, 'right', 1), at(2, 'left', 1), at(2, 'right', 0)], [[0, 0, 45], [50, 0, 0], [-50, 0, 0], [0, 0, 0]]);
  assert.ok(!plan[2].joins, 'pins from opposite sides don\'t meet on the way');
});

test('parts of one step that join each other do that first, then move into place together', () => {
  const { plan, at } = build({ base: BASE, post: POST, wing: [[-60, 0, 120], [60, 12, 170], [0, 0, 110]], light: [[20, -2, 130], [50, 2, 140], [0, -30, 110]] }, [['base', 'post'], ['light', 'wing']]);
  assert.ok(plan[1].joins);
  assert.deepEqual([at(1, 'light', 1), at(1, 'wing', 1)], [[0, -30, 65], [0, 0, 65]]);
  assert.deepEqual([at(1, 'light', 0.5), at(1, 'wing', 0.5)], [[0, 0, 65], [0, 0, 65]]);
});

test('parts are only added once, and one with nowhere to come from is lowered in', () => {
  const { plan, at } = build({ base: BASE, lid: [[-60, -60, 14], [60, 60, 20], [0, 0, 0]], spare: [[70, 0, 0], [80, 10, 5], [0, 0, 0]] }, [[], ['base'], ['base', 'lid']]);
  assert.deepEqual(plan.map((s) => s.arriving.map((a) => a.part.id)), [[], ['base'], ['lid']]);
  assert.deepEqual(plan.map((s) => s.shown && [...s.shown]), [null, ['base', 'spare'], ['base', 'lid', 'spare']]);
  assert.deepEqual([at(1, 'base', 1), at(2, 'lid', 1)], [[0, 0, 0], [0, 0, 100]]);
});

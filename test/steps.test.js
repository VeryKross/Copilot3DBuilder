// How parts move together, for the Assemble tab, the movie and the PDF.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { assembly, offset, shorten } from '../extensions/3d-builder/viewer/steps.js';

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

test('the short movie shares out its time, and only skips steps when there are too many to follow', () => {
  const step = (title, moves, joins = false) => ({ title, text: 'Long words', joins, arriving: moves ? [{ from: new THREE.Vector3(0, 0, 50) }] : [] });
  const sum = (list) => list.reduce((n, s) => n + s.seconds, 0);
  const few = shorten([step('Print', false), step('Lid', true)], 21);
  assert.ok(sum(few) < 8, 'a simple design isn\'t stretched to fill the time');
  const seven = shorten([step('a', true), step('b', true), step('c', true, true), step('d', true), step('e', false), step('f', true, true), step('g', false)], 21);
  assert.ok(seven.length === 7 && Math.abs(sum(seven) - 21) < 0.01 && seven[2].seconds > seven[0].seconds && seven[0].seconds > seven[4].seconds);
  assert.ok(seven.every((s) => s.text === ''));
  const many = shorten(Array.from({ length: 20 }, (_, i) => step(`s${i}`, i % 2 === 1)), 21);
  assert.deepEqual([many.length, many[0].number, many[9].number], [10, 2, 20], 'numbers still match the PDF');
  assert.ok(Math.abs(sum(many) - 21) < 0.01);
});

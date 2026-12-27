// The hand in Try it: how it takes hold, what it says about a handle, and carrying things. Needs FreeCAD to build the mugs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import * as THREE from 'three';
import { startServer } from '../extensions/3d-builder/server.js';
import { findTools } from '../extensions/3d-builder/tools.js';
import { planGrip, Space } from '../extensions/3d-builder/viewer/grip.js';
import { FINGERS, Hand, SIZES, readHand } from '../extensions/3d-builder/viewer/hand.js';

const cad = { skip: findTools().freecad ? false : 'FreeCAD is not installed' };
const folder = fs.mkdtempSync(path.join(os.tmpdir(), '3db-hand-')), v = (...a) => new THREE.Vector3(...a);
const files = Object.fromEntries(['left', 'right'].map((side) => [side, readHand(new Uint8Array(fs.readFileSync(new URL(`../extensions/3d-builder/viewer/vendor/hand/${side}.glb`, import.meta.url))).buffer)]));
let app, Playground;

/** A mug with a square handle, whose opening is this tall and deep, holding a full can. */
const mug = (tall, deep) => `from kit import *
PARAMS = []
def build(p):
    cup = cut(cyl((0, 0, 0), (0, 0, 1), 38, 116), cyl((0, 0, 4), (0, 0, 1), 34.5, 120))
    far, low = 38 + ${deep}, 57 - ${tall} / 2
    loop = fuse(box(36, -7, low - 10, far + 13, 7, low), box(far, -7, low - 10, far + 13, 7, low + ${tall} + 10), box(36, -7, low + ${tall}, far + 13, 7, low + ${tall} + 10))
    return Design(parts=[Part("mug", "Mug", fuse(cup, loop).cut(cyl((0, 0, 4), (0, 0, 1), 34.5, 120))),
                         Part("can", "Full can", cyl((0, 0, 4.05), (0, 0, 1), 33.1, 118), make="buy", weight=385)])
`;
const array = (Kind, text) => new Kind(new Uint8Array(Buffer.from(text, 'base64')).buffer);
async function model(id, source) {
  fs.mkdirSync(path.join(folder, id));
  fs.writeFileSync(path.join(folder, id, 'design.py'), source);
  const data = await app.call('GET /api/designs/:id/model', id, {}, new URLSearchParams());
  const parts = data.parts.map((p) => {
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(array(Float32Array, p.mesh.pos), 3)).setIndex(new THREE.BufferAttribute(array(Uint32Array, p.mesh.idx), 1));
    geometry.computeBoundsTree({ indirect: true });
    return { id: p.id, name: p.name, geometry, matrix: new THREE.Matrix4() };
  });
  return { data, parts };
}
/** Take hold where a line from one point to another first meets the mug. */
function grab({ parts }, hand, from, to) {
  const way = to.clone().sub(from).normalize(), hit = parts.map((p) => p.geometry.boundsTree.raycastFirst(new THREE.Ray(from, way), THREE.DoubleSide)).filter(Boolean).sort((a, b) => a.distance - b.distance)[0];
  const normal = hit.face.normal.clone();
  if (normal.dot(way) > 0) normal.negate();
  return planGrip({ space: new Space(parts, hit.point), hand, hit: { point: hit.point, normal }, held: new Set(['mug']), person: from });
}

before(async () => {
  registerHooks({ resolve: (name, context, next) => next(name === 'rapier' ? '@dimforge/rapier3d-compat' : name, context) });
  globalThis.matchMedia = () => ({ matches: false });
  ({ Playground } = await import('../extensions/3d-builder/viewer/playground.js'));   // also gives geometry its fast ray casting
  process.env.COPILOT_HOME = path.join(folder, '.home');
  app = await startServer({ designs: folder });
});
after(() => { app.close(); fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

test('a roomy handle takes four fingers, and a short or shallow one doesn\'t', cad, async () => {
  const hand = new Hand(files.right, 'right', 'average'), from = v(300, -250, 120), at = (deep) => v(38 + deep + 12, 0, 57);
  const roomy = await grab(await model('roomy', mug(92, 32)), hand, from, at(32));
  assert.equal(roomy.fingers.filter((f) => f.fits).length, 4);
  assert.ok(Math.abs(roomy.length.has - 92) < 6 && roomy.length.needs > 74 && roomy.length.needs < 84, JSON.stringify(roomy.length));
  assert.ok(roomy.thumb && Math.abs(roomy.room - (32 - 20.8)) < 3, `${roomy.room} mm behind the fingers`);
  const short = await grab(await model('short', mug(48, 32)), hand, from, at(32));
  assert.ok(short.fingers.filter((f) => f.fits).length <= 2 && short.length.has < 56, JSON.stringify(short.fingers));
  const shallow = await grab(await model('shallow', mug(92, 11)), hand, from, at(11));
  assert.ok(shallow.problem || shallow.kind === 'pinch' || !shallow.fingers.some((f) => f.fits) || !shallow.length, 'fingers can\'t get behind an 11 mm gap');
});

test('either hand, at any size and from any side, holds a handle thumb up and without sinking into it', cad, async () => {
  const cup = await model('sides', mug(92, 34));
  for (const [side, size, from] of [['right', 'small', v(300, -200, 90)], ['right', 'large', v(120, -400, 200)], ['left', 'average', v(300, 250, 60)], ['left', 'large', v(60, 400, 120)], ['right', 'average', v(150, 380, 40)]]) {
    const hand = new Hand(files[side], side, size), grip = await grab(cup, hand, from, v(84, 0, 57)), label = `${side} ${size}`;
    assert.ok(!grip.problem, `${label}: ${grip.problem}`);
    const bones = hand.pose(grip.angles).map((m) => m.premultiply(grip.matrix)), height = (f) => hand.at(hand.chains[f][0], bones).z;
    assert.ok(height('index') > height('little') + 20, `${label} is upside down`);
    const space = new Space(cup.parts, grip.centre);
    for (const f of [...FINGERS, 'thumb']) {
      const { at, radius } = hand.spots(f, ...grip.angles[f]);
      radius.forEach((r, i) => { if (f !== 'thumb' || i) assert.ok(r - space.nearest(v(at[i * 3], at[i * 3 + 1], at[i * 3 + 2]).applyMatrix4(grip.matrix)).d < 2.5, `${label}: ${f} sinks in`); });
    }
  }
});

test('the skin is as thick as real fingers were measured to be', () => {
  for (const size of Object.keys(SIZES)) {
    const hand = new Hand(files.right, 'right', size), { position } = hand.skin, p = v();
    for (const [n, f] of FINGERS.entries()) {
      const [, joint] = hand.chains[f].map((b) => hand.at(b)), along = hand.at(hand.chains[f][2]).sub(joint).normalize(), off = [];
      for (let i = 0; i < position.count; i++) if (hand.owner[i] === n) { p.fromBufferAttribute(position, i).sub(joint); if (Math.abs(p.dot(along)) < 6) off.push(p.addScaledVector(along, -p.dot(along)).length()); }
      const round = (2 * Math.PI * off.reduce((a, b) => a + b, 0)) / off.length;
      assert.ok(Math.abs(round - SIZES[size].round[f][0]) < 5, `${size} ${f}: ${round.toFixed(0)} mm round, measured ${SIZES[size].round[f][0]}`);
    }
  }
});

test('a held mug lifts level with its can, feels the right weight, and can be set down', cad, async () => {
  const { data, parts } = await model('carried', mug(92, 32)), hand = new Hand(files.right, 'right', 'average'), grip = await grab({ parts }, hand, v(300, -250, 120), v(82, 0, 57));
  const [body, can] = data.parts.map((p) => p.physics.mass);
  assert.ok(Math.abs(can - 385) < 0.01, 'a given weight is used as it is');
  const stage = { data, parts: new Map(parts.map((p) => [p.id, { ...p, node: { matrix: p.matrix } }])), bounds: new THREE.Box3(v(-40, -40, 0), v(90, 40, 125)), model: new THREE.Group(), extras: new THREE.Group() };
  const play = await Playground.create(stage), run = (seconds) => { for (let i = 0; i < seconds * 25; i++) play.advance(0.04); }, mugBody = play.partBody.get('mug');
  run(1);
  const start = play.placeOf(mugBody);
  play.hold(mugBody, start.clone().invert().multiply(grip.matrix), hand.rods(grip.angles), grip.centre);
  play.carry.goal.z += 120;
  run(3);
  assert.ok(Math.abs(play.placeOf(mugBody).elements[14] - start.elements[14] - 120) < 3 && play.lean() < 2, `lifted ${play.placeOf(mugBody).elements[14]} mm, leaning ${play.lean()}`);
  assert.ok(play.placeOf(play.partBody.get('can')).elements[14] > 110, 'the can came too');
  const felt = play.feel();
  assert.ok(Math.abs(felt.weight - body - can) < 12 && felt.off > 50, JSON.stringify(felt));
  play.carry.goal.z -= 125;   // a little too low: the table should stop it
  run(3);
  play.drop();
  run(1.5);
  assert.ok(play.lean() < 1 && play.placeOf(mugBody).elements[14] > -2, 'it ends up standing on the table');
  play.dispose();
});

test('a weight has to make sense', cad, async () => {
  await assert.rejects(model('weightless', mug(92, 32).replace('weight=385', 'weight=0')), /Full can needs a weight above zero/);
});

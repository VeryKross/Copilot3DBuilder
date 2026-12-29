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
import { asChecks } from '../extensions/3d-builder/viewer/checks.js';
import { planGrip, Space } from '../extensions/3d-builder/viewer/grip.js';
import { tryGrips } from '../extensions/3d-builder/viewer/gripping.js';
import { FINGERS, Hand, SIZES, readHand } from '../extensions/3d-builder/viewer/hand.js';
import { shadowArea } from '../extensions/3d-builder/viewer/shade.js';
import { CLIPS, voices } from '../extensions/3d-builder/viewer/sound.js';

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

const handOf = (() => { const made = {}; return async (side, size) => (made[side + size] ??= new Hand(files[side], side, size)); })();
const tried = ({ data, parts }, grips, more) => tryGrips({ model: data, parts, handOf, grips, ...more });

test('something light is held without shaking', cad, async () => {
  const empty = await model('empty', mug(92, 32).replace(/,\n +Part\("can".*\]\)/, '])')), { play } = await onTable(empty), body = play.partBody.get('mug');
  const hand = new Hand(files.right, 'right', 'average'), grip = await grab(empty, hand, v(300, -250, 120), v(82, 0, 57));
  for (let i = 0; i < 240; i++) play.step();
  play.hold(body, play.placeOf(body).invert().multiply(grip.matrix), hand.rods(grip.angles), grip.centre);
  play.carry.goal.z += 50;
  let fastest = 0;
  for (let i = 0; i < 480; i++) { play.advance(1 / 240); const { x, y, z } = body.rb.angvel(); fastest = Math.max(fastest, Math.hypot(x, y, z)); }
  assert.ok(fastest < 3 && play.placeOf(body).elements[14] > 45, `it turned at up to ${fastest.toFixed(1)} radians a second`);
  play.dispose();
});

test('a hand test gives the same answer wherever along the handle it starts, and it matches the real opening', cad, async () => {
  const short = await model('steady', mug(56, 32)), answers = [];
  for (const z of [42, 49, 57, 62, 71]) answers.push(...(await tried(short, [{ name: 'Handle', part: 'mug', at: [76, 0, z] }], { sizes: ['average'] }))[0].hands);
  for (const r of answers) assert.ok(r.fingersThatFit === answers[0].fingersThatFit && r.fingersThatFit < 4 && Math.abs(r.usableLength - 56) < 5, JSON.stringify(r));
});

test('a hand test says who a handle suits, what is missing, and what would be left behind', cad, async () => {
  // A drain hole under the can, and a figure standing beside the mug that nobody has joined to it.
  const cup = (tall) => mug(tall, 32).replace('return Design(parts=[', 'figure = cyl((0, -50, 0), (0, 0, 1), 8, 60)\n    return Design(parts=[Part("figure", "Figure", figure),').replace('fuse(cup, loop)', 'cut(fuse(cup, loop), cyl((0, 0, -1), (0, 0, 1), 12, 9))');
  const at = { name: 'Handle', part: 'mug', at: [76, 0, 57] }, good = await model('suits', cup(94)), [fine] = await tried(good, [at]);
  assert.equal(fine.summary, 'All 4 fingers fit for small, average, and large hands.');
  assert.deepEqual(fine.leftBehind, ['Figure'], 'the can stands in the mug, so it comes along');
  assert.ok(Math.abs(fine.weight - 385 - good.data.parts.find((p) => p.id === 'mug').physics.mass) < 1);
  const checks = asChecks([fine]);
  assert.deepEqual(checks.map((c) => [c.level, c.title]), [['pass', 'Handle fits a hand'], ['warn', 'Figure would be left behind']]);
  good.data.joints.push({ kind: 'fixed', a: 'mug', b: 'figure' });
  assert.equal((await tried(good, [at], { sizes: ['average'] }))[0].leftBehind, undefined);

  const small = await model('unsuited', cup(52)), [bad] = await tried(small, [at]);
  assert.ok(!bad.fits && /^Fingers that fit, out of 4: .*A large hand needs \d+ mm of usable length for all four, and there's \d+\./.test(bad.summary), bad.summary);
  assert.ok((await tried(small, [{ ...at, fingers: 2, sizes: ['average'] }]))[0].fits, 'two fingers can be enough');
  await assert.rejects(tried(small, [{ ...at, part: 'handle' }]), /no part called "handle"/);
  await assert.rejects(tried(small, [{ ...at, at: [300, 0, 50] }]), /nothing to hold at 300, 0, 50/);
});

/** Put a design on the table, keeping a list of the knocks it makes. */
async function onTable({ data, parts }) {
  const play = await Playground.create({ data, parts: new Map(parts.map((p) => [p.id, { ...p, node: { matrix: p.matrix } }])), bounds: new THREE.Box3(v(-40, -40, 0), v(90, 40, 125)), model: new THREE.Group(), extras: new THREE.Group() });
  let knocks = [];
  play.heard = (k) => knocks.push(k);
  return { play, run: (seconds) => { for (let i = 0; i < seconds * 25; i++) play.advance(0.04); }, heard: () => { const now = knocks; knocks = []; return now; } };
}
const between = (k) => k.between.toSorted().join(' ');

test('drops, marbles and closing lids are heard, and standing, holding and lifting are not', cad, async () => {
  const cup = await model('noisy', mug(92, 32)), { play, run, heard } = await onTable(cup), body = play.partBody.get('mug');
  run(3);
  assert.deepEqual(heard(), [], 'nothing taps while it just stands there');
  const hand = new Hand(files.right, 'right', 'average'), grip = await grab(cup, hand, v(300, -250, 120), v(82, 0, 57));
  play.hold(body, play.placeOf(body).invert().multiply(grip.matrix), hand.rods(grip.angles), grip.centre);
  for (let i = 0; i < 25; i++) { play.carry.goal.z += 4; run(0.04); }
  run(0.5);
  assert.deepEqual(heard(), [], 'nor while it\'s lifted with a can inside');
  play.drop();
  run(1.5);
  const landed = heard().find((k) => between(k) === 'bench plastic');
  assert.ok(landed.speed > 0.9 && landed.speed < 2.2, `10 cm is about 1.4 m/s when it lands, heard as ${landed.speed}`);
  play.dropBall();
  play.balls[0].rb.setTranslation({ x: 0, y: -3, z: 1 }, true);
  run(1.5);
  const [first, ...rest] = heard().filter((k) => between(k) === 'bench marble');
  assert.ok(first.speed > 1 && rest.every((k) => k.speed < first.speed / 2), 'each bounce is softer');
  play.dropBall();
  play.balls[1].rb.setTranslation({ x: 0, y: -3.6, z: 0.3 }, true);      // clear of the first one
  for (let i = 0; i < 200 && ![...play.knocks.values()].some((k) => k.left); i++) play.advance(1 / 240);
  assert.ok([...play.knocks.values()].some((k) => k.left), 'it has just landed');
  play.removeBall(play.balls.pop());
  run(0.2);
  assert.deepEqual(heard(), [], 'a marble taken away mid-knock is forgotten');
  play.dispose();

  const box = await onTable(await model('lid', fs.readFileSync(new URL('../extensions/3d-builder/examples/hinged-box/design.py', import.meta.url), 'utf8'))), [lid] = box.play.joints;
  box.play.drive(lid, lid.spec.max);
  box.run(1.5);
  box.heard();
  box.play.drive(lid, 0);
  box.run(1.5);
  assert.ok(box.heard().some((k) => between(k) === 'plastic plastic' && k.speed >= 0.15), 'the lid gives at least a tick, however gently it closes');
  box.play.dispose();
});

test('a harder knock sounds louder and brighter, a heavier one deeper, and every sound it asks for exists', () => {
  const [soft, hard] = [0.1, 1.5].map((speed) => voices({ between: ['bench', 'plastic'], speed, mass: 40 })), sum = (l) => l.reduce((n, x) => n + x.gain, 0);
  assert.ok(sum(hard) > 5 * sum(soft) && sum(soft) > 0 && hard[0].cutoff > 5 * soft[0].cutoff);
  const [light, heavy] = [10, 300].map((mass) => voices({ between: ['bench', 'plastic'], speed: 1, mass }).toSorted((a, b) => b.gain - a.gain)[0]);
  assert.ok(light.clip === 'chip' && heavy.clip === 'thud' && light.rate > 1.4 * heavy.rate && heavy.gain > 1.5 * light.gain);
  const stuff = ['bench', 'plastic', 'solid', 'rubber', 'marble'];
  for (const a of stuff) for (const b of stuff.slice(1)) for (const { clip } of voices({ between: [a, b], speed: 1, mass: 50 })) assert.ok(fs.existsSync(new URL(`../extensions/3d-builder/viewer/sounds/${clip}-1.wav`, import.meta.url)), `${a} on ${b}`);
});

test('things keep their whole shadow wherever they go, and its edges stay steady', () => {
  const sun = v(-1, 0.12, 1.25).normalize(), floor = v(), pixels = 2048;
  for (const lean of [0, 20, 45]) for (const things of [[{ at: v(0, 0, 30), radius: 60 }], [{ at: v(620, -300, 30), radius: 60 }], [{ at: v(-200, 90, 380), radius: 60 }, { at: v(500, 200, 8), radius: 8 }, { at: v(-700, -350, 8), radius: 8 }]]) {
    const up = v(0, 0, 1).applyAxisAngle(v(1, 0, 0), THREE.MathUtils.degToRad(lean)), { target, from, half, far } = shadowArea({ things, sun, up, floor, pixels });
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, 1, far);
    camera.up.set(0, 0, 1);
    camera.position.copy(from);
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
    const inside = (p, what) => { const q = p.clone().project(camera); assert.ok(Math.max(...q.toArray().map(Math.abs)) <= 1, `${what} is cut off, tilted ${lean}: ${q.toArray().map((n) => n.toFixed(2))}`); };
    for (const { at, radius } of things) {
      if (at.dot(up) < 0) continue;      // under the table
      inside(at.clone().addScaledVector(sun, -at.dot(up) / sun.dot(up)), 'the shadow on the table');
      for (const way of [v(1), v(0, 1), v(0, 0, 1), sun]) for (const s of [-radius, radius]) inside(at.clone().addScaledVector(way, s), 'the thing itself');
    }
  }
  // Sliding along changes neither the size nor, by less than a whole pixel, the place.
  let last = shadowArea({ things: [{ at: v(0, 0, 30), radius: 60 }], sun, up: v(0, 0, 1), floor, pixels });
  const { half } = last, across = v(0, 0, 1).cross(sun).normalize();
  for (let x = 1; x < 200; x += 1.7) {
    const next = shadowArea({ things: [{ at: v(x, x / 3, 30), radius: 60 }], sun, up: v(0, 0, 1), floor, pixels, half }), moved = next.target.clone().sub(last.target).dot(across) / ((2 * half) / pixels);
    assert.ok(next.half === half && Math.abs(moved - Math.round(moved)) < 1e-6);
    last = next;
  }
});

test('takes of the same knock sound alike, and plastic on plastic never thuds', () => {
  /** How bright a recording is (its average frequency, in Hz), how much of it is a low thud, and how many ms before its hit. */
  const character = (name) => {
    const file = fs.readFileSync(new URL(`../extensions/3d-builder/viewer/sounds/${name}.wav`, import.meta.url)), rate = file.readUInt32LE(24), sound = new Int16Array(new Uint8Array(file.subarray(44)).buffer);
    let all = 0, low = 0, sum = 0;
    for (let hz = 50; hz < 12000; hz += 50) {
      let re = 0, im = 0;
      sound.forEach((s, i) => { const turn = (2 * Math.PI * hz * i) / rate; re += s * Math.cos(turn); im += s * Math.sin(turn); });
      const power = re * re + im * im;
      all += power;
      sum += power * hz;
      if (hz < 500) low += power;
    }
    const size = sound.map(Math.abs), loudest = size.indexOf(Math.max(...size));
    return { bright: sum / all, low: low / all, late: (loudest / rate) * 1000 };
  };
  for (const [kind, count] of Object.entries(CLIPS)) {
    const takes = Array.from({ length: count }, (_, i) => character(`${kind}-${i + 1}`)), bright = takes.map((t) => t.bright);
    assert.ok(Math.max(...bright) < 2 * Math.min(...bright), `${kind}: ${bright.map(Math.round).join(', ')} Hz`);
    assert.ok(takes.every((t) => t.late < 10), `${kind} starts late: ${takes.map((t) => t.late.toFixed(0)).join(', ')} ms`);
    if (kind === 'clack') assert.ok(takes.every((t) => t.low < 0.25), JSON.stringify(takes));
  }
});

test('things pushed off the bench are put back as they started', cad, async () => {
  const { play, run } = await onTable(await model('pushed', mug(92, 32))), place = (id) => play.placeOf(play.partBody.get(id)).elements;
  play.setTable({ size: [1600, 760, 36], middle: v(20, 0, 60) });
  play.dropBall();
  play.balls[0].rb.setTranslation({ x: 12, y: 0, z: 1 }, true);
  play.partBody.get('mug').rb.setTranslation({ x: 12, y: 0, z: 0.5 }, true);
  run(0.3);
  assert.ok(place('mug')[14] < -100, 'past the end there is nothing to stand on');
  run(3);
  assert.ok(Math.hypot(place('mug')[12], place('mug')[13]) < 1 && place('can')[14] > -1 && play.lean() < 1, 'both are back in place');
  assert.equal(play.balls.length, 0);
  play.dispose();
});

test('a grip in a design has to make sense', cad, async () => {
  const held = (grip) => mug(92, 32).replace('weight=385)])', `weight=385)], grips=[${grip}])`);
  assert.deepEqual((await model('gripped', held('Grip("Handle", "mug", at=(76, 0, 57))'))).data.grips, [{ name: 'Handle', part: 'mug', at: [76, 0, 57], fingers: 4, sizes: ['small', 'average', 'large'] }]);
  await assert.rejects(model('grip-part', held('Grip("Handle", "loop", at=(76, 0, 57))')), /grip names a part that doesn't exist: loop/);
  await assert.rejects(model('grip-fingers', held('Grip("Handle", "mug", at=(76, 0, 57), fingers=5)')), /fingers must be from 0 to 4/);
  await assert.rejects(model('grip-size', held('Grip("Handle", "mug", at=(76, 0, 57), sizes=("huge",))')), /sizes can be small, average and large/);
  await assert.rejects(model('grip-point', held('Grip("Handle", "mug", at=(76, 0))')), /at must be a point/);
});

test('a weight has to make sense', cad, async () => {
  await assert.rejects(model('weightless', mug(92, 32).replace('weight=385', 'weight=0')), /Full can needs a weight above zero/);
});

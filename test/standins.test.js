// The shapes that stand in for parts in Try it: close-fitting parts have to stay where they were designed. Needs FreeCAD to build them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import * as THREE from 'three';
import { startServer } from '../extensions/3d-builder/server.js';
import { findTools } from '../extensions/3d-builder/tools.js';
import { separation } from '../extensions/3d-builder/viewer/separation.js';

const cad = { skip: findTools().freecad ? false : 'FreeCAD is not installed' };
const folder = fs.mkdtempSync(path.join(os.tmpdir(), '3db-standins-'));
const array = (Kind, text) => new Kind(new Uint8Array(Buffer.from(text, 'base64')).buffer);
let app, Playground, split;

/** Everything Try it needs of a design, given what its build() does. */
async function stage(name, source) {
  const id = name.replace(/\W+/g, '-').toLowerCase();
  fs.mkdirSync(path.join(folder, id));
  fs.writeFileSync(path.join(folder, id, 'design.py'), `from kit import *\nPARAMS = []\ndef build(p):${source}\n`);
  const data = await app.call('GET /api/designs/:id/model', id, {}, new URLSearchParams());
  const parts = new Map(data.parts.map((p) => [p.id, { id: p.id, node: { matrix: new THREE.Matrix4() },
    geometry: new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(array(Float32Array, p.mesh.pos), 3)).setIndex(new THREE.BufferAttribute(array(Uint32Array, p.mesh.idx), 1)) }]));
  return { data, parts, bounds: new THREE.Box3().setFromPoints(data.parts.flatMap((p) => p.bbox.map((c) => new THREE.Vector3(...c)))), model: new THREE.Group(), extras: new THREE.Group() };
}
const lift = (play, by) => { for (const { rb } of play.bodies.values()) { const { x, y, z } = rb.translation(); rb.setTranslation({ x, y, z: z + by / 100 }, true); } };
const wait = (play, seconds) => { for (let i = 0; i < seconds * 240; i++) play.step(); };
/** How far a part's middle is from where it was designed, in mm, and how far it leans, in degrees. */
function strays(play, id) {
  const { rb } = play.partBody.get(id), at = rb.worldCom(), was = rb.localCom(), q = rb.rotation();
  return { side: Math.hypot(at.x - was.x, at.y - was.y) * 100, up: (at.z - was.z) * 100 + play.floor, lean: THREE.MathUtils.radToDeg(Math.acos(Math.min(1, 1 - 2 * (q.x * q.x + q.y * q.y)))) };
}

before(async () => {
  registerHooks({ resolve: (name, context, next) => next(name === 'rapier' ? '@dimforge/rapier3d-compat' : name, context) });
  globalThis.matchMedia = () => ({ matches: false });
  ({ Playground } = await import('../extensions/3d-builder/viewer/playground.js'));
  ({ split } = await import('../extensions/3d-builder/viewer/standins.js'));
  process.env.COPILOT_HOME = path.join(folder, '.home');
  app = await startServer({ designs: folder });
});
after(() => { app.close(); fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

// room is the gap to each side, and drop how far the part is above what it rests on.
const FITS = {
  'a pin with 0.2 mm around it': { room: 0.2, source: `
    return Design(parts=[Part("block", "Block", cut(rounded_box(60, 40, 30, 4), cyl((0, 0, 6), (0, 0, 1), 10.2, 30))),
                         Part("pin", "Pin", fuse(cyl((0, 0, 6), (0, 0, 1), 10, 34), cyl((0, 0, 40), (0, 0, 1), 16, 6)))])` },
  'a jar and its lid': { room: 0.25, source: `
    lid = fuse(cyl((0, 0, 60), (0, 0, 1), 32, 4), cut(cyl((0, 0, 50), (0, 0, 1), 26.75, 11), cyl((0, 0, 49), (0, 0, 1), 24, 11)))
    return Design(parts=[Part("jar", "Jar", cut(cyl((0, 0, 0), (0, 0, 1), 30, 60), cyl((0, 0, 3), (0, 0, 1), 27, 60))), Part("lid", "Lid", lid)])` },
  'a slide between two slopes': { room: 0.2, drop: 0.2, source: `
    slot = prism_x([(-6.2, 9.8), (6.2, 9.8), (10.3, 20.2), (-10.3, 20.2)], -26, 26)
    return Design(parts=[Part("rail", "Rail", cut(box(-25, -20, 0, 25, 20, 19), slot)), Part("slide", "Slide", prism_x([(-6, 10), (6, 10), (10, 20), (-10, 20)], -25, 25))])` },
  'a pin pressed into a hole that is 0.05 mm too small': { room: 0, source: `
    return Design(parts=[Part("block", "Block", cut(box(-20, -20, 0, 20, 20, 20), cyl((0, 0, 5), (0, 0, 1), 4.95, 20))), Part("pin", "Pin", cyl((0, 0, 5), (0, 0, 1), 5, 30))])` },
  'a pin with shapes of its own': { room: 0.2, source: `
    shaft, head = cyl((0, 0, 6), (0, 0, 1), 10, 34), cyl((0, 0, 40), (0, 0, 1), 16, 6)
    return Design(parts=[Part("block", "Block", cut(rounded_box(60, 40, 30, 4), cyl((0, 0, 6), (0, 0, 1), 10.2, 30))), Part("pin", "Pin", fuse(shaft, head), hulls=[shaft, head])])` },
  'a plate of twenty pegs': { room: 0.2, source: `
    plate, pegs = box(-60, -50, 0, 60, 50, 12), []
    for i in range(20):
        x, y = -48 + 24 * (i % 5), -36 + 24 * (i // 5)
        plate = cut(plate, cyl((x, y, 2), (0, 0, 1), 5.2, 20))
        pegs.append(Part(f"peg{i}", f"Peg {i}", cyl((x, y, 2), (0, 0, 1), 5, 25)))
    return Design(parts=[Part("plate", "Plate", plate)] + pegs)` },
};
for (const [name, { room, drop = 0, source }] of Object.entries(FITS)) test(`${name} stays where it was designed`, cad, async () => {
  const play = await Playground.create(await stage(name, source));
  wait(play, 2);
  for (const id of play.partBody.keys()) {
    const { side, up, lean } = strays(play, id);
    assert.ok(side < room + 0.15 && up > -drop - 0.15 && up < 0.15 && lean < 1.5, `${id} moved ${side.toFixed(2)} mm to the side and ${up.toFixed(2)} mm up, and leans ${lean.toFixed(2)}°`);
  }
  play.dispose();
});

test('parts that really overlap are pushed apart, so the fault shows', cad, async () => {
  const play = await Playground.create(await stage('overlap', `
    return Design(parts=[Part("a", "A", box(-20, -20, 0, 0, 20, 30)), Part("b", "B", box(-2, -20, 0, 20, 20, 30))])`));
  wait(play, 2);
  assert.ok(strays(play, 'a').side + strays(play, 'b').side > 1.5);
  play.dispose();
});

test('a round base stands still, and lands flat', cad, async () => {
  const stand = await Playground.create(await stage('stand', `
    base, post, arm = cyl((0, 0, 0), (0, 0, 1), 40, 6), cyl((0, 0, 5), (0, 0, 1), 4, 60), box(-4, -4, 60, 30, 4, 68)
    return Design(parts=[Part("stand", "Stand", fuse(base, post, arm), hulls=[base, post, arm])])`));
  wait(stand, 4);
  assert.ok(strays(stand, 'stand').side < 0.3, 'it creeps along the table');
  stand.dispose();

  const jar = await Playground.create(await stage('dropped', FITS['a jar and its lid'].source));
  wait(jar, 1);
  lift(jar, 200);
  wait(jar, 2);
  assert.ok(jar.lean() < 1 && Math.abs(strays(jar, 'lid').up - strays(jar, 'jar').up) < 0.5, 'dropped level from 20 cm, it stays upright with its lid on');
  jar.dispose();
});

test('what is inside something doesn\'t go through its floor when it lands', cad, async () => {
  const play = await Playground.create(await stage('full', `
    return Design(parts=[Part("mug", "Mug", cut(cyl((0, 0, 0), (0, 0, 1), 38, 116), cyl((0, 0, 4), (0, 0, 1), 34.5, 120))),
                         Part("can", "Full can", cyl((0, 0, 4.05), (0, 0, 1), 33.1, 118), make="buy", weight=385)])`));
  wait(play, 1);
  for (const high of [30, 60, 100, 150]) {
    lift(play, high);
    let deepest = 0;
    for (let i = 0; i < 360; i++) { play.step(); deepest = Math.min(deepest, strays(play, 'can').up - strays(play, 'mug').up); }
    assert.ok(deepest > -1.5 && play.lean() < 1, `dropped ${high} mm, the can went ${(-deepest).toFixed(1)} mm into the floor`);
  }
  play.dispose();
});

test('marbles go into something hollow without being told its shape', cad, async () => {
  const play = await Playground.create(await stage('cup', `
    return Design(parts=[Part("cup", "Cup", cut(cyl((0, 0, 0), (0, 0, 1), 30, 50), cyl((0, 0, 3), (0, 0, 1), 27, 60)))])`));
  for (let i = 0; i < 4; i++) { play.dropBall(); play.balls[i].rb.setTranslation({ x: 0.1 * Math.cos(i * 1.6), y: 0.1 * Math.sin(i * 1.6), z: 0.7 + i * 0.2 }, true); }
  wait(play, 3);
  for (const { rb } of play.balls) { const { x, y, z } = rb.translation(); assert.ok(Math.hypot(x, y) < 0.27 && z < 0.4 && z > 0.1, `a marble came to rest at ${[x, y, z].map((v) => (v * 100).toFixed(1))}`); }
  play.dispose();
});

test('leaving while the parts are made ready stops the work', cad, async () => {
  const made = await stage('left', FITS['a jar and its lid'].source);
  let asked = 0;
  assert.equal(await Playground.create(made, () => ++asked > 1), null);
  assert.equal(asked, 3, 'it asks once more at the end');
  assert.ok([...made.parts.values()].every((p) => !p.solids), 'half-finished work is thrown away');
  const play = await Playground.create(made);
  assert.ok(play && made.parts.get('jar').solids.length > 1, 'coming back starts again');
  play.dispose();
});

test('the distance between shapes is exact, whichever way they touch', () => {
  const box = (x, y, z, size = 10) => ({ points: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [x + (i & 1) * size, y + ((i >> 1) & 1) * size, z + ((i >> 2) & 1) * size]), sides: [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] });
  const still = box(0, 0, 0);
  for (const [other, d, way] of [[box(13, 2, 1), 3, [1, 0, 0]], [box(2, 1, -10.5), 0.5, [0, 0, -1]], [box(13, 14, 0), 5, [0.6, 0.8, 0]], [box(3, 9.75, 2), -0.25, [0, 1, 0]], [box(2, 10, 3), 0, [0, 1, 0]], [box(4, 4, 7, 2), -3, [0, 0, 1]]]) {
    const hit = separation(still, other);
    assert.ok(Math.abs(hit.d - d) < 1e-6, `${hit.d} instead of ${d}`);
    assert.ok(hit.way.every((v, k) => Math.abs(v - way[k]) < 1e-6), `${hit.way} instead of ${way}`);
  }
});

test('cutting triangles keeps all of their area, and each side to itself', () => {
  const tris = [0, 0, 0, 10, 0, 0, 0, 10, 0, 2, 2, 0, 3, 2, 0, 2, 3, 5], area = (t) => { let sum = 0; for (let i = 0; i < t.length; i += 9) sum += new THREE.Triangle(...[0, 3, 6].map((k) => new THREE.Vector3(...t.slice(i + k, i + k + 3)))).getArea(); return sum; };
  const [low, high] = split(tris, [1, 0, 0], 4);
  assert.ok(Math.abs(area(low) + area(high) - area(tris)) < 1e-9);
  assert.ok(low.every((v, i) => i % 3 || v <= 4) && high.every((v, i) => i % 3 || v >= 4));
});

// Designs made in Blender: that they build, check, print and switch as those made in FreeCAD do. Needs Blender 5.2 or later, and FreeCAD.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startServer } from '../extensions/3d-builder/server.js';
import { findTools } from '../extensions/3d-builder/tools.js';

const { freecad, blender } = findTools(), both = { skip: freecad && blender ? false : 'FreeCAD or Blender 5.2 is not installed' };
let app, folder;

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), '3db-blender-'));
  process.env.COPILOT_HOME = path.join(folder, '.home');
  app = await startServer({ designs: folder });
});
after(() => { app.close(); fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

const at = (...names) => path.join(folder, ...names);
const make = (id, text, tool = 'blender') => { fs.mkdirSync(at(id), { recursive: true }); fs.writeFileSync(at(id, 'design.py'), `import math\nimport numpy as np\nfrom kit import *\nMADE_IN = "${tool}"\nBECAUSE = "A test."\n${text}\n`); };
const model = (id, v) => app.call('GET /api/designs/:id/model', id, undefined, new URLSearchParams(v ? { v } : {}));
const check = async (id) => Object.fromEntries((await app.call('POST /api/designs/:id/check', id, {})).map((c) => [c.title, c]));
const close = (a, b, share = 0.01) => assert.ok(Math.abs(a - b) <= Math.max(0.05, b * share), `${a} instead of ${b}`);
const refused = (what, status, words) => assert.rejects(what, (e) => { assert.equal(e.status, status, e.stack); assert.match(e.message, words); return true; });

test('every plain shape is closed and the right size', both, async () => {
  const pi = Math.PI, shapes = {
    'box(0, 0, 0, 10, 20, 30)': 6000, 'rounded_box(60, 40, 10, 8)': (2400 - (4 - pi) * 64) * 10,
    'prism([(0, 0), (30, 0), (30, 20), (0, 20)], 0, 5, holes=[[(5, 5), (10, 5), (10, 10), (5, 10)]])': 2875, 'prism_x([(0, 0), (10, 0), (0, 10)], 5, 25)': 1000,
    'cyl((1, 2, 3), (1, 1, 0), 5, 20)': pi * 500, 'cone((0, 0, 0), (0, 1, 0), 8, 0, 12)': pi * 256, 'ball((5, 5, 5), (12, 6, 9))': 4 / 3 * pi * 648, 'ring((0, 0, 0), (0, 1, 0), 20, 3)': 2 * pi ** 2 * 180,
    'lathe([(0, 0), (20, 0), (20, 5), (10, 15), (0, 15)])': pi * (2000 + 10 / 3 * 700), 'tube([(0, 0, 0), (0, 0, 40)], 5)': pi * 1000, 'hull([ball((0, 0, 0), 5), ball((30, 0, 0), 5)])': pi * (500 / 3 + 750),
    'cut(box(0, 0, 0, 20, 20, 10), cyl((10, 10, -1), (0, 0, 1), 5, 20)) + box(19, 0, 0, 30, 20, 10)': 6000 - pi * 250, 'common(box(0, 0, 0, 10, 10, 10), box(5, 5, 5, 20, 20, 20))': 125,
    'prism([(0, 0), (30, 0), (0, 20)], 0, 5).mirrored().turned("z", 30).scaled(2)': 12000,
  };
  make('shapes', `PARAMS = []\ndef build(p):\n    return Design(parts=[Part(f"p{i}", f"P{i}", s.moved(z=i * 100)) for i, s in enumerate([${Object.keys(shapes).join(',\n        ')}])])`);
  const { parts, madeIn, because } = await model('shapes');
  assert.deepEqual([madeIn, because], ['blender', 'A test.']);
  Object.values(shapes).forEach((want, i) => close(parts[i].volume, want));
  assert.equal((await check('shapes'))['Solid, watertight parts'].detail, '');
  const [hole] = parts[11].mesh.faces.filter((f) => f.kind === 'Cylinder');
  assert.deepEqual([hole.radius, hole.hole, hole.axis.map(Math.abs)], [5, true, [0, 0, 1]], 'a cut keeps track of which surface is the hole');
});

test('the owl passes every check, and its stand can be resized without sculpting again', both, async () => {
  const { id } = await app.call('POST /api/designs', { example: 'card-owl', name: 'Owl' });
  assert.equal((await model(id)).suits.app, 'blender');
  const kept = () => fs.readdirSync(at(id, '.kept')), first = kept();
  assert.equal(first.length, 1);
  for (const values of [{}, { card: 50, stack: 15, lean: 25, fit: 0.5 }, { card: 130, stack: 1.5, lean: 0, fit: 0.1 }]) {
    const { model: m } = await app.call('PUT /api/designs/:id/values', id, { values });
    close(m.parts[0].bbox[1][0] - m.parts[0].bbox[0][0], (values.card ?? 89) + 16);
    assert.deepEqual(Object.values(await check(id)).filter((c) => c.level !== 'pass'), [], JSON.stringify(values));
  }
  assert.deepEqual(kept(), first);
  const file = at(id, 'design.py');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('return 15.5 * math.sqrt', 'return 15.6 * math.sqrt'));     // something the sculpt uses, but not in it
  await model(id);
  assert.equal(kept().length, 2, 'a change to what it uses is noticed');
});

test('holes and posts can be added to a sculpt by hand, but its faces can\'t be moved', both, async () => {
  make('bean', 'PARAMS = []\n@kept\ndef bean():\n    return Sculpt((-20, -15, -3), (20, 15, 25), 0.8).ball((0, 0, 10), (15, 10, 12)).flat(0).solid()\ndef build(p):\n    return Design(parts=[Part("bean", "Bean", bean())])');
  const whole = (await model('bean')).parts[0].volume, edit = async (e) => (await app.call('PUT /api/designs/:id/edits', 'bean', { edits: [{ part: 'bean', ...e }] })).model.parts[0].volume;
  close(whole - await edit({ op: 'hole', point: [0, 0, 22], diameter: 6, depth: 5 }), Math.PI * 45, 0.1);
  close(await edit({ op: 'post', point: [0, 0, 22], diameter: 6, height: 8 }) - whole, Math.PI * 72, 0.1);
  await refused(edit({ op: 'push', point: [0, 0, 22], distance: 3 }), 422, /push\) doesn't work on a design made in Blender/);
  assert.equal(JSON.parse(fs.readFileSync(at('bean', 'edits.json'), 'utf8'))[0].op, 'post', 'what was there stays');
});

const corners = ({ mesh }) => {
  const floats = (b) => new Float32Array(new Uint8Array(Buffer.from(b, 'base64')).buffer), pos = floats(mesh.pos), idx = new Uint32Array(new Uint8Array(Buffer.from(mesh.idx, 'base64')).buffer), out = [];
  for (let i = 0; i < idx.length; i += 3) out.push([0, 1, 2].map((k) => [...pos.subarray(idx[i + k] * 3, idx[i + k] * 3 + 3)]));
  return out;
};
const facing = ([a, b, c]) => {                    // which way a triangle faces, as long as its area
  const [u, v] = [b, c].map((p) => p.map((x, i) => x - a[i]));
  return [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]].map((x) => x / 2);
};
const middle = (t) => [0, 1, 2].map((i) => (t[0][i] + t[1][i] + t[2][i]) / 3);

test('a smooth sculpt has no nicks in it, and a hollow one is closed however low it\'s cut', both, async () => {
  make('smooth', `PARAMS = []
def shell(z):
    return Sculpt((-24, -24, -24), (24, 24, 24), 0.4).ball((0, 0, 0), 20).hollow(1.2).carve(box(-30, -30, 8, 30, 30, 30)).flat(z).solid()
def build(p):
    rod = Sculpt((-30, -12, -30), (30, 12, 30), 0.3).add(tube([(-22, 0, -14), (22, 0, 14)], 7), 0).solid()
    return Design(parts=[Part("rod", "Rod", rod)] + [Part(f"s{i}", f"Shell {i}", shell(z).moved(x=60 * i + 60)) for i, z in enumerate((-15, -12, -19.4))])`);
  const { parts } = await model('smooth'), way = [22, 14].map((x) => x / Math.hypot(22, 14));
  let off = 0, all = 0;
  for (const t of corners(parts[0])) {
    const [x, y, z] = middle(t), along = x * way[0] + z * way[1], out = [x - along * way[0], y, z - along * way[1]], n = facing(t), area = Math.hypot(...n);
    if (Math.abs(along) > 24) continue;             // its ends
    all += area;
    if (n.reduce((s, v, i) => s + v * out[i], 0) < Math.cos(Math.PI / 12) * area * Math.hypot(...out)) off += area;
  }
  assert.ok(all > 1900 && off / all < 0.001, `${(off / all * 100).toFixed(3)}% of it faces more than 15 degrees away from where it should`);
  assert.ok(corners(parts[0]).length < 15000, 'and it has no more triangles than it needs');
  assert.deepEqual([-15, -12, -19.4].map((z, i) => Math.abs(parts[i + 1].bbox[0][2] - z) < 1e-4), [true, true, true], 'it stands exactly where it was cut');
  assert.equal((await check('smooth'))['Solid, watertight parts'].detail, '');
});

test('a gap that\'s carved stays open, even where the clay only just reaches it', both, async () => {
  make('gaps', `from shapes import closed
PARAMS = []
def grazed(reach):
    return Sculpt((-18, -18, -7), (18, 18, 7), 0.25).add(ring((0, 0, 0), (0, 0, 1), 13 - reach, 4), 0).carve(ball((0, 0, 0), 9)).solid()
def crumbs(seed):
    s = Sculpt((-5, -5, -5), (5, 5, 5), 0.5)
    s.a[3:-3, 3:-3, 3:-3] = np.random.default_rng(seed).choice([-0.4, 0, 0.4], s.a[3:-3, 3:-3, 3:-3].shape, p=[0.5, 0.2, 0.3])
    return s.solid(0)
def build(p):
    assert all(closed(crumbs(i)) for i in range(6)), "bits that only touch along an edge aren't closed"
    return Design(parts=[Part(f"r{i}", f"Ring {i}", grazed(r).moved(x=50 * i)) for i, r in enumerate((0.05, 0.1, 0.2))])`);
  const { parts } = await model('gaps');
  parts.forEach((part, i) => {
    const nearest = Math.min(...corners(part).flat().map(([x, y, z]) => Math.hypot(x - 50 * i, y, z)));
    assert.ok(nearest > 8.95, `something is ${(9 - nearest).toFixed(2)} mm into what was carved`);
  });
  assert.equal((await check('gaps'))['Solid, watertight parts'].detail, '');
});

test('scales overlap the way they\'re told, follow a body, and leave bare skin alone', both, async () => {
  make('scaly', `PARAMS = []
def egg():
    return Sculpt((-15, -15, -15), (15, 15, 15), 0.4).ball((0, 0, 0), 12)
SPINE = [(-20, 0, 0, 7), (0, 0, 0, 7), (8, 8, 0, 6), (8, 24, 0, 4)]
def build(p):
    eel = Sculpt((-30, -12, -12), (20, 32, 12), 0.4).limb([q[:3] for q in SPINE], [q[3] for q in SPINE])
    return Design(parts=[Part(f"p{i}", f"P{i}", s.solid().moved(z=40 * i)) for i, s in enumerate((
        egg().scales((0, 0, -1), 4, where=lambda x, y, z: z < 4), egg().scales((0, 0, 1), 4), eel.scales([SPINE], lambda x, y, z: np.interp(y, [0, 24], [4, 2.6]))))])`);
  const { parts } = await model('scaly');
  assert.equal((await check('scaly'))['Solid, watertight parts'].detail, '');
  // A scale rises gently and then drops off at its tip, so its steep faces look the way it points.
  const steep = (part, up, near) => {
    let ahead = 0, behind = 0;
    for (const t of corners(part)) {
      const n = facing(t), area = Math.hypot(...n), at = middle(t), lean = near(at) ? n.reduce((s, v, i) => s + v * up(at)[i], 0) / area : 0;
      if (lean > 0.5) ahead += area; else if (lean < -0.5) behind += area;
    }
    return [ahead, behind];
  };
  const [down, back] = steep(parts[0], () => [0, 0, -1], ([, , z]) => Math.abs(z) < 3), [up, under] = steep(parts[1], () => [0, 0, 1], ([, , z]) => Math.abs(z - 40) < 3);
  assert.ok(down > 15 && down > 1.6 * back, `${down} mm\u00b2 looks down, and ${back} up`);
  assert.ok(up > 15 && up > 1.6 * under, `${up} mm\u00b2 looks up, and ${under} down`);
  for (const [i, way, near] of [[2, [1, 0, 0], ([x]) => x > -18 && x < -4], [2, [0, 1, 0], ([, y]) => y > 13 && y < 22]]) {
    const [ahead, behind] = steep(parts[i], () => way, near);
    assert.ok(ahead > 10 && ahead > 1.6 * behind, `along the body, ${ahead} mm\u00b2 looks towards the tail and ${behind} towards the head`);
  }
  const bare = corners(parts[0]).flat().filter(([, , z]) => z > 7).map((q) => Math.hypot(...q));
  assert.ok(Math.max(...bare) < 12.05 && Math.min(...bare) > 11.9, 'skin without scales stays as it was');
  make('scaly', 'PARAMS = []\ndef build(p):\n    return Design(parts=[Part("a", "A", Sculpt((-15, -15, -15), (15, 15, 15), 0.8).ball((0, 0, 0), 12).scales((0, 0, 1), 2).solid())])');
  await refused(model('scaly'), 422, /Scales 2\.0 mm wide need a finer sculpt: a detail of 0\.33 or less/);
});

test('its files are right, and those that need FreeCAD say so', both, async () => {
  make('files', 'PARAMS = []\ndef build(p):\n    return Design(parts=[Part("a", "Ball", Sculpt((-14, -14, -2), (14, 14, 26), 1).ball((0, 0, 12), 11).flat(3).solid(), print_rot=((1, 0, 0), 180))])');
  const [size, made] = [(await model('files')).parts[0].print.size, await app.call('POST /api/designs/:id/export', 'files', { formats: ['stl', '3mf', 'blend'] })];
  const stl = fs.readFileSync(made.files.find((f) => f.name.endsWith('.stl')).path), count = stl.readUInt32LE(80), z = [];
  assert.equal(stl.length, 84 + 50 * count);
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) z.push(stl.readFloatLE(84 + 50 * i + 12 + 12 * k + 8));
  close(Math.max(...z) - Math.min(...z), size[2]);
  assert.ok(Math.abs(Math.min(...z)) < 1e-4, 'it lies on the bed');
  assert.deepEqual([made.blend.parts, made.blend.finer], [1, []]);
  const ask = (formats) => app.call('POST /api/designs/:id/export', 'files', { formats });
  await refused(ask(['step']), 422, /STEP files need a design made in FreeCAD/);
  await refused(ask(['fcstd']), 422, /made in Blender, so there's no FreeCAD file/);
  await refused(app.call('POST /api/designs/:id/stress', 'files', { part: 'a', held: [[0, 0, 3]], pushed: [[0, 0, 23]], kg: 1 }), 422, /Stress tests need a design made in FreeCAD/);
});

test('shapes that only meet along an edge are named, with where', both, async () => {
  make('edge', 'PARAMS = []\ndef build(p):\n    return Design(parts=[Part("a", "Pair", fuse(box(0, 0, 0, 10, 10, 10), box(10, 10, 0, 20, 20, 10)))])');
  assert.match((await check('edge'))['Solid, watertight parts'].detail, /Pair only touches itself along an edge, at \(10, 10, 5\)/);
});

test('a design moves to the other program and back, and nothing is lost', both, async () => {
  const plain = (w) => `PARAMS = [Param("w", "Width", ${w}, 10, 60), Param("old", "Old", 5, 1, 9)]\ndef build(p):\n    return Design(parts=[Part("a", "Block", box(0, 0, 0, p["w"], 10, 10))])`;
  make('moving', plain(20), 'freecad');
  await app.call('PUT /api/designs/:id/values', 'moving', { values: { w: 30, old: 3 } });
  await app.call('PUT /api/designs/:id/edits', 'moving', { edits: [{ op: 'hole', part: 'a', point: [5, 5, 10], normal: [0, 0, 1], diameter: 2 }] });
  const file = at('moving', 'design-blender.py'), move = (name = 'design-blender.py') => app.call('POST /api/designs/:id/switch', 'moving', { file: name });
  const next = `import numpy as np\nfrom kit import *\nMADE_IN = "blender"\nPARAMS = [Param("w", "Width", 20, 10, 60)]\ndef build(p):\n    return Design(parts=[Part("a", "Block", cut(box(0, 0, 0, p["w"], 10, 10), cyl((5, 5, -1), (0, 0, 1), 1, 20)))])\n`;
  await refused(move(), 400, /next to design\.py/);
  await refused(move('../owl/design.py'), 400, /own folder/);
  fs.writeFileSync(file, next.replace('"blender"', '"freecad"'));
  await refused(move(), 422, /made in FreeCAD too/);
  fs.writeFileSync(file, next.replace('cut(box', 'cut(bx'));
  await refused(move(), 422, /bx/);
  assert.equal((await model('moving')).madeIn, 'freecad', 'one that doesn\'t build changes nothing');
  assert.equal((await app.call('GET /api/designs/:id', 'moving')).versions.length, 0);
  fs.writeFileSync(file, next);
  const moved = await move();
  assert.deepEqual([moved.from, moved.to, moved.previous, moved.handEdits.length], ['FreeCAD', 'Blender', 1, 1]);
  const now = await model('moving'), { edits } = await app.call('GET /api/designs/:id', 'moving');
  assert.deepEqual([now.madeIn, now.params.map((p) => [p.key, p.value]), edits, fs.existsSync(file)], ['blender', [['w', 30]], [], false], 'sizes come along, and hand edits are part of it now');
  assert.equal((await model('moving', 1)).madeIn, 'freecad', 'an old version is still built by its own program');
  await app.call('POST /api/designs/:id/restore', 'moving', { v: 1 });
  const back = await model('moving');
  assert.deepEqual([back.madeIn, back.params.map((p) => p.value), (await app.call('GET /api/designs/:id', 'moving')).edits.length], ['freecad', [30, 3], 1]);
});

test('files that are dropped in go to the program that suits them', both, async () => {
  const drop = async (file) => {
    const r = await fetch(`${app.url}/api/import?name=${path.basename(file)}`, { method: 'POST', headers: { origin: app.url, 'content-type': 'application/octet-stream' }, body: fs.readFileSync(file) });
    const { id, error } = await r.json();
    assert.ok(id, error);
    return model(id);
  };
  make('drops', `PARAMS = []\ndef build(p):\n    s = Sculpt((-30, -30, -3), (30, 30, 63), 0.5).ball((0, 0, 30), 28).texture(lambda x, y, z: 0.6 * np.sin(x) * np.sin(y) * np.sin(z))\n    return Design(parts=[Part("rough", "Rough", s.flat(4).solid()), Part("plain", "Plain", box(40, 0, 0, 60, 20, 10))])`);
  const { files } = await app.call('POST /api/designs/:id/export', 'drops', { formats: ['stl'] }), [rough, plain] = files.map((f) => f.path);
  const sculpt = await drop(rough), triangles = (m) => Buffer.from(m.parts[0].mesh.idx, 'base64').length / 12;
  assert.equal(sculpt.madeIn, 'blender');
  assert.equal(triangles(sculpt), fs.readFileSync(rough).readUInt32LE(80), 'every triangle is there');
  assert.equal((await drop(plain)).madeIn, 'freecad');
});

test('a publish kit says which program was used', both, async () => {
  const words = async (id) => (await app.call('GET /api/designs/:id/publish', id)).words.ai;
  make('said', 'PARAMS = []\ndef build(p):\n    return Design(parts=[Part("a", "Block", box(0, 0, 0, 9, 9, 9))])');
  assert.match(await words('said'), /sculpted with AI: GitHub Copilot, using Blender/);
  await app.call('PUT /api/designs/:id/publish', 'said', { title: 'Said', ai: await words('said') });
  make('said', 'PARAMS = []\ndef build(p):\n    return Design(parts=[Part("a", "Block", box(0, 0, 0, 9, 9, 9))])', 'freecad');
  assert.match(await words('said'), /using FreeCAD/, 'also when it has moved since');
});

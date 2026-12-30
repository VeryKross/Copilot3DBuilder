// Runs the real server and FreeCAD against throwaway designs. Needs FreeCAD installed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Worker, startServer } from '../extensions/3d-builder/server.js';
import { findTools } from '../extensions/3d-builder/tools.js';

const tools = findTools();
const cad = { skip: tools.freecad ? false : 'FreeCAD is not installed' };
let app, folder;

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), '3db-test-'));
  process.env.COPILOT_HOME = path.join(folder, '.home');   // not the user's own slicer choice
  app = await startServer({ designs: folder });
});
after(() => {
  app.close();
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const make = async (id, source) => {
  fs.mkdirSync(path.join(folder, id));
  fs.writeFileSync(path.join(folder, id, 'design.py'), source);
};
const beam = `from kit import *
PARAMS = [Param("l", "Length", 100, 20, 200)]
def build(p):
    return Design(parts=[Part("beam", "Beam", box(0, 0, 0, p["l"], 10, 10))])
`;
const get = (url, headers = {}) => new Promise((resolve, reject) => {
  http.get(app.url + url, { headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
});

for (const example of ['hinged-box', 'wall-hooks']) {
  test(`${example} passes every check`, cad, async () => {
    const { id } = await app.call('POST /api/designs', { example, name: example });
    const checks = await app.call('POST /api/designs/:id/check', id, {});
    assert.deepEqual(checks.filter((c) => c.level !== 'pass'), []);
  });
}

test('checks catch overlaps, loose pieces, thin walls and blocked joints', cad, async () => {
  await make('broken', `from kit import *
PARAMS = []
def build(p):
    return Design(
        parts=[Part("a", "A", box(0, 0, 0, 20, 20, 20)), Part("b", "B", box(15, 0, 0, 40, 20, 20)),
               Part("fin", "Fin", box(60, 0, 0, 60.4, 30, 20)),
               Part("loose", "Loose", box(80, 0, 0, 90, 10, 10).fuse(box(95, 0, 0, 100, 10, 10))),
               Part("arm", "Arm", box(120, 0, 0, 160, 5, 5)), Part("stop", "Stop", box(140, -30, 20, 145, 40, 40))],
        joints=[Joint("revolute", "stop", "arm", "Arm", anchor=(120, 0, 2.5), axis=(0, -1, 0), max=90)])
`);
  const checks = await app.call('POST /api/designs/:id/check', 'broken', {});
  const bad = checks.filter((c) => c.level !== 'pass').map((c) => c.detail).join(' ');
  for (const expected of ['Loose is 2 separate pieces', 'A and B overlap', 'Fin is 0.40 mm', 'Arm hits Stop']) assert.match(bad, new RegExp(expected));
});

test('short ceilings held up on both sides are fine, but wide ones and ledges need supports', cad, async () => {
  await make('bridges', `from kit import *
PARAMS = []
def slot(x, width, turn=0):
    b = box(-20, -20, 0, 20, 20, 20).cut(box(-width / 2, -15, -1, width / 2, 15, 8))
    b.rotate(V(0, 0, 0), V(0, 0, 1), turn)
    b.translate(V(x, 0, 0))
    return b
def build(p):
    return Design(parts=[
        Part("narrow", "Narrow slot", slot(0, 6)), Part("angled", "Angled slot", slot(80, 6, 31)), Part("wide", "Wide slot", slot(160, 16)),
        Part("ledge", "Ledge", fuse(box(220, 0, 0, 240, 20, 20), box(240, 0, 15, 248, 20, 20)))])
`);
  const checks = await app.call('POST /api/designs/:id/check', 'bridges', {});
  const { level, detail } = checks.find((c) => c.title === 'Prints without supports');
  assert.equal(level, 'warn');
  const found = Object.fromEntries(detail.split('; ').map((d) => [d.split(' has ')[0], Number(d.match(/(\d+) mm²/)[1])]));
  assert.deepEqual(Object.keys(found), ['Wide slot', 'Ledge']);
  assert.equal(found.Ledge, 160);
  assert.ok(found['Wide slot'] > 300 && found['Wide slot'] < 480);   // its corners can be bridged
});

test('finds where printing would start in mid-air, and long level arms, but not ordinary holes and braces', cad, async () => {
  await make('midair', `from kit import *
PARAMS = []
def bar(x, points):
    s = prism_x(points, 1, 3)
    s.translate(V(x, 0, 0))
    return s
def build(p):
    post = lambda x: box(x, 0, 0, x + 6, 6, 40)
    return Design(parts=[
        Part("hook", "Hook", fuse(post(0), box(0, 5, 34, 6, 20, 40), box(0, 16, 20, 6, 20, 35))),
        Part("arm", "Arm", fuse(post(40), bar(40, [(5, 20), (25, 23.5), (25, 25.5), (5, 22)]))),
        Part("brace", "Brace", fuse(post(80), bar(80, [(5, 9), (26, 30), (26, 34), (5, 34)]))),
        Part("hole", "Hole", cut(box(120, 0, 0, 150, 20, 20), cyl((119, 10, 10), (1, 0, 0), 3, 40)))])
`);
  const checks = await app.call('POST /api/designs/:id/check', 'midair', {});
  const { level, detail } = checks.find((c) => c.title === 'Prints without supports');
  assert.equal(level, 'warn');
  assert.match(detail, /Hook has 1 place where printing starts in mid-air, at \(\d+, \d+, 20\)/);
  assert.match(detail, /Arm has 1 long, nearly level arm, at/);
  assert.ok(!/Brace|Hole/.test(detail), detail);
});

test('a wide overhang counts even in small facets, as on an STL, but a narrow strip just past 45 degrees doesn\'t', cad, async () => {
  await make('facets', `import math
import Part as P
from kit import *
PARAMS = []
def ring(x, r, z):
    return P.makePolygon([V(x + r * math.cos(math.pi * i / 4), r * math.sin(math.pi * i / 4), z) for i in range(9)])
def build(p):
    flare = fuse(P.makeLoft([ring(0, 5, 0), ring(0, 5, 20)], True, True), P.makeLoft([ring(0, 5, 20), ring(0, 10, 22.5)], True, True))
    return Design(parts=[Part("flare", "Flare", flare),
                         Part("skirt", "Skirt", prism_x([(0, 0), (10, 0), (10, 2), (12.6, 4.2), (12.6, 20), (0, 20)], 40, 100))])
`);
  const { detail } = (await app.call('POST /api/designs/:id/check', 'facets', {})).find((c) => c.title === 'Prints without supports');
  assert.match(detail, /^Flare has about 2\d\d mm² of steep overhang$/);   // eight facets of 30 mm² each
});

test('parts that differ in color get their own plates unless the user puts them together', cad, async () => {
  const ids = async (id) => (await app.call('POST /api/designs/:id/layout', id, {})).layout.map((p) => p.map((i) => i.id).sort());
  assert.deepEqual(await ids('hinged-box'), [['base'], ['lid'], ['pin']]);
  assert.deepEqual(await ids('wall-hooks'), [['hook1', 'hook2']]);   // same color
  await app.call('PUT /api/designs/:id/print', 'hinged-box', { plates: 'one' });
  assert.deepEqual(await ids('hinged-box'), [['base', 'lid', 'pin']]);
});

test('Copilot can look at a design when no canvas is on screen', { skip: cad.skip || (tools.browser ? false : 'Edge or Chrome is not installed') }, async () => {
  const { id } = await app.call('POST /api/designs', { example: 'hinged-box', name: 'unseen' });
  const [closed, open] = await Promise.all([app.picture(id, { view: 'iso' }), app.picture(id, { view: 'iso', joints: { Lid: 90 } })]);
  const pictures = [closed, open].map(({ file }) => fs.readFileSync(file));
  assert.ok(pictures.every((p) => p.subarray(1, 4).toString() === 'PNG' && p.length > 20_000), 'real drawings, not blanks');
  assert.ok(!pictures[0].equals(pictures[1]) && /iso-lid-90\.png$/.test(open.file));
});

test('stress estimate matches beam theory', cad, async () => {
  await make('beam', beam);
  const r = await app.call('POST /api/designs/:id/stress', 'beam', { part: 'beam', held: [[0, 5, 5]], pushed: [[100, 5, 5]], kg: 10 / 9.81 });
  assert.ok(Math.abs(r.peak / 6 - 1) < 0.06, `peak ${r.peak} MPa, expected 6`);
  assert.ok(Math.abs(r.bend / 1.6667 - 1) < 0.02, `bends ${r.bend} mm, expected 1.667`);
});

test('an edit that breaks the shape is refused and not saved', cad, async () => {
  const top = { part: 'beam', point: [50, 5, 10], normal: [0, 0, 1] };
  const { model } = await app.call('PUT /api/designs/:id/edits', 'beam', { edits: [{ op: 'hole', diameter: 4, ...top }] });
  assert.ok(Math.abs(model.parts[0].volume - (10000 - Math.PI * 40)) < 0.1);
  await assert.rejects(app.call('PUT /api/designs/:id/edits', 'beam', { edits: [{ op: 'hole', diameter: 30, ...top }] }), /2 pieces/);
  assert.equal((await app.call('GET /api/designs/:id', 'beam')).edits[0].diameter, 4);
});

test('restoring a version brings back sizes and edits, and keeps unsaved work', cad, async () => {
  await app.call('POST /api/designs/:id/versions', 'beam', { note: 'First' });
  await app.call('PUT /api/designs/:id/values', 'beam', { values: { l: 150 } });
  await app.call('POST /api/designs/:id/restore', 'beam', { v: 1 });
  const state = await app.call('GET /api/designs/:id', 'beam');
  assert.deepEqual(state.versions.map((v) => v.note), ['Restored from v1', 'Unsaved changes before restore', 'First']);
  assert.equal(state.dirty, false);
  assert.equal((await app.call('GET /api/designs/:id/model', 'beam', {}, new URLSearchParams())).params[0].value, 100);
});

const slab = (length) => `v 0 0 0\nv ${length} 0 0\nv ${length} 10 0\nv 0 10 0\nv 0 0 5\nv ${length} 0 5\nv ${length} 10 5\nv 0 10 5\nf 4 3 2 1\nf 5 6 7 8\nf 1 2 6 5\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\n`;
const usesSlab = `from kit import *
PARAMS = []
def build(p):
    return Design(parts=imported_parts(load_mesh("source/slab.obj")))
`;
const makeSlab = async (id) => { await make(id, usesSlab); fs.mkdirSync(path.join(folder, id, 'source', 'notes'), { recursive: true }); fs.writeFileSync(path.join(folder, id, 'source', 'slab.obj'), slab(20)); fs.writeFileSync(path.join(folder, id, 'source', 'notes', 'how.txt'), 'made by hand'); };
const longAgo = { note: 'Old', at: '2026-01-01T00:00:00.000Z' };
/** A version as they were saved before they kept imported files. */
const oldVersion = (id, v, meta) => {
  const dir = path.join(folder, id, 'versions', `v${v}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, data] of Object.entries({ 'design.py': usesSlab, 'params.json': '{}', 'edits.json': '[]', 'meta.json': JSON.stringify({ v, ...meta }) })) fs.writeFileSync(path.join(dir, name), data);
};

test('a version keeps its imported files, and restoring it brings them back', cad, async () => {
  await makeSlab('slab');
  const at = (...to) => path.join(folder, 'slab', ...to), volume = async (v) => Math.round((await app.call('GET /api/designs/:id/model', 'slab', {}, new URLSearchParams(v ? { v } : {}))).parts[0].volume), state = () => app.call('GET /api/designs/:id', 'slab');
  assert.deepEqual(Object.keys(await app.call('POST /api/designs/:id/versions', 'slab', { note: 'Short' })).sort(), ['at', 'note', 'v'], 'the list of files stays private');
  assert.equal((await state()).dirty, false);
  fs.writeFileSync(at('source', 'slab.obj'), slab(30));
  assert.equal((await state()).dirty, true, 'a replaced file is a change');
  assert.deepEqual([await volume(1), await volume()], [1000, 1500], 'the old version still shows its own file');
  fs.writeFileSync(at('source', 'extra.txt'), 'new');
  await app.call('POST /api/designs/:id/restore', 'slab', { v: 1 });
  assert.equal(await volume(), 1000);
  assert.deepEqual(fs.readdirSync(at('source'), { recursive: true }).sort(), ['notes', path.join('notes', 'how.txt'), 'slab.obj'], 'and nothing else is left lying about');
  const { versions, dirty } = await state();
  assert.deepEqual(versions.map((v) => v.note), ['Restored from v1', 'Unsaved changes before restore', 'Short']);
  assert.ok(!dirty && versions.every((v) => !v.filesNotSaved));
  assert.equal(fs.statSync(at('versions', 'v1', 'source', 'slab.obj')).ino, fs.statSync(at('versions', 'v3', 'source', 'slab.obj')).ino, 'the same file is only stored once');
  fs.writeFileSync(at('source', 'slab.obj'), slab(40));
  assert.deepEqual([await volume(1), await volume(2), await volume()], [1000, 1500, 2000], 'what a version keeps is out of reach of later changes');
  await app.call('POST /api/designs/:id/restore', 'slab', { v: 2 });
  assert.equal(await volume(), 1500);
  assert.equal(fs.readFileSync(at('source', 'extra.txt'), 'utf8'), 'new');
});

test('an old version that never kept its files says so, unless they are still the same', cad, async () => {
  await makeSlab('old');
  oldVersion('old', 1, longAgo);
  oldVersion('old', 2, { note: 'Recent', at: new Date(Date.now() + 1000).toISOString() });
  const state = () => app.call('GET /api/designs/:id', 'old');
  let { versions, dirty } = await state();
  assert.deepEqual(versions.map((v) => !!v.filesNotSaved), [false, true], 'nothing changed since v2, so its files are kept now');
  assert.equal(dirty, false);
  fs.writeFileSync(path.join(folder, 'old', 'source', 'slab.obj'), slab(30));
  await app.call('POST /api/designs/:id/restore', 'old', { v: 2 });
  assert.equal(fs.readFileSync(path.join(folder, 'old', 'source', 'slab.obj'), 'utf8'), slab(20));
  fs.writeFileSync(path.join(folder, 'old', 'source', 'slab.obj'), slab(30));
  assert.equal((await app.call('POST /api/designs/:id/restore', 'old', { v: 1 })).note, 'Restored from v1, but with the current imported files');
  assert.equal(fs.readFileSync(path.join(folder, 'old', 'source', 'slab.obj'), 'utf8'), slab(30), 'files that can\'t be brought back are left alone');
  ({ versions } = await state());
  assert.deepEqual(versions.map((v) => !!v.filesNotSaved), [false, false, false, false, false, true]);
});

test('dropped files become designs, and bad ones leave nothing behind', cad, async () => {
  const send = (name, body) => fetch(`${app.url}/api/import?name=${name}`, { method: 'POST', body });
  const brick = 'v 0 0 0\nv 20 0 0\nv 20 10 0\nv 0 10 0\nv 0 0 5\nv 20 0 5\nv 20 10 5\nv 0 10 5\nf 4 3 2 1\nf 5 6 7 8\nf 1 2 6 5\nf 2 3 7 6\nf 3 4 8 7\nf 4 1 5 8\n';
  const { id } = await (await send('brick.obj', brick)).json();
  const model = await app.call('GET /api/designs/:id/model', id, {}, new URLSearchParams());
  assert.ok(Math.abs(model.parts[0].volume - 1000) < 0.01);
  assert.equal((await send('junk.stl', 'not a model')).status, 422);
  assert.equal(fs.existsSync(path.join(folder, 'junk')), false);
  assert.equal((await send('notes.txt', 'hello')).status, 415);
});

test('other websites and paths outside the viewer are refused', async () => {
  assert.equal(await get('/'), 200);
  assert.equal(await get('/api/setup', { origin: 'http://evil.example' }), 403);
  assert.equal(await get('/api/setup', { host: 'evil.example' }), 403);
  assert.equal(await get('/..%5cserver.js'), 403);
  assert.equal(await get('/api/designs/..%5c..'), 400);
});

test('a FreeCAD with nothing to do is closed, and starts again when it is needed', cad, async () => {
  await make('rest', beam);
  const worker = new Worker(300), ask = () => worker.call('parts', { source: path.join(folder, 'rest', 'design.py'), values: {} });
  const [first] = await Promise.all([ask(), ask()]), { proc } = worker, ended = new Promise((resolve) => { proc.on('exit', resolve); });
  assert.ok(proc, 'it stays for a moment, as more often follows');
  await ended;
  assert.equal(worker.proc, null);
  assert.deepEqual(await ask(), first);
  assert.notEqual(worker.proc.pid, proc.pid);
  worker.stop();
});

test('running out of memory is not taken for a mistake in the design', cad, async () => {
  await make('heavy', `${beam.replace('def build(p):', 'def build(p):\n    raise MemoryError("Not enough memory available")')}`);
  await assert.rejects(app.call('GET /api/designs/:id/model', 'heavy', undefined, new URLSearchParams()), (e) => e.status === 507 && /^This PC ran out of memory/.test(e.message) && /not the design/.test(e.detail));
});

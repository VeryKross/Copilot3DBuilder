// Runs the real server and FreeCAD against throwaway designs. Needs FreeCAD installed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startServer } from '../extensions/3d-builder/server.js';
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

for (const example of ['hinged-box', 'wall-shelf']) {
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

test('parts that differ in color get their own plates unless the user puts them together', cad, async () => {
  const ids = async (id) => (await app.call('POST /api/designs/:id/layout', id, {})).layout.map((p) => p.map((i) => i.id).sort());
  assert.deepEqual(await ids('hinged-box'), [['base'], ['lid'], ['pin']]);
  assert.deepEqual(await ids('wall-shelf'), [['bracket1', 'bracket2']]);   // same color; the wooden board isn't printed
  await app.call('PUT /api/designs/:id/print', 'hinged-box', { plates: 'one' });
  assert.deepEqual(await ids('hinged-box'), [['base', 'lid', 'pin']]);
});

test('stress estimate matches beam theory', cad, async () => {
  await make('beam', beam);
  const r = await app.call('POST /api/designs/:id/stress', 'beam', { part: 'beam', held: [[0, 5, 5]], pushed: [[100, 5, 5]], kg: 10 / 9.81 });
  assert.ok(Math.abs(r.peak / 6 - 1) < 0.06, `peak ${r.peak} MPa, expected 6`);
  assert.ok(Math.abs(r.bend / 1.6667 - 1) < 0.02, `bends ${r.bend} mm, expected 1.667`);
});

test('paper templates are full size and show the drill holes', cad, async () => {
  const { files } = await app.call('POST /api/designs/:id/export', 'wall-shelf', { formats: ['pdf'], paper: 'a4' });
  const pdf = fs.readFileSync(files[0].path, 'latin1');
  const page = pdf.split('stream\n')[1].split('\nendstream')[0];
  const outlines = page.split('\n').filter((l) => l.endsWith(' s')).map((l) => [...l.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]/g)].map((m) => [+m[1], +m[2]]));
  const span = (pts, k) => ((Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]))) * 25.4) / 72;
  const board = outlines.toSorted((a, b) => span(b, 1) - span(a, 1))[0];
  assert.ok(Math.abs(span(board, 0) - 140) < 0.05 && Math.abs(span(board, 1) - 500) < 0.05);
  assert.equal(outlines.length, 5);   // the edge plus four pilot holes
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

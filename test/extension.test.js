// Loads the canvas extension with a stand-in for Copilot's SDK, then drives it the way Copilot does.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import manifest from '../extensions/3d-builder/extension.json' with { type: 'json' };
import { findTools } from '../extensions/3d-builder/tools.js';

const stub = `export class CanvasError extends Error { constructor(code, message) { super(message); this.code = code; } }
export const createCanvas = (definition) => definition;
export const joinSession = async (options) => { globalThis.joined = options; };`;
registerHooks({ resolve: (name, context, next) => (name === '@microsoft/copilot-sdk/extension'
  ? { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true } : next(name, context)) });

const cad = { skip: findTools().freecad ? false : 'FreeCAD is not installed' };
let canvas, project;
const ctx = (input) => ({ instanceId: 'panel', workingDirectory: project, input });
const act = (name, input) => canvas.actions.find((a) => a.name === name).handler(ctx(input));

before(async () => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), '3db-project-'));
  process.env.COPILOT_HOME = path.join(project, '.home');   // not the user's own slicer choice
  await import('../extensions/3d-builder/extension.mjs');
  [canvas] = globalThis.joined.canvases.definitions;
});
after(async () => {
  await canvas.onClose(ctx());
  fs.rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('what registers matches the manifest', () => {
  const { open, onClose, actions, ...rest } = canvas;
  assert.deepEqual({ ...rest, actions: actions.map(({ handler, ...a }) => a) }, manifest.canvases[0]);
  assert.ok(actions.every((a) => typeof a.handler === 'function'));
});

test('opens on the project it was asked from', async () => {
  const { url } = await canvas.open(ctx({}));
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await act('list_designs', {})).folder, path.join(project, 'designs'));
  await assert.rejects(canvas.open({ ...ctx({ folder: 'relative' }), instanceId: 'other' }), /full path/);
});

test('Copilot can create, check, test, save and export a design', cad, async () => {
  const { id, file } = await act('create_design', { name: 'My hooks', example: 'wall-hooks' });
  assert.equal(id, 'my-hooks');
  assert.ok(fs.existsSync(file));
  assert.ok((await act('check_design', { design: id })).every((c) => c.level === 'pass'));
  const design = await act('get_design', { design: id });
  assert.deepEqual(design.parts.map((p) => p.make), ['print', 'print']);
  const stress = await act('stress_test', { design: id, part: 'hook1', held: [[-24, 0, 60]], pushed: [[-30, -21, 7]], kg: 5 });
  assert.ok(stress.safetyMargin > 3);
  assert.equal((await act('save_version', { design: id, note: 'First' })).v, 1);
  for (const f of (await act('export_files', { design: id, formats: ['3mf', 'step'] })).files) assert.ok(fs.statSync(f).size > 1000);
  const other = await act('create_design', { name: 'Measured', tool: 'freecad', why: 'It is a plain block.' });
  fs.writeFileSync(other.file, 'from kit import *\nPARAMS = [Param("w", "Width", 20, 10, 60)]\ndef build(p):\n    b = box(0, 0, 0, p["w"], 20, 5)\n    return Design(parts=[Part("a", "Block", fuse(b, box(0, 0, 4, b.BoundBox.XMax, 5, 9)))])\n');
  await assert.rejects(act('export_files', { design: other.id, formats: ['fcstd'] }), (err) => /didn't match/.test(err.message) && /build\(\) line 5 uses a finished shape's BoundBox/.test(err.message), 'Copilot is told what to fix');
});

test('the program is decided before a design is made, and Copilot is told when it no longer suits', cad, async () => {
  await assert.rejects(act('create_design', { name: 'Undecided' }), /Decide first how it's made/);
  await assert.rejects(act('create_design', { name: 'Undecided', tool: 'blender', why: ' ' }), /in one sentence for the user/);
  const { id, file, madeIn } = await act('create_design', { name: 'Decided', tool: 'freecad', why: 'It has to "fit".' });
  assert.equal(madeIn, 'FreeCAD');
  const { madeIn: made, because, suits } = await act('get_design', { design: id });
  assert.deepEqual([made, because, suits.app], ['freecad', 'It has to "fit".', 'freecad']);
  assert.ok(!(await act('check_design', { design: id })).some((c) => c.level === 'note'));
  fs.writeFileSync(file, `import math
import Part as P
from kit import *
PARAMS = []
def build(p):
    at = lambda i, j: V(9 * math.sin(math.pi * j / 16) * math.cos(math.pi * i / 8), 9 * math.sin(math.pi * j / 16) * math.sin(math.pi * i / 8), 9 * math.cos(math.pi * j / 16))
    tris = [t for i in range(16) for j in range(16) for t in ([(at(i, j), at(i, j + 1), at(i + 1, j + 1))] if j < 15 else []) + ([(at(i, j), at(i + 1, j + 1), at(i + 1, j))] if j else [])]
    ball = P.makeSolid(P.makeShell([P.Face(P.makePolygon([*t, t[0]])) for t in tris]))
    return Design(parts=[Part("a", "Pebble", ball)])
`);
  const note = (await act('check_design', { design: id })).find((c) => c.level === 'note');
  assert.match(note.detail, /Pebble is sculpted, so Blender suits this design best\. It's made in FreeCAD\..*switch_tool/);
});

/** Listens like a canvas page. answer(event) gives what it sends back for a picture; nothing means it never answers. */
async function openPage(url, answer) {
  const stop = new AbortController(), seen = [];
  const { body } = await fetch(new URL('/api/events?viewer=test', url), { signal: stop.signal });
  (async () => {
    for await (const chunk of body.pipeThrough(new TextDecoderStream())) for (const line of chunk.split('\n').filter((l) => l.startsWith('data: '))) {
      const e = JSON.parse(line.slice(6)), reply = ['picture', 'hands'].includes(e.type) && answer(e);
      seen.push(e);
      if (reply) fetch(new URL(`/api/pictures/${e.shot}`, url), { method: 'POST', body: JSON.stringify(reply) });
    }
  })().catch(() => {});
  return { seen, close: () => stop.abort() };
}
const draws = (e) => ({ image: `data:image/png;base64,${Buffer.from(JSON.stringify(e.options)).toString('base64')}` });

test('look waits for a canvas that is still opening, and answers every call made at once', cad, async () => {
  const { url } = await canvas.open(ctx({ design: 'my-hooks' }));
  const calls = [{ view: 'iso' }, { view: 'right' }, { view: 'right', section: 'x' }, { view: 'iso', explode: 0.5 }].map((options) => act('look', { design: 'my-hooks', ...options }));
  await new Promise((r) => setTimeout(r, 400));
  const page = await openPage(url, draws);
  const files = (await Promise.all(calls)).map((r) => r.file);
  assert.deepEqual(files.map((f) => path.basename(f)), ['iso.png', 'right.png', 'right-section-x.png', 'iso-explode-0-5.png']);
  assert.deepEqual(JSON.parse(fs.readFileSync(files[2], 'utf8')), { view: 'right', section: 'x' }, 'each file holds its own picture');
  await canvas.open(ctx({ design: 'my-hooks' }));
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(page.seen.some((e) => e.type === 'show' && e.id === 'my-hooks'), 'reopening tells a page that is already there');
  page.close();
});

test('look says what went wrong, and starts over when the canvas is reopened', cad, async () => {
  const { url } = await canvas.open(ctx({}));
  const broken = await openPage(url, () => ({ error: 'No graphics' }));
  await assert.rejects(act('look', { design: 'my-hooks' }), /couldn't be drawn. No graphics/);
  broken.close();
  const leaving = await openPage(url, () => { setTimeout(() => leaving.close(), 50); });
  const looking = act('look', { design: 'my-hooks', view: 'back' });
  while (!leaving.seen.some((e) => e.type === 'picture')) await new Promise((r) => setTimeout(r, 20));
  const next = await openPage(url, draws);
  assert.match((await looking).file, /back\.png$/);
  next.close();
});

test('Copilot can try a design in a hand, and checks do it only for designs that are meant to be held', cad, async () => {
  const { url } = await canvas.open(ctx({})), asked = [];
  const page = await openPage(url, (e) => { asked.push(e.options); return e.options.grips?.[0].at[0] === 9 ? { error: 'There\'s nothing to hold' } : { tried: [{ name: 'Handle', fits: false, summary: 'Too short.' }], ...draws(e) }; });
  await assert.rejects(act('hand_test', { design: 'my-hooks' }), /doesn't say where it's held/);
  await assert.rejects(act('hand_test', { design: 'my-hooks', part: 'hook1', at: [9, 0, 0] }), /couldn't be tried in a hand. There's nothing to hold/);
  const { grips, picture } = await act('hand_test', { design: 'my-hooks', part: 'hook1', at: [-24, 0, 30], fingers: 2, side: 'both' });
  assert.equal(grips[0].summary, 'Too short.');
  assert.ok(fs.statSync(picture).size > 0);
  assert.deepEqual(asked.at(-1), { grips: [{ name: 'Hook 1', part: 'hook1', at: [-24, 0, 30], fingers: 2 }], sides: ['right', 'left'], picture: true });

  const before = asked.length, file = path.join(project, 'designs', 'my-hooks', 'design.py'), was = fs.readFileSync(file, 'utf8');
  assert.ok(!(await act('check_design', { design: 'my-hooks' })).some((c) => /hand/.test(c.title)));
  assert.equal(asked.length, before, 'nothing to try');
  const { id, file: held } = await act('create_design', { name: 'Held', tool: 'freecad', why: 'It is a plain handle.' });
  fs.writeFileSync(held, 'from kit import *\nPARAMS = []\ndef build(p):\n    return Design(parts=[Part("bar", "Bar", cyl((0, 0, 0), (0, 0, 1), 12, 90))], grips=[Grip("Bar", "bar", at=(0, 0, 45))])\n');
  assert.deepEqual((await act('check_design', { design: id })).at(-1), { level: 'warn', title: 'Handle doesn\'t suit every hand', detail: 'Too short.' });
  assert.equal(fs.readFileSync(file, 'utf8'), was);
  page.close();
});

test('a note from the hand reaches Copilot with its measurements', cad, async () => {
  const { url } = await canvas.open(ctx({})), handTest = { hand: 'average right', fingersThatFit: 2, usableLength: 52, neededLength: 78 };
  const { id } = await (await fetch(new URL('/api/designs/my-hooks/comments', url), { method: 'POST', body: JSON.stringify({ text: 'Too short', kind: 'hand', targets: [{ part: 'hook1' }], handTest }) })).json();
  assert.deepEqual((await act('get_design', { design: 'my-hooks' })).openNotes.find((n) => n.id === id).handTest, handTest);
});

test('the hand, workbench and sound choices survive being changed quickly', async () => {
  const { url } = await canvas.open(ctx({})), set = (on) => fetch(new URL('/api/preferences', url), { method: 'PUT', body: JSON.stringify({ workbench: on }) }), read = async () => (await fetch(new URL('/api/setup', url))).json();
  const first = await read();
  assert.deepEqual([first.hand, first.workbench, first.sound], [false, false, true], 'to begin with');
  assert.ok((await Promise.all([...Array.from({ length: 12 }, (_, i) => set(i % 2 === 1)), fetch(new URL('/api/preferences', url), { method: 'PUT', body: '{"hand":true,"sound":false,"slicer":"orca"}' })])).every((r) => r.ok));
  const { hand, workbench, sound } = await read();
  assert.deepEqual([hand, workbench, sound], [true, true, false]);
});

test('errors reach Copilot in plain words', cad, async () => {
  await assert.rejects(act('check_design', { design: 'nope' }), /no design called "nope"/);
});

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
  for (const f of await act('export_files', { design: id, formats: ['3mf', 'step'] })) assert.ok(fs.statSync(f).size > 1000);
});

/** Listens like a canvas page. answer(event) gives what it sends back for a picture; nothing means it never answers. */
async function openPage(url, answer) {
  const stop = new AbortController(), seen = [];
  const { body } = await fetch(new URL('/api/events?viewer=test', url), { signal: stop.signal });
  (async () => {
    for await (const chunk of body.pipeThrough(new TextDecoderStream())) for (const line of chunk.split('\n').filter((l) => l.startsWith('data: '))) {
      const e = JSON.parse(line.slice(6)), reply = e.type === 'picture' && answer(e);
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

test('errors reach Copilot in plain words', cad, async () => {
  await assert.rejects(act('check_design', { design: 'nope' }), /no design called "nope"/);
});

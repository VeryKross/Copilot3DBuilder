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
  const { id, file } = await act('create_design', { name: 'My shelf', example: 'wall-shelf' });
  assert.equal(id, 'my-shelf');
  assert.ok(fs.existsSync(file));
  assert.ok((await act('check_design', { design: id })).every((c) => c.level === 'pass'));
  const design = await act('get_design', { design: id });
  assert.deepEqual(design.parts.map((p) => p.make), ['print', 'print', 'cut']);
  const stress = await act('stress_test', { design: id, part: 'bracket1', held: [[-155, 0, 36]], pushed: [[-155, -50, 90]], kg: 5 });
  assert.ok(stress.safetyMargin > 3);
  assert.equal((await act('save_version', { design: id, note: 'First' })).v, 1);
  for (const f of await act('export_files', { design: id, formats: ['3mf', 'step'] })) assert.ok(fs.statSync(f).size > 1000);
});

test('errors reach Copilot in plain words', cad, async () => {
  await assert.rejects(act('check_design', { design: 'nope' }), /no design called "nope"/);
  await assert.rejects(act('look', { design: 'my-shelf' }), /Open the 3D Builder canvas first/);
});

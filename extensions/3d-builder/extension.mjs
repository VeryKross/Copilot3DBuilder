import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CanvasError, createCanvas, joinSession } from '@microsoft/copilot-sdk/extension';
import manifest from './extension.json' with { type: 'json' };
import { startServer } from './server.js';

const [declaration] = manifest.canvases;
const servers = new Map();   // designs folder -> running server
const open = new Map();      // canvas instance -> designs folder

/** Designs live with the project. A chat without a project gets a folder in Documents. */
function folderFor(input, workingDirectory) {
  if (input?.folder) {
    if (!path.isAbsolute(input.folder)) throw new CanvasError('bad_folder', 'Give the full path of the designs folder');
    return path.normalize(input.folder);
  }
  const home = os.homedir();
  const project = workingDirectory && path.resolve(workingDirectory.replace(/^\\\\\?\\/, ''));
  const usable = project && project !== home && !project.startsWith(path.join(home, '.copilot')) && fs.existsSync(project);
  return usable ? path.join(project, 'designs') : path.join(home, 'Documents', '3D Builder');
}

function serverFor(folder) {
  if (!servers.has(folder)) {
    const starting = startServer({ designs: folder });
    servers.set(folder, starting);
    starting.catch(() => servers.delete(folder));
  }
  return servers.get(folder);
}

async function current(ctx) {
  const folder = open.get(ctx.instanceId) || folderFor(null, ctx.workingDirectory);
  return serverFor(folder);
}

const handlers = {
  list_designs: async (app) => {
    const { folder, designs, examples, tools, slicer, printers } = await app.call('GET /api/setup');
    return { folder, designs, examples, tools, slicer: slicer?.name ?? null, slicerProblem: slicer?.problem ?? undefined, printer: printers[0]?.name };
  },
  choose_slicer: (app, { slicer }) => app.call('PUT /api/slicer', { slicer }),
  create_design: async (app, { name, example, tool, why }) => {
    if (!example && !(tool && why?.trim())) throw new Error('Decide first how it\'s made. Give tool ("freecad" for anything mechanical or that has to fit or be resized, "blender" if any part to print is sculpted) and why, in one sentence for the user.');
    const made = await app.call('POST /api/designs', { name, example, tool, why });
    app.emit({ type: 'show', id: made.id });
    return made;
  },
  show_design: async (app, { design }) => {
    await app.call('GET /api/designs/:id', design);
    app.emit({ type: 'show', id: design });
    return { shown: design };
  },
  get_design: async (app, { design }) => {
    const state = await app.call('GET /api/designs/:id', design);
    const model = await app.call('GET /api/designs/:id/model', design, {}, new URLSearchParams());
    return {
      file: path.join(state.folder, 'design.py'), unsavedChanges: state.dirty, versions: state.versions.slice(0, 10), print: state.print, handEdits: state.edits,
      sizes: model.params.map(({ key, label, value, min, max, unit }) => ({ key, label, value, min, max, unit })),
      parts: model.parts.map((p) => ({ id: p.id, name: p.name, make: p.make, material: p.material, color: p.color, box: p.bbox, grams: Math.round(p.physics.mass * 10) / 10 })),
      joints: model.joints.map(({ kind, name, a, b, min, max }) => ({ kind, name, a, b, min, max })), steps: model.steps.length,
      grips: model.grips, madeIn: model.madeIn, because: model.because || undefined, suits: model.suits,
      openNotes: state.comments.filter((c) => c.status === 'open').map(({ id, text, targets, image, handTest }) => ({ id, text, targets, image: image && path.join(state.folder, image), handTest })),
    };
  },
  check_design: async (app, { design }) => {
    const checks = await app.call('POST /api/designs/:id/check', design, {}), { madeIn, suits } = await app.call('GET /api/designs/:id/model', design, {}, new URLSearchParams());
    return madeIn === suits.app ? checks : [...checks, { level: 'note', title: 'Made in the other program',
      detail: `${suits.why} It's made in ${madeIn === 'blender' ? 'Blender' : 'FreeCAD'}. If the change you're making brought this about, tell the user and recreate it with switch_tool. If it was already like this, mention it at most once and leave it.` }];
  },
  switch_tool: (app, { design, file }) => app.call('POST /api/designs/:id/switch', design, { file }),
  look: (app, { design, ...options }) => app.picture(design, options),
  stress_test: async (app, { design, ...test }) => {
    const { peak, peakAt, factor, bend, strength, material } = await app.call('POST /api/designs/:id/stress', design, test);
    return { peakMPa: peak, at: peakAt, safetyMargin: factor, bendsMm: bend, limitMPa: strength, material };
  },
  hand_test: (app, { design, ...test }) => app.handTest(design, test),
  estimate_print: (app, { design }) => app.call('POST /api/designs/:id/slice', design, {}),
  save_version: (app, { design, note }) => app.call('POST /api/designs/:id/versions', design, { note }),
  finish_note: (app, { design, note, reply }) => app.call('PATCH /api/designs/:id/comments/:cid', design, { status: 'done', reply }, null, note),
  export_files: async (app, { design, formats }) => {
    const { files, variables, blend } = await app.call('POST /api/designs/:id/export', design, { formats });
    return { files: files.map((f) => f.path), ...(variables && { freecad: { settingsTried: variables.tried, leftAsTheyAre: variables.fixed, notCompared: variables.skipped } }),
      ...(blend && { blender: { parts: blend.parts, faces: blend.faces, finerSculpts: blend.finer.map(({ part, file, used, triangles }) => ({ part, file, used, triangles })) } }) };
  },
  publish_kit: async (app, { design, ...words }) => {
    const { folder, made, todo, movie } = await app.call('POST /api/designs/:id/publish', design, { words });
    return { folder, files: made.files, keptUserEdits: made.kept, toDo: todo.filter((t) => !t.done).map((t) => t.text),
      movie: { 'no-ffmpeg': 'Not made: FFmpeg isn\'t installed. It\'s optional.', 'no-steps': 'Not made: the design has no assembly steps.' }[movie] };
  },
};

await joinSession({ canvases: { definitions: [createCanvas({
  ...declaration,
  actions: declaration.actions.map((action) => ({
    ...action,
    handler: async (ctx) => {
      try {
        return await handlers[action.name](await current(ctx), ctx.input || {});
      } catch (e) {
        throw e instanceof CanvasError ? e : new CanvasError('3d_builder', e.detail || e.trace ? `${e.message}\n${e.detail ?? e.trace.slice(-1500)}` : e.message);
      }
    },
  })),
  open: async (ctx) => {
    const folder = folderFor(ctx.input, ctx.workingDirectory);
    const app = await serverFor(folder);
    open.set(ctx.instanceId, folder);
    const { design } = ctx.input || {};
    // A page that's already open doesn't reload for a new address, so tell it too.
    if (design) app.call('GET /api/designs/:id', design).then(() => app.emit({ type: 'show', id: design }), () => {});
    return { title: '3D Builder', url: `${app.url}/${design ? `#${encodeURIComponent(design)}` : ''}` };
  },
  onClose: async (ctx) => {
    const folder = open.get(ctx.instanceId);
    open.delete(ctx.instanceId);
    if (folder && ![...open.values()].includes(folder)) {
      const app = await servers.get(folder)?.catch(() => null);
      servers.delete(folder);
      app?.close();
    }
  },
})] } });

// The 3D Builder server. Runs inside the canvas extension, or by itself with "npm start".
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { findTools, settingsFile } from './tools.js';
import { PLAIN, Slicer } from './slicers.js';

const ROOT = import.meta.dirname;
const EXAMPLES = path.join(ROOT, 'examples');
const IMPORTS = { '.step': 'step', '.stp': 'step', '.stl': 'mesh', '.obj': 'mesh', '.3mf': 'mesh', '.svg': 'outline', '.dxf': 'outline' };
const EDITS = {
  hole: ['diameter', 'depth'], post: ['diameter', 'height'], block: ['width', 'length', 'height'],
  pocket: ['width', 'length', 'depth'], push: ['distance'], round: ['size', 'bevel'],
};

const PLUGIN = path.join(ROOT, '..', '..', 'plugin.json');
const versionOnDisk = async () => JSON.parse(await fsp.readFile(PLUGIN, 'utf8')).version;
const VERSION = await versionOnDisk().catch(() => null);
/** Updating the plugin replaces its files, but a running copy keeps its old code until extensions reload. */
const newerVersion = async () => { const now = await versionOnDisk().catch(() => VERSION); return now === VERSION ? null : now; };

const fail = (status, message) => Object.assign(new Error(message), { status });
const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const titleOf = (id) => id.replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase());

async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
}
async function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2));
  await fsp.rename(tmp, file);
}

// ---------- FreeCAD worker ----------

class Worker {
  pending = new Map();
  nextId = 1;
  tail = Promise.resolve();

  start() {
    const python = findTools().freecad;
    if (!python) throw fail(424, "FreeCAD isn't installed. 3D Builder needs it to make shapes.");
    const proc = this.proc = spawn(python, [path.join(ROOT, 'engine', 'run.py')], {
      stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' }, windowsHide: true });
    let log = '';
    proc.stderr.on('data', (d) => { log = (log + d).slice(-4000); });
    proc.stdin.on('error', () => {});
    this.ready = new Promise((resolve, reject) => {
      createInterface({ input: proc.stdout }).on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.ready) return resolve();
        this.pending.get(msg.id)?.(msg);
        this.pending.delete(msg.id);
      });
      const down = (why) => {
        reject(fail(500, `${why}. ${log.trim().split('\n').pop()}`));
        if (this.proc === proc) this.proc = null;
        for (const done of this.pending.values()) done({ error: why, trace: log });
        this.pending.clear();
      };
      proc.on('error', (e) => down(`FreeCAD couldn't start: ${e.message}`));
      proc.on('exit', (code) => down(this.timedOut ? 'That took too long, so it was stopped' : `FreeCAD stopped (code ${code})`));
    });
    this.ready.catch(() => {});
  }

  call(op, args, timeout = 120_000) {
    const run = async () => {
      this.timedOut = false;
      if (!this.proc) this.start();
      await this.ready;
      const id = this.nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.timedOut = true; this.proc?.kill(); }, timeout);
        this.pending.set(id, (msg) => {
          clearTimeout(timer);
          if (!msg.error) return resolve(msg.result);
          reject(Object.assign(fail(422, msg.error.replace(/^ValueError: /, '')), { trace: msg.trace }));
        });
        this.proc.stdin.write(`${JSON.stringify({ id, op, args })}\n`);
      });
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => {});
    return result;
  }

  stop() { this.proc?.kill(); }
}

// ---------- server ----------

export async function startServer({ designs, port = 0 }) {
  await fsp.mkdir(designs, { recursive: true });
  const cad = new Worker();
  // Slow jobs get their own FreeCAD, so the view and the print plates never queue behind them.
  const checker = new Worker();
  const solver = new Worker();
  const listeners = new Set();
  const emit = (event) => { for (const res of listeners) res.write(`data: ${JSON.stringify(event)}\n\n`); };
  let origins = [];

  const locks = new Map();
  const locked = (id, fn) => {
    const next = (locks.get(id) || Promise.resolve()).then(fn, fn);
    locks.set(id, next.catch(() => {}));
    return next;
  };

  // ---------- design storage ----------

  function designDir(id) {
    if (!/^[a-z0-9][a-z0-9-]{0,60}$/.test(id)) throw fail(400, 'Bad design name');
    const dir = path.join(designs, id);
    if (!fs.existsSync(path.join(dir, 'design.py'))) throw fail(404, `There's no design called "${id}"`);
    return dir;
  }
  function versionDir(dir, v) {
    if (!/^[1-9]\d{0,4}$/.test(String(v))) throw fail(400, 'Bad version number');
    const vdir = path.join(dir, 'versions', `v${v}`);
    if (!fs.existsSync(vdir)) throw fail(404, `Version ${v} doesn't exist`);
    return vdir;
  }
  const valuesOf = (dir) => readJson(path.join(dir, 'params.json'), {});
  const editsOf = (dir) => readJson(path.join(dir, 'edits.json'), []);
  const notesOf = (dir) => readJson(path.join(dir, 'comments.json'), []);

  /** What the engine needs to build a design, or one of its saved versions. Imported files stay in the design folder. */
  async function source(id, v) {
    const dir = designDir(id);
    if (!v) return { source: path.join(dir, 'design.py'), values: await valuesOf(dir), edits: await editsOf(dir) };
    const from = versionDir(dir, v);
    const temp = path.join(dir, `.v${v}.py`);
    await fsp.copyFile(path.join(from, 'design.py'), temp);
    return { source: temp, values: await valuesOf(from), edits: await editsOf(from) };
  }

  async function versionsOf(dir) {
    const names = await fsp.readdir(path.join(dir, 'versions')).catch(() => []);
    const metas = await Promise.all(names.filter((n) => /^v\d+$/.test(n)).map((n) => readJson(path.join(dir, 'versions', n, 'meta.json'), null)));
    return metas.filter(Boolean).sort((a, b) => b.v - a.v);
  }

  async function isDirty(dir, latest) {
    if (!latest) return true;
    const vdir = path.join(dir, 'versions', `v${latest.v}`);
    const print = async (d) => JSON.stringify([(await fsp.readFile(path.join(d, 'design.py'), 'utf8')).replaceAll('\r\n', '\n'),
      Object.entries(await valuesOf(d)).sort(), await editsOf(d)]);
    return (await print(dir)) !== (await print(vdir));
  }

  async function saveVersion(dir, note) {
    const v = ((await versionsOf(dir))[0]?.v || 0) + 1;
    const vdir = path.join(dir, 'versions', `v${v}`);
    await fsp.mkdir(vdir, { recursive: true });
    await fsp.copyFile(path.join(dir, 'design.py'), path.join(vdir, 'design.py'));
    await writeJson(path.join(vdir, 'params.json'), await valuesOf(dir));
    await writeJson(path.join(vdir, 'edits.json'), await editsOf(dir));
    const meta = { v, note: String(note || '').slice(0, 300), at: new Date().toISOString() };
    await writeJson(path.join(vdir, 'meta.json'), meta);
    return meta;
  }

  async function state(id) {
    const dir = designDir(id);
    const versions = await versionsOf(dir);
    return { id, folder: dir, versions, dirty: await isDirty(dir, versions[0]), comments: await notesOf(dir), edits: await editsOf(dir), print: await readJson(path.join(dir, 'print.json'), {}) };
  }

  const listDesigns = async () => (await fsp.readdir(designs, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(designs, d.name, 'design.py'))).map((d) => d.name);

  async function freeName(wanted) {
    const base = slug(wanted) || 'design';
    for (let n = 1; ; n++) {
      const id = n === 1 ? base : `${base}-${n}`;
      if (!fs.existsSync(path.join(designs, id))) return id;
    }
  }

  // ---------- printing ----------

  const slicers = new Map();   // kind -> Slicer, kept because it remembers the profiles it has read

  /** The user's preferred slicer, or the one they have. Null when neither is installed. */
  async function slicer() {
    const { bambu, orca } = findTools(), { slicer: wanted } = await readJson(settingsFile(), {}).catch(() => ({}));
    const tool = [bambu, orca].find((t) => t && t.kind === wanted) || bambu || orca;
    if (!tool) return null;
    const known = slicers.get(tool.kind)?.tool;
    if (known?.exe !== tool.exe || known.data !== tool.data) slicers.set(tool.kind, new Slicer(tool));
    return slicers.get(tool.kind);
  }

  async function printerFor(id, using, wanted) {
    const printers = using ? await using.printers() : PLAIN;
    const saved = wanted || (await readJson(path.join(designDir(id), 'print.json'), {})).printer;
    return printers.find((p) => p.id === saved) || printers.find((p) => p.current) || printers[0];
  }

  /** One plate per color unless the user chose otherwise: most printers purge filament at every swap. */
  const splits = (settings) => settings.plates !== 'one';

  /** Where every part goes, with its chosen filament, for one of the two plate arrangements. */
  async function plan(id, { v, byColor, formats = [], paper }, folder = path.join(designDir(id), 'exports')) {
    const settings = await readJson(path.join(designDir(id), 'print.json'), {});
    const using = await slicer(), printer = await printerFor(id, using);
    const src = await source(id, v);
    const design = await cad.call('parts', src);
    const chosen = { ...settings.filaments?.[printer.key] };
    for (const [key, name] of Object.entries(chosen)) if (!await using?.has(name)) delete chosen[key];   // deleted or renamed since
    const parts = new Map(design.parts.filter((p) => p.make === 'print')
      .map((p) => [p.id, { id: p.id, name: p.name, color: p.color, filament: chosen[p.id] || chosen['*'] || printer.filament }]));
    const split = byColor ?? splits(settings);
    const spools = Object.fromEntries([...parts.values()].map((p) => [p.id, `${p.color}|${p.filament}`]));
    const out = await cad.call('export', { ...src, out_dir: folder, name: v ? `${id}-v${v}` : id,
      bed: printer.bed, avoid: printer.avoid || [], reach: printer.reach, tower: printer.tower, formats, spools, split, paper: paper === 'a4' ? 'a4' : 'letter' });
    return { using, printer, parts, split, out };
  }

  const stem = (id, v) => (v ? `${id}-v${v}` : id);

  async function toProject(id, body, { slice, byColor, save }) {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), '3db-parts-'));
    try {
      const { using, printer, parts, out } = await plan(id, { ...body, byColor, formats: ['placed'] }, tmp);
      const problem = using ? await using.problem() : 'Install Bambu Studio or OrcaSlicer to estimate prints.';
      if (problem) throw fail(422, problem);
      const plates = out.layout.map((plate, n) => ({
        tower: out.towers[n],
        name: plate.map((i) => parts.get(i.id).name).join(', ').slice(0, 60),
        parts: plate.map((i) => ({ ...parts.get(i.id), stl: out.placed[i.id], x: i.x, y: i.y })),
      }));
      if (!plates.length) throw fail(422, 'This design has nothing to print');
      const saveTo = save ? path.join(designDir(id), 'exports', `${stem(id, body.v)}-${using.id}.3mf`) : null;
      if (saveTo) await fsp.mkdir(path.dirname(saveTo), { recursive: true });
      return { using, printer, saveTo, ...(await using.project({ printer, plates, slice, saveTo })) };
    } catch (e) {
      const { tower } = await printerFor(id, await slicer());
      if (!tower || (tower.grow ?? 1) > 2 || !/(prime|wipe) tower is .*(outside|too close)/i.test(e.message)) throw e;
      tower.grow = (tower.grow ?? 1) * 1.4;   // it needed more room than expected; remembered for later layouts too
      return toProject(id, body, { slice, byColor, save });
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  }
  const totals = (plates) => ({
    plates, seconds: plates.reduce((n, p) => n + p.seconds, 0), grams: plates.reduce((n, p) => n + p.grams, 0),
    changes: plates.reduce((n, p) => n + p.changes, 0),
  });

  async function estimate(id, body) {
    const settings = await readJson(path.join(designDir(id), 'print.json'), {});
    const byColor = splits(settings);
    const mine = await toProject(id, body, { slice: true, byColor });
    const colors = new Set(mine.plates.flatMap((p) => p.used.map((u) => `${u.color}|${u.filament}`)));
    const other = colors.size > 1 ? await toProject(id, body, { slice: true, byColor: !byColor }).catch(() => null) : null;
    const same = other && other.plates.length === mine.plates.length && totals(other.plates).changes === totals(mine.plates).changes;   // the parts can't share a bed anyway
    return {
      slicer: mine.using.name, printer: mine.printer.name, nozzle: mine.printer.nozzle, process: mine.printer.process.split(' @')[0], byColor,
      chosen: totals(mine.plates), other: other && !same ? totals(other.plates) : null,
    };
  }

  // ---------- routes ----------

  const routes = {
    'GET /api/setup': async () => {
      const tools = findTools(), using = await slicer(), printers = using ? await using.printers() : PLAIN;
      using?.filaments(printers.find((p) => p.current) || printers[0]).catch(() => {});   // have them ready for Build it
      return {
        version: VERSION, updated: await newerVersion(),
        folder: designs, designs: await listDesigns(), examples: await fsp.readdir(EXAMPLES).catch(() => []), printers,
        tools: { freecad: !!tools.freecad, bambu: !!tools.bambu, orca: !!tools.orca },
        slicers: [tools.bambu, tools.orca].filter(Boolean).map((t) => ({ id: t.kind, name: t.name })),
        slicer: using && { id: using.id, name: using.name, problem: await using.problem() },
      };
    },
    'PUT /api/slicer': async (body) => {
      const name = { bambu: 'Bambu Studio', orca: 'OrcaSlicer' }[body.slicer], file = settingsFile();
      if (!name) throw fail(400, 'Choose "bambu" or "orca"');
      if (!findTools()[body.slicer]) throw fail(422, `${name} isn't installed on this PC`);
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await writeJson(file, { ...await readJson(file, {}).catch(() => ({})), slicer: body.slicer });
      emit({ type: 'slicer' });
      return { slicer: name };
    },
    'POST /api/designs': async (body) => {
      const example = body.example && slug(body.example);
      const from = example ? path.join(EXAMPLES, example, 'design.py') : path.join(ROOT, 'engine', 'starter.py');
      if (!fs.existsSync(from)) throw fail(404, `There's no example called "${body.example}"`);
      const id = await freeName(body.name || example || 'new-design');
      await fsp.mkdir(path.join(designs, id));
      await fsp.copyFile(from, path.join(designs, id, 'design.py'));
      emit({ type: 'list', id });
      return { id, file: path.join(designs, id, 'design.py') };
    },
    'GET /api/designs/:id': (id) => state(id),
    'GET /api/designs/:id/model': async (id, _, query) => cad.call('build', await source(id, query.get('v'))),
    'PUT /api/designs/:id/values': (id, body) => locked(id, async () => {
      const dir = designDir(id);
      const values = Object.fromEntries(Object.entries(body.values || {}).filter(([k, v]) => /^\w{1,40}$/.test(k) && Number.isFinite(v)));
      // Build first so a size that breaks the model never becomes the saved state.
      const model = await cad.call('build', { ...(await source(id)), values });
      await writeJson(path.join(dir, 'params.json'), values);
      return { model, dirty: await isDirty(dir, (await versionsOf(dir))[0]) };
    }),
    'PUT /api/designs/:id/edits': (id, body) => locked(id, async () => {
      const edits = (Array.isArray(body.edits) ? body.edits : []).slice(0, 200).map((e) => {
        if (!Object.hasOwn(EDITS, e.op)) throw fail(400, 'Unknown edit');
        const clean = { op: e.op, part: String(e.part), point: e.point.map(Number), ...(e.normal && { normal: e.normal.map(Number) }) };
        for (const key of EDITS[e.op]) {
          if (key === 'bevel') { if (e.bevel) clean.bevel = true; continue; }
          if (e[key] === undefined || e[key] === null) continue;
          if (!Number.isFinite(e[key]) || (e[key] <= 0 && key !== 'distance') || Math.abs(e[key]) > 2000) throw fail(400, `The ${key} isn't usable`);
          clean[key] = e[key];
        }
        return clean;
      });
      const model = await cad.call('build', { ...(await source(id)), edits });
      await writeJson(path.join(designDir(id), 'edits.json'), edits);
      return { model, state: await state(id) };
    }),
    'POST /api/designs/:id/check': async (id, body) => {
      const { bed, avoid = [] } = await printerFor(id);
      return checker.call('check', { ...(await source(id, body.v)), bed, avoid });
    },
    'POST /api/designs/:id/stress': async (id, body) => solver.call('stress', {
      ...(await source(id, body.v)), part: body.part, held: body.held, pushed: body.pushed, kg: Number(body.kg), direction: body.direction || [0, 0, -1] }, 900_000),
    'POST /api/designs/:id/versions': (id, body) => locked(id, async () => {
      const meta = await saveVersion(designDir(id), body.note);
      emit({ type: 'versions', id });
      return meta;
    }),
    'POST /api/designs/:id/restore': (id, body) => locked(id, async () => {
      const dir = designDir(id), from = versionDir(dir, body.v);
      if (await isDirty(dir, (await versionsOf(dir))[0])) await saveVersion(dir, 'Unsaved changes before restore');
      await fsp.copyFile(path.join(from, 'design.py'), path.join(dir, 'design.py'));
      await writeJson(path.join(dir, 'params.json'), await valuesOf(from));
      await writeJson(path.join(dir, 'edits.json'), await editsOf(from));
      const meta = await saveVersion(dir, `Restored from v${body.v}`);
      emit({ type: 'versions', id });
      return meta;
    }),
    'POST /api/designs/:id/comments': (id, body) => locked(id, async () => {
      const dir = designDir(id), text = String(body.text || '').trim().slice(0, 2000);
      if (!text) throw fail(400, 'Write what should change');
      const notes = await notesOf(dir);
      const cid = Math.max(0, ...notes.map((c) => c.id)) + 1;
      const comment = { id: cid, text, status: 'open', at: new Date().toISOString(), version: body.version ?? null,
        kind: body.kind === 'circle' ? 'circle' : 'point', targets: (body.targets || []).slice(0, 12) };
      const image = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(body.image || '');
      if (image) {
        await fsp.mkdir(path.join(dir, 'comments'), { recursive: true });
        comment.image = `comments/${cid}.png`;
        await fsp.writeFile(path.join(dir, comment.image), Buffer.from(image[1], 'base64'));
      }
      await writeJson(path.join(dir, 'comments.json'), [...notes, comment]);
      return comment;
    }),
    'PATCH /api/designs/:id/comments/:cid': (id, body, _, cid) => locked(id, async () => {
      const file = path.join(designDir(id), 'comments.json'), notes = await readJson(file, []);
      const c = notes.find((x) => x.id === Number(cid));
      if (!c) throw fail(404, 'That note is gone');
      if (['open', 'done'].includes(body.status)) c.status = body.status;
      if (typeof body.reply === 'string') c.reply = body.reply.slice(0, 2000);
      await writeJson(file, notes);
      return c;
    }),
    'DELETE /api/designs/:id/comments/:cid': (id, _, __, cid) => locked(id, async () => {
      const dir = designDir(id), file = path.join(dir, 'comments.json');
      await writeJson(file, (await readJson(file, [])).filter((x) => x.id !== Number(cid)));
      await fsp.rm(path.join(dir, 'comments', `${Number(cid)}.png`), { force: true });
      return {};
    }),
    'GET /api/designs/:id/filaments': async (id) => {
      const using = await slicer(), printer = await printerFor(id, using);
      return { printer: printer.id, standard: printer.filament || null, filaments: using ? await using.filaments(printer) : [] };
    },
    'PUT /api/designs/:id/print': (id, body) => locked(id, async () => {
      const file = path.join(designDir(id), 'print.json'), now = await readJson(file, {});
      const using = await slicer();
      if (body.printer && (await printerFor(id, using, body.printer)).id === body.printer) now.printer = body.printer;
      if (['one', 'color'].includes(body.plates)) now.plates = body.plates;
      if (body.filaments) {
        const printer = await printerFor(id, using, now.printer);
        const clean = Object.entries(body.filaments).filter(([k, v]) => /^(\*|[\w-]{1,60})$/.test(k) && typeof v === 'string' && v);
        now.filaments = { ...now.filaments, [printer.key]: Object.fromEntries(clean) };
      }
      await writeJson(file, now);
      return now;
    }),
    'POST /api/designs/:id/layout': async (id, body) => {
      const { out, split, printer, using } = await plan(id, body);
      return { layout: out.layout, split, printer: printer.id, slicer: using?.id ?? null };
    },
    'POST /api/designs/:id/export': async (id, body) => {
      const formats = (body.formats || []).filter((f) => ['3mf', 'stl', 'step', 'pdf'].includes(f));
      const { out } = await plan(id, { ...body, formats });
      const files = formats.flatMap((f) => out[f] || []);
      return { pages: out.pages, files: files.map((f) => ({ name: path.basename(f), path: f, url: `/files/${id}/${encodeURIComponent(path.basename(f))}` })) };
    },
    'POST /api/designs/:id/slice': (id, body) => estimate(id, body),
    'POST /api/designs/:id/open': async (id, body) => {
      const using = await slicer();
      if (!using) throw fail(422, 'Install Bambu Studio or OrcaSlicer to open prints in it.');
      const settings = await readJson(path.join(designDir(id), 'print.json'), {});
      // Without a printer set up in the slicer there are no settings to include, so send just the parts.
      const files = await using.problem() ? [(await plan(id, { ...body, formats: ['3mf'] })).out['3mf']].flat()
        : [(await toProject(id, body, { slice: false, byColor: splits(settings), save: true })).saveTo];
      if (!body.dryRun) using.open(files);
      return { opened: using.name, file: files[0] };
    },
  };

  // ---------- files dropped onto the view ----------

  async function importFile(req, name) {
    const ext = path.extname(name).toLowerCase(), kind = IMPORTS[ext];
    if (!kind) throw fail(415, 'That file type isn\'t supported. Use STEP, STL, 3MF, OBJ, SVG or DXF.');
    const data = await readRaw(req, 200e6);
    const id = await freeName(path.basename(name, path.extname(name)));
    const dir = path.join(designs, id), file = `source/${slug(path.basename(name, path.extname(name))) || 'model'}${ext}`;
    await fsp.mkdir(path.join(dir, 'source'), { recursive: true });
    await fsp.writeFile(path.join(dir, file), data);
    const text = (await fsp.readFile(path.join(ROOT, 'engine', `import_${kind}.py`), 'utf8'))
      .replaceAll('__FILE__', file).replaceAll('__TITLE__', titleOf(id));
    await fsp.writeFile(path.join(dir, 'design.py'), text);
    try {
      await cad.call('build', { source: path.join(dir, 'design.py'), values: {} }, 300_000);
    } catch (e) {
      await fsp.rm(dir, { recursive: true, force: true });   // created moments ago, by this request
      throw fail(422, `That file couldn't be opened. ${e.message}`);
    }
    emit({ type: 'list', id });
    return { id };
  }

  // ---------- pictures for Copilot ----------

  const shots = new Map();
  /** Ask an open viewer for a picture, so Copilot can look at its own work. */
  function picture(id, options) {
    if (!listeners.size) throw fail(409, 'Open the 3D Builder canvas first');
    const shot = `${Date.now()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { shots.delete(shot); reject(fail(504, "The viewer didn't answer. Is this design open?")); }, 20_000);
      shots.set(shot, async (image) => {
        clearTimeout(timer);
        shots.delete(shot);
        const dir = path.join(designDir(id), 'pictures');
        await fsp.mkdir(dir, { recursive: true });
        const file = path.join(dir, `${slug(options.view || 'iso')}.png`);
        await fsp.writeFile(file, Buffer.from(image.replace(/^data:image\/png;base64,/, ''), 'base64'));
        resolve({ file });
      });
      emit({ type: 'picture', id, shot, options });
    });
  }

  // ---------- http ----------

  const table = Object.entries(routes).map(([key, handler]) => {
    const [method, pattern] = key.split(' ');
    return { method, handler, re: new RegExp(`^${pattern.replace(/:\w+/g, '([^/]+)')}$`) };
  });
  const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.pdf': 'application/pdf', '.stl': 'model/stl', '.3mf': 'model/3mf', '.step': 'model/step',
  };

  async function sendFile(res, base, rel, headers = {}) {
    const file = path.resolve(base, rel);
    if (!file.startsWith(base + path.sep)) throw fail(403, 'Not allowed');
    const data = await fsp.readFile(file).catch(() => { throw fail(404, 'Not found'); });
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', ...headers });
    res.end(data);
  }
  async function readRaw(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      if ((size += c.length) > limit) throw fail(413, 'That file is too large');
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }
  async function readBody(req) {
    const data = await readRaw(req, 30e6);
    if (!data.length) return {};
    try { return JSON.parse(data); } catch { throw fail(400, 'Bad JSON'); }
  }

  async function handle(req, res) {
    // Designs are code, so only pages served from here may talk to this server.
    if (!origins.includes(`http://${req.headers.host}`)) throw fail(403, 'Not allowed');
    if (req.headers.origin && !origins.includes(req.headers.origin)) throw fail(403, 'Not allowed');
    const url = new URL(req.url, origins[0]);
    const where = decodeURIComponent(url.pathname);
    const json = (data) => { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(data)); };

    if (where === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(': hello\n\n');
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
      return;
    }
    if (where === '/api/import' && req.method === 'POST') return json(await importFile(req, url.searchParams.get('name') || ''));
    if (where.startsWith('/api/pictures/') && req.method === 'POST') {
      await shots.get(where.slice(14))?.((await readBody(req)).image || '');
      return json({});
    }
    if (where.startsWith('/api/')) {
      for (const r of table) {
        const m = r.method === req.method && r.re.exec(where);
        if (!m) continue;
        const body = req.method === 'GET' ? {} : await readBody(req);
        const [id, extra] = m.slice(1);
        return json(await r.handler(...(id === undefined ? [body] : [id, body, url.searchParams, extra])));
      }
      throw fail(404, 'Not found');
    }
    if (req.method !== 'GET') throw fail(405, 'Not allowed');
    const file = /^\/files\/([^/]+)\/([^/\\]+)$/.exec(where);
    if (file) return sendFile(res, path.join(designDir(file[1]), 'exports'), file[2], { 'content-disposition': `attachment; filename="${file[2].replace(/["\r\n]/g, '')}"` });
    return sendFile(res, path.join(ROOT, 'viewer'), where === '/' ? 'index.html' : where.slice(1));
  }

  const debounce = new Map();
  const watcher = fs.watch(designs, { recursive: true }, (_, file) => {
    const [id, name] = (file || '').split(path.sep);
    const type = { 'design.py': 'design', 'comments.json': 'comments' }[name];
    if (!type) return;
    clearTimeout(debounce.get(`${id}/${type}`));
    debounce.set(`${id}/${type}`, setTimeout(() => emit({ type, id }), 150));
  });
  watcher.on('error', () => {});
  let told = null;
  const updates = setInterval(async () => {
    const version = await newerVersion();
    if (version !== told) emit({ type: 'updated', version: told = version });
  }, 15_000);
  updates.unref();

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!e.status) process.stderr.write(`${e.stack}\n`);
      if (res.headersSent) return res.end();
      res.writeHead(e.status || 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: e.message, trace: e.trace }));
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const at = server.address().port;
  origins = [`http://127.0.0.1:${at}`, `http://localhost:${at}`];
  if (findTools().freecad) cad.start();

  return {
    url: origins[0], designs, picture, emit,
    /** Run a route directly, as the canvas actions do. */
    call: (key, ...args) => routes[key](...args),
    close: () => { clearInterval(updates); watcher.close(); cad.stop(); checker.stop(); solver.stop(); server.closeAllConnections(); server.close(); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = process.argv.indexOf('--designs');
  const designs = path.resolve(flag > 0 ? process.argv[flag + 1] : 'designs');
  const app = await startServer({ designs, port: Number(process.env.PORT || 8791) });
  console.log(`3D Builder: ${app.url}\nDesigns: ${designs}`);
  const stop = () => { app.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

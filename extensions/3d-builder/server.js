// The 3D Builder server. Runs inside the canvas extension, or by itself with "npm start".
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { findTools, settingsFile } from './tools.js';
import { asChecks } from './viewer/checks.js';
import { PLAIN, Slicer } from './slicers.js';
import { HiddenPage } from './hidden.js';
import { startMovie } from './movie.js';
import { AI_NOTES, SITES, added, checklist, cleanWords, listing, summaryOf, supportsLine, todo } from './publish.js';
import { needs } from './viewer/needs.js';
import { GET_BLENDER, makeBlend } from './blend.js';
import { makeVariables } from './variables.js';
import { filesIn, hasFiles, keepFiles, lastChange, putBack, readsFiles, sameFiles } from './versions.js';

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

// ---------- the programs that build designs ----------

const IDLE = 10 * 60_000;
/** A design is built by one program, and says which in its design.py: MADE_IN = "blender". Without that it's FreeCAD. */
const MAKERS = { freecad: 'FreeCAD', blender: 'Blender' };
const madeIn = (text) => text.match(/^MADE_IN\s*=\s*(["'])(freecad|blender)\1/m)?.[2] ?? 'freecad';

export class Worker {
  pending = new Map();
  nextId = 1;
  tail = Promise.resolve();

  /** It's closed after this many ms with nothing to do, as a detailed design can fill gigabytes. The next job starts it again. */
  constructor(idle = IDLE, maker = 'freecad') { Object.assign(this, { idle, maker }); }

  start() {
    const program = findTools()[this.maker], name = MAKERS[this.maker];
    if (!program) throw fail(424, this.maker === 'blender' ? `This design is made in Blender. ${GET_BLENDER}` : "FreeCAD isn't installed. 3D Builder needs it to make shapes.");
    const proc = this.proc = spawn(program, this.maker === 'blender' ? ['-b', '--factory-startup', '--python-exit-code', '1', '-P', path.join(ROOT, 'blender', 'run.py')] : [path.join(ROOT, 'engine', 'run.py')], {
      stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONUTF8: '1' }, windowsHide: true });
    let log = '';
    proc.stderr.on('data', (d) => { log = (log + d).slice(-4000); });
    proc.stdin.on('error', () => {});
    this.ready = new Promise((resolve, reject) => {
      createInterface({ input: proc.stdout }).on('line', (line) => {
        if (!line.startsWith('{"')) return;         // Blender says hello first
        const msg = JSON.parse(line);
        if (msg.ready) return resolve();
        if (msg.tooOld) { reject(fail(424, `${GET_BLENDER} You have ${msg.tooOld}.`)); return; }
        this.pending.get(msg.id)?.(msg);
        this.pending.delete(msg.id);
      });
      const down = (why) => {
        reject(fail(500, `${why}. ${log.trim().split('\n').pop()}`));
        if (this.proc !== proc) return;
        this.proc = null;
        for (const done of this.pending.values()) done({ error: why, trace: log });
        this.pending.clear();
      };
      proc.on('error', (e) => down(`${name} couldn't start: ${e.message}`));
      proc.on('exit', (code) => down(this.timedOut ? 'That took too long, so it was stopped' : `${name} stopped (code ${code})`));
    });
    this.ready.catch(() => {});
  }

  call(op, args, timeout = 120_000) {
    clearTimeout(this.resting);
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
          if (msg.memory) return reject(Object.assign(fail(507, 'This PC ran out of memory. Close what you don\'t need, then try again.'), { trace: msg.trace, detail: `That's most likely about the PC and not the design, so try again before changing anything.\n${msg.trace.slice(-800)}` }));
          reject(Object.assign(fail(422, msg.error.replace(/^ValueError: /, '')), { trace: msg.trace }));
        });
        this.proc.stdin.write(`${JSON.stringify({ id, op, args })}\n`);
      });
    };
    const result = this.tail.then(run, run);
    const tail = this.tail = result.catch(() => {}).then(() => {
      if (this.tail === tail) this.resting = setTimeout(() => { const { proc } = this; this.proc = null; proc?.kill(); }, this.idle).unref();
    });
    return result;
  }

  stop() { clearTimeout(this.resting); this.proc?.kill(); }
}

// ---------- server ----------

/** patience is how long to wait for something that can draw, in ms. */
export async function startServer({ designs, port = 0, patience = 25_000 }) {
  await fsp.mkdir(designs, { recursive: true });
  // Slow jobs get their own, so the view and the print plates never queue behind them. None starts until it's needed.
  const crew = (maker) => ({ cad: new Worker(IDLE, maker), checker: new Worker(IDLE, maker) });
  const crews = { freecad: { ...crew('freecad'), solver: new Worker() }, blender: crew('blender') };
  /** Have a design's own program do something with it. Sculpting can take a while. */
  const work = (who, op, { maker, ...src }, more = {}, timeout = 120_000) => crews[maker][who].call(op, { ...src, ...more }, maker === 'blender' ? Math.max(timeout, 15 * 60_000) : timeout);
  const listeners = new Map();   // open viewer -> the name it gave itself
  const tell = (res, event) => res.write(`data: ${JSON.stringify(event)}\n\n`);
  const emit = (event) => { for (const res of listeners.keys()) tell(res, event); };
  let origins = [];
  const hidden = new HiddenPage();
  /**
   * Something that can draw: the viewer with this name, or else the newest. Opening the canvas returns before its page has
   * connected, and the app can unload that page while the user looks at something else. So wait a little, then use a hidden page.
   */
  async function viewerFor(name) {
    const pick = () => { const open = [...listeners]; return open.findLast(([, n]) => n === name) || open.findLast(([, n]) => n !== 'hidden') || open.at(-1); };
    let tried = false;
    for (const asked = Date.now(); ; await new Promise((resolve) => { setTimeout(resolve, 100); })) {
      const [found, who] = pick() || [];
      if (who === 'hidden') hidden.keep();
      if (found) return found;
      if (Date.now() - asked > patience) throw fail(409, `The 3D Builder canvas isn't connected, so there's nothing to draw with. Open it, or open ${origins[0]} in the browser canvas, then try again.`);
      if (tried || Date.now() - asked < 3000) continue;
      tried = true;
      const { browser } = findTools();
      if (browser) hidden.open(browser, `${origins[0]}/draw.html`).catch(() => {});
    }
  }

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

  const makerOf = async (dir) => madeIn(await fsp.readFile(path.join(dir, 'design.py'), 'utf8'));

  /** What builds a design, or one of its saved versions, and what that needs. */
  async function source(id, v) {
    const dir = designDir(id);
    if (!v) return { maker: await makerOf(dir), source: path.join(dir, 'design.py'), values: await valuesOf(dir), edits: await editsOf(dir) };
    const from = versionDir(dir, v), { files, filesNotSaved } = await versionOf(dir, v), rest = { maker: await makerOf(from), values: await valuesOf(from), edits: await editsOf(from) };
    if (files && !filesNotSaved && Object.keys(files).length) return { source: path.join(from, 'design.py'), ...rest };
    const temp = path.join(dir, `.v${v}.py`);      // beside the design's own files, which are the best there is
    await fsp.copyFile(path.join(from, 'design.py'), temp);
    return { source: temp, ...rest };
  }

  /** Newest first. filesNotSaved marks those that need imported files they don't have, as they were saved before versions kept any. */
  async function versionsOf(dir) {
    const names = await fsp.readdir(path.join(dir, 'versions')).catch(() => []);
    const metas = await Promise.all(names.filter((n) => /^v\d+$/.test(n)).map(async (n) => {
      const vdir = path.join(dir, 'versions', n), meta = await readJson(path.join(vdir, 'meta.json'), null);
      const whole = !meta || (meta.files ? await hasFiles(vdir, meta.files) : !readsFiles(await fsp.readFile(path.join(vdir, 'design.py'), 'utf8')));
      return meta && { ...meta, dir: vdir, ...(!whole && { filesNotSaved: true }) };
    }));
    return metas.filter(Boolean).sort((a, b) => b.v - a.v);
  }
  const versionOf = async (dir, v) => (await versionsOf(dir)).find((m) => m.v === Number(v)) ?? {};
  const listed = ({ files, dir, ...meta }) => meta;

  /** Older versions didn't keep imported files. Where the files haven't changed since, they're still the right ones, so keep them now. */
  async function completeVersions(dir) {
    const versions = await versionsOf(dir), missing = versions.filter((m) => m.filesNotSaved && !m.files).reverse();
    if (!missing.length) return;
    const changed = await lastChange(dir), whole = versions.filter((m) => m.files && !m.filesNotSaved);
    for (const meta of missing) {
      if (changed > Date.parse(meta.at)) continue;
      const { dir: vdir, filesNotSaved, ...rest } = meta, files = await keepFiles(dir, vdir, whole);
      await writeJson(path.join(vdir, 'meta.json'), { ...rest, files });
      whole.push({ dir: vdir, files });
    }
  }

  /** Everything that shapes a design besides its imported files, to tell whether two states of it are the same. */
  const fingerprint = async (d) => JSON.stringify([(await fsp.readFile(path.join(d, 'design.py'), 'utf8')).replaceAll('\r\n', '\n'),
    Object.entries(await valuesOf(d)).sort(), await editsOf(d)]);

  async function isDirty(dir, latest) {
    if (!latest || latest.filesNotSaved || (await fingerprint(dir)) !== (await fingerprint(latest.dir))) return true;
    return !!latest.files && !sameFiles(await filesIn(dir), latest.files);
  }

  async function saveVersion(dir, note) {
    await completeVersions(dir);
    const earlier = await versionsOf(dir), v = (earlier[0]?.v || 0) + 1;
    const vdir = path.join(dir, 'versions', `v${v}`);
    await fsp.mkdir(vdir, { recursive: true });
    await fsp.copyFile(path.join(dir, 'design.py'), path.join(vdir, 'design.py'));
    await writeJson(path.join(vdir, 'params.json'), await valuesOf(dir));
    await writeJson(path.join(vdir, 'edits.json'), await editsOf(dir));
    const files = await keepFiles(dir, vdir, earlier.filter((m) => m.files && !m.filesNotSaved));
    const meta = { v, note: String(note || '').slice(0, 300), at: new Date().toISOString(), files };
    await writeJson(path.join(vdir, 'meta.json'), meta);
    return listed(meta);
  }

  async function state(id) {
    const dir = designDir(id);
    const versions = await versionsOf(dir);
    return { id, folder: dir, versions: versions.map(listed), dirty: await isDirty(dir, versions[0]), comments: await notesOf(dir), edits: await editsOf(dir), print: await readJson(path.join(dir, 'print.json'), {}) };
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
    const { bambu, orca } = findTools(), { slicer: wanted } = await settings();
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
  async function plan(id, { v, byColor, formats = [] }, folder = path.join(designDir(id), 'exports')) {
    const settings = await readJson(path.join(designDir(id), 'print.json'), {});
    const using = await slicer(), printer = await printerFor(id, using);
    const src = await source(id, v);
    const design = await work('cad', 'parts', src);
    const chosen = { ...settings.filaments?.[printer.key] };
    for (const [key, name] of Object.entries(chosen)) if (!await using?.has(name)) delete chosen[key];   // deleted or renamed since
    const parts = new Map(design.parts.filter((p) => p.make === 'print')
      .map((p) => [p.id, { id: p.id, name: p.name, color: p.color, filament: chosen[p.id] || chosen['*'] || printer.filament }]));
    const split = byColor ?? splits(settings);
    const spools = Object.fromEntries([...parts.values()].map((p) => [p.id, `${p.color}|${p.filament}`]));
    const out = await work('cad', 'export', src, { out_dir: folder, name: v ? `${id}-v${v}` : id,
      bed: printer.bed, avoid: printer.avoid || [], reach: printer.reach, tower: printer.tower, formats, spools, split });
    return { using, printer, design, parts, split, out };
  }

  const stem = (id, v) => (v ? `${id}-v${v}` : id);

  /** A FreeCAD file that keeps working when its sizes are changed there. */
  async function withVariables(id, v) {
    const src = await source(id, v), file = path.join(designDir(id), 'exports', `${stem(id, v)}.FCStd`);
    const { maker, ...rest } = src;
    if (maker !== 'freecad') throw fail(422, 'This design is made in Blender, so there\'s no FreeCAD file of it. Its Blender file is the one to carry on with.');
    const { fixed, tried, skipped } = await makeVariables({ worker: () => new Worker(), src: rest, out: file, said: (done, of) => emit({ type: 'trying', id, done, of }) });
    return { file, tried, skipped, fixed: fixed.map(({ label, why }) => ({ label, why })) };
  }

  /** A Blender file with every part set up to carry on with. */
  async function withBlender(id, v) {
    const src = await source(id, v), file = path.join(designDir(id), 'exports', `${stem(id, v)}.blend`);
    const { maker, ...rest } = src;
    return { file, ...(await makeBlend({ cad: crews[maker].checker, blender: findTools().blender, src: rest, out: file })) };
  }

  /** Have the slicer prepare the plates. saveIn is the folder to keep the project in, if any. */
  async function toProject(id, body, { slice, byColor, saveIn }) {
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
      const saveTo = saveIn ? path.join(saveIn, `${stem(id, body.v)}-${using.id}.3mf`) : null;
      if (saveTo) await fsp.mkdir(saveIn, { recursive: true });
      return { using, printer, saveTo, ...(await using.project({ printer, plates, slice, saveTo })) };
    } catch (e) {
      const { tower } = await printerFor(id, await slicer());
      if (!tower || (tower.grow ?? 1) > 2 || !/(prime|wipe) tower is .*(outside|too close)/i.test(e.message)) throw e;
      tower.grow = (tower.grow ?? 1) * 1.4;   // it needed more room than expected; remembered for later layouts too
      return toProject(id, body, { slice, byColor, saveIn });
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

  // ---------- publishing ----------

  const kitDir = (id) => path.join(designDir(id), 'publish');
  const recordOf = (id) => readJson(path.join(designDir(id), 'publish.json'), {});

  /** Words for the listing: what was written for it, or else what the design says about itself. */
  async function wordsOf(id, design, imported) {
    const about = design.description || '';
    const { words: saved } = await recordOf(id), note = AI_NOTES[design.madeIn];
    return { title: design.title || titleOf(id), summary: summaryOf(about), description: about, tips: '', tags: [], ai: imported ? '' : note, printed: false, movie: true, ...saved, ...(Object.values(AI_NOTES).includes(saved?.ai) && { ai: note }) };
  }

  const saveWords = async (id, words) => {
    const now = await recordOf(id);
    await writeJson(path.join(designDir(id), 'publish.json'), { ...now, words: { ...now.words, ...cleanWords(words) } });
  };

  async function kitFacts(id, design) {
    const imported = fs.existsSync(path.join(designDir(id), 'source'));
    const photos = (await fsp.readdir(path.join(kitDir(id), 'photos')).catch(() => [])).filter((f) => /\.(jpe?g|png|webp|heic|gif)$/i.test(f)).length;
    return { words: await wordsOf(id, design, imported), parts: design.parts, steps: design.steps, supplies: design.supplies, imported, photos };
  }

  async function kitState(id) {
    const { made } = await recordOf(id), facts = await kitFacts(id, await work('cad', 'parts', await source(id)));
    const there = made && fs.existsSync(kitDir(id));
    const stale = !!there && !(await marksOf(id)).includes(made.from);
    return { words: facts.words, folder: kitDir(id), made: there ? { at: made.at, files: Object.keys(made.files), kept: made.kept } : null,
      todo: todo({ ...facts, ...made, made: there, stale }), added: added({ ...facts, ...(there && made) }), sites: SITES,
      movie: !facts.steps.length ? 'no-steps' : findTools().ffmpeg ? 'yes' : 'no-ffmpeg' };
  }

  const hash = (data) => createHash('sha256').update(data).digest('hex');

  /** What a kit remembers about the state it was made from. Older kits have the second one, from before imported files counted. */
  async function marksOf(id, v) {
    const dir = designDir(id), rest = await fingerprint(v ? versionDir(dir, v) : dir), files = Object.entries((v && (await versionOf(dir, v)).files) || await filesIn(dir));
    return [hash(files.length ? rest + JSON.stringify(files.sort()) : rest), hash(rest)];
  }

  /** Write one file of the kit. If the user has edited it, theirs stays, and the new one goes beside it. */
  async function fillIn(id, name, data, { before, files, kept }) {
    const beside = name.replace(/(\.\w+)$/, '-new$1');
    if (await isOurs(id, name, before)) {
      files[name] = await put(id, name, data);
      if (before[beside] && await isOurs(id, beside, before)) await fsp.rm(path.join(kitDir(id), beside), { force: true });
      delete files[beside];
      return;
    }
    kept.push(name);
    files[name] = before[name] || '';
    files[beside] = await put(id, beside, data);
  }
  async function writeTexts(id, facts, kit) {
    await fillIn(id, 'listing.txt', listing(facts), kit);
    await fillIn(id, 'checklist.txt', checklist(facts, Object.keys(kit.files)), kit);
  }
  async function put(id, name, data) {
    const file = path.join(kitDir(id), name);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, data);
    return hash(data);
  }
  /** Is this file missing, or still exactly as it was written? */
  async function isOurs(id, name, before) {
    const data = await fsp.readFile(path.join(kitDir(id), name)).catch(() => null);
    return !data || hash(data) === before[name];
  }

  /** Save edited words, and put them in the listing if there is one for this state of the design. */
  async function editWords(id, words) {
    await saveWords(id, words);
    const { made } = await recordOf(id), design = await work('cad', 'parts', await source(id));
    if (made && fs.existsSync(kitDir(id)) && (await marksOf(id)).includes(made.from)) {
      const files = { ...made.files }, kept = (made.kept || []).filter((f) => !f.endsWith('.txt'));
      await writeTexts(id, { ...await kitFacts(id, design), ...made, made: true }, { before: made.files, files, kept });
      await writeJson(path.join(designDir(id), 'publish.json'), { ...await recordOf(id), made: { ...made, kept, files } });
    }
    return kitState(id);
  }

  /** Fill the publish folder. Nothing in it changes until every piece is ready. */
  async function makeKit(id, { v, words, viewer, cover } = {}) {
    if (words) await saveWords(id, words);
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), '3db-kit-'));
    try {
      const [from] = await marksOf(id, v);
      const files = path.join(tmp, 'files'), images = path.join(tmp, 'images'), extras = path.join(tmp, 'extras');
      for (const dir of [images, extras]) await fsp.mkdir(dir);
      const src = await source(id, v);
      const { design, printer, split, out } = await plan(id, { v, formats: src.maker === 'freecad' ? ['stl', 'step'] : ['stl'] }, files);
      const { title, summary, movie } = (await kitFacts(id, design)).words, notes = [], { ffmpeg } = findTools();
      const drawKit = (to) => render({ id, v, cover, layout: out.layout, bed: printer.bed.slice(0, 2), words: { title, summary }, film: movie && !!ffmpeg && design.steps.length > 0 }, { images, extras, ffmpeg, notes }, to);
      const to = await viewerFor(viewer);
      const jobs = await Promise.allSettled([   // let them all finish, so none is still writing when the folder is cleared away
        drawKit(to).catch(async (e) => { if (!e.left) throw e; return drawKit(await viewerFor()); }),   // the canvas went away, so start over with another
        toProject(id, { v }, { slice: true, byColor: split, saveIn: files }).catch((e) => { if (!e.status) throw e; notes.push(e.message); return null; }),
        work('checker', 'check', src, { bed: printer.bed, avoid: printer.avoid || [] }, 300_000),
      ]);
      const failed = jobs.find((j) => j.status === 'rejected');
      if (failed) throw failed.reason;
      const [pictures, project, checks] = jobs.map((j) => j.value);
      if (!project && out.layout.length) await plan(id, { v, formats: ['3mf'] }, files);
      if (design.steps.length) await makeGuide(design, { title, summary }, extras).catch((e) => notes.push(`The assembly PDF couldn't be made: ${e.message}`));
      const hang = checks.find((c) => c.title === 'Prints without supports');
      const print = project && { slicer: project.using.name, printer: project.printer.name, nozzle: project.printer.nozzle, process: project.printer.process.split(' @')[0], plates: project.plates };
      const supports = supportsLine(hang, project?.plates, design.parts);
      for (const p of project?.plates || []) if (p.warning) notes.push(`${project.using.name} has a warning about ${p.name}: ${p.warning}`);

      const before = (await recordOf(id)).made?.files || {}, now = {}, kept = [], kit = { before, files: now, kept };
      for (const name of Object.keys(before)) if (await isOurs(id, name, before)) await fsp.rm(path.join(kitDir(id), name), { force: true });
      for (const name of await fsp.readdir(files)) await fillIn(id, `files/${name}`, await fsp.readFile(path.join(files, name)), kit);
      for (const name of pictures) await fillIn(id, name.endsWith('.gif') ? name : `images/${name}`, await fsp.readFile(path.join(images, name)), kit);
      for (const name of ['assembly.mp4', 'assembly-short.mp4', 'assembly.pdf']) { const data = await fsp.readFile(path.join(extras, name)).catch(() => null); if (data?.length) await fillIn(id, name, data, kit); }
      const about = { print, notes, supports, title, summary };
      await writeTexts(id, { ...await kitFacts(id, design), ...about, made: true }, kit);
      await fsp.mkdir(path.join(kitDir(id), 'photos'), { recursive: true });
      await writeJson(path.join(designDir(id), 'publish.json'), { ...await recordOf(id), made: { at: new Date().toISOString(), from, ...about, kept, files: now } });
      emit({ type: 'published', id });
      return kitState(id);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }

  /** The step-by-step PDF, from the pictures the viewer drew for it. Letter in North America, A4 elsewhere. */
  function makeGuide(design, { title, summary }, dir) {
    const picture = (name) => path.join(dir, `page-${name}.jpg`), { locale } = Intl.DateTimeFormat().resolvedOptions();
    return crews.freecad.checker.call('guide', { out: path.join(dir, 'assembly.pdf'), paper: /-(US|CA|MX)\b/.test(locale) ? 'letter' : 'a4', title, summary, needs: needs(design),
      steps: design.steps.map((s, i) => ({ title: s.title, text: s.text, picture: picture(`step-${i + 1}`) })), finished: picture('finished'), parts: picture('parts'), done: picture('done') });
  }

  const renders = new Map();   // job -> what to do with the pictures it sends
  /**
   * Ask a viewer for a set of pictures. Resolves to their names once they're all in the images folder.
   * Pictures for the PDF, and the movies as they're drawn, go in the extras folder.
   */
  function render(job, { images, extras, ffmpeg, notes }, to) {
    const key = randomUUID(), names = [], movies = new Map((job.film ? [['film', 'assembly.mp4'], ['film-short', 'assembly-short.mp4']] : [])
      .map(([name, file]) => [name, { file: path.join(extras, file), movie: startMovie(ffmpeg, path.join(extras, file)) }]));
    const drop = async ({ movie, file }) => { await movie.stop(); await fsp.rm(file, { force: true }).catch(() => {}); };
    return new Promise((resolve, reject) => {
      let timer;
      const end = async (finish, value) => {
        clearTimeout(timer);
        renders.delete(key);
        to.off('close', gone);
        if (finish === reject) for (const m of movies.values()) await drop(m);
        finish(value);
      };
      const wait = () => { hidden.keep(); clearTimeout(timer); timer = setTimeout(() => end(reject, fail(504, "The viewer didn't send the pictures. Keep 3D Builder open while they're made.")), 60_000); };
      const gone = () => end(reject, Object.assign(fail(409, 'The viewer was closed before the pictures were ready'), { left: true }));
      to.on('close', gone);
      renders.set(key, {
        save: async (name, data) => {
          if (!/^(film(-short)?|[a-z0-9-]{1,60}\.(png|gif)|page-[a-z0-9-]{1,20}\.jpg)$/.test(name)) throw fail(400, 'Bad picture name');
          wait();
          if (name.startsWith('film')) return movies.get(name)?.movie.write(data);
          const page = name.endsWith('.jpg');
          await fsp.writeFile(path.join(page ? extras : images, name), data);
          if (!page) names.push(name);
        },
        done: async ({ error, filmErrors = {} }) => {
          if (error) return end(reject, fail(422, `The pictures couldn't be made. ${error}`));
          clearTimeout(timer);
          to.off('close', gone);   // everything has arrived, so the viewer can go
          for (const [name, m] of movies) {
            if (name === 'film-short' && !m.movie.started && !filmErrors[name]) continue;   // the full one is short enough
            const wrong = filmErrors[name] || await m.movie.finish();
            if (wrong) { await drop(m); notes.push(`The ${name === 'film' ? 'assembly' : 'short'} movie couldn't be made: ${wrong}`); }
          }
          return end(resolve, names);
        },
      });
      wait();
      tell(to, { type: 'render', job: key, ...job, id: undefined, design: job.id });
    });
  }

  let saving = Promise.resolve();
  /** Choices that apply to every design. */
  const settings = () => saving.then(() => readJson(settingsFile(), {})).catch(() => ({}));
  /** Keep one of those choices. One at a time, so quick changes don't trip over each other. */
  function remember(choice) {
    const file = settingsFile(), before = settings(), saved = before.then(async (all) => {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await writeJson(file, { ...all, ...choice });
    });
    saving = saved.catch(() => {});
    return saved;
  }

  // ---------- routes ----------

  const routes = {
    'GET /api/setup': async () => {
      const tools = findTools(), using = await slicer(), printers = using ? await using.printers() : PLAIN;
      const { hand = false, workbench = false, sound = true } = await settings();
      using?.filaments(printers.find((p) => p.current) || printers[0]).catch(() => {});   // have them ready for Build it
      return {
        version: VERSION, updated: await newerVersion(), hand, workbench, sound,
        folder: designs, designs: await listDesigns(), examples: await fsp.readdir(EXAMPLES).catch(() => []), printers,
        tools: { freecad: !!tools.freecad, bambu: !!tools.bambu, orca: !!tools.orca, blender: !!tools.blender },
        slicers: [tools.bambu, tools.orca].filter(Boolean).map((t) => ({ id: t.kind, name: t.name })),
        slicer: using && { id: using.id, name: using.name, problem: await using.problem() },
      };
    },
    'PUT /api/slicer': async (body) => {
      const name = { bambu: 'Bambu Studio', orca: 'OrcaSlicer' }[body.slicer];
      if (!name) throw fail(400, 'Choose "bambu" or "orca"');
      if (!findTools()[body.slicer]) throw fail(422, `${name} isn't installed on this PC`);
      await remember({ slicer: body.slicer });
      emit({ type: 'slicer' });
      return { slicer: name };
    },
    'PUT /api/preferences': async (body) => {
      await remember(Object.fromEntries(['hand', 'workbench', 'sound'].filter((k) => typeof body[k] === 'boolean').map((k) => [k, body[k]])));
      return {};
    },
    'POST /api/designs': async (body) => {
      const example = body.example && slug(body.example);
      if (body.tool && !Object.hasOwn(MAKERS, body.tool)) throw fail(400, 'A design is made in "freecad" or "blender"');
      if (!example && body.tool && !findTools()[body.tool]) throw fail(424, body.tool === 'blender' ? GET_BLENDER : 'FreeCAD isn\'t installed. 3D Builder needs it to make shapes.');
      const from = example ? path.join(EXAMPLES, example, 'design.py') : path.join(ROOT, body.tool === 'blender' ? 'blender' : 'engine', 'starter.py');
      if (!fs.existsSync(from)) throw fail(404, `There's no example called "${body.example}"`);
      const id = await freeName(body.name || example || 'new-design');
      await fsp.mkdir(path.join(designs, id));
      const text = await fsp.readFile(from, 'utf8');
      await fsp.writeFile(path.join(designs, id, 'design.py'), text.replace(/^BECAUSE = .*$/m, (was) => (body.why && !example ? `BECAUSE = ${JSON.stringify(String(body.why).trim().slice(0, 300))}` : was)));
      emit({ type: 'list', id });
      return { id, file: path.join(designs, id, 'design.py'), madeIn: MAKERS[madeIn(text)] };
    },
    'GET /api/designs/:id': async (id) => {
      const dir = designDir(id);
      if ((await versionsOf(dir)).some((m) => m.filesNotSaved)) await locked(id, () => completeVersions(dir));
      return state(id);
    },
    'GET /api/designs/:id/model': async (id, _, query) => work('cad', 'build', await source(id, query.get('v'))),
    'PUT /api/designs/:id/values': (id, body) => locked(id, async () => {
      const dir = designDir(id);
      const values = Object.fromEntries(Object.entries(body.values || {}).filter(([k, v]) => /^\w{1,40}$/.test(k) && Number.isFinite(v)));
      // Build first so a size that breaks the model never becomes the saved state.
      const model = await work('cad', 'build', await source(id), { values });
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
      const model = await work('cad', 'build', await source(id), { edits });
      await writeJson(path.join(designDir(id), 'edits.json'), edits);
      return { model, state: await state(id) };
    }),
    'POST /api/designs/:id/check': async (id, body) => {
      const { bed, avoid = [] } = await printerFor(id, await slicer()), src = await source(id, body.v);
      const checks = await work('checker', 'check', src, { bed, avoid }, 300_000), { grips } = await work('checker', 'parts', src);
      if (!grips.length) return checks;      // most things aren't made to be held
      const hands = await ask('hands', id, { v: body.v }, 120_000).then(({ tried }) => asChecks(tried), (e) => [{ level: 'warn', title: 'It wasn\'t tried in a hand', detail: e.message }]);
      return [...checks, ...hands];
    },
    'POST /api/designs/:id/stress': async (id, body) => {
      const src = await source(id, body.v);
      if (src.maker !== 'freecad') throw fail(422, 'Stress tests need a design made in FreeCAD, and this one is made in Blender.');
      return work('solver', 'stress', src, { part: body.part, held: body.held, pushed: body.pushed, kg: Number(body.kg), direction: body.direction || [0, 0, -1] }, 900_000);
    },
    /** Replace a design with one made in the other program. The new one has to build first, and the old one is always kept as a version. */
    'POST /api/designs/:id/switch': (id, body) => locked(id, async () => {
      const dir = designDir(id), file = path.resolve(dir, String(body.file || '')), rel = path.relative(dir, file);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel === 'design.py' || !file.endsWith('.py') || !fs.existsSync(file)) throw fail(400, 'Write the new version as a .py file in the design\'s own folder, next to design.py, and give its name');
      const from = await makerOf(dir), to = madeIn(await fsp.readFile(file, 'utf8'));
      if (to === from) throw fail(422, `That file is made in ${MAKERS[to]} too. Start it with MADE_IN = "${from === 'freecad' ? 'blender' : 'freecad'}".`);
      const old = await valuesOf(dir), model = await work('cad', 'build', { maker: to, source: file, values: old, edits: [] });
      const [last] = await versionsOf(dir);
      const kept = !last || await isDirty(dir, last) ? await saveVersion(dir, `Before moving to ${MAKERS[to]}`) : last;
      const edits = await editsOf(dir);
      await fsp.copyFile(file, path.join(dir, 'design.py'));
      await writeJson(path.join(dir, 'params.json'), Object.fromEntries(Object.entries(old).filter(([k]) => model.params.some((p) => p.key === k))));
      await writeJson(path.join(dir, 'edits.json'), []);
      await fsp.rm(file, { force: true });
      emit({ type: 'versions', id });
      emit({ type: 'design', id });
      return { from: MAKERS[from], to: MAKERS[to], previous: kept.v, handEdits: edits };
    }),
    'POST /api/designs/:id/versions': (id, body) => locked(id, async () => {
      const meta = await saveVersion(designDir(id), body.note);
      emit({ type: 'versions', id });
      return meta;
    }),
    'POST /api/designs/:id/restore': (id, body) => locked(id, async () => {
      const dir = designDir(id), from = versionDir(dir, body.v);
      await completeVersions(dir);
      const { files, filesNotSaved } = await versionOf(dir, body.v);
      if (await isDirty(dir, (await versionsOf(dir))[0])) await saveVersion(dir, 'Unsaved changes before restore');
      if (files && !filesNotSaved) await putBack(from, dir, files);
      await fsp.copyFile(path.join(from, 'design.py'), path.join(dir, 'design.py'));
      await writeJson(path.join(dir, 'params.json'), await valuesOf(from));
      await writeJson(path.join(dir, 'edits.json'), await editsOf(from));
      const meta = await saveVersion(dir, `Restored from v${body.v}${filesNotSaved ? ', but with the current imported files' : ''}`);
      emit({ type: 'versions', id });
      return meta;
    }),
    'POST /api/designs/:id/comments': (id, body) => locked(id, async () => {
      const dir = designDir(id), text = String(body.text || '').trim().slice(0, 2000);
      if (!text) throw fail(400, 'Write what should change');
      const notes = await notesOf(dir);
      const cid = Math.max(0, ...notes.map((c) => c.id)) + 1;
      const comment = { id: cid, text, status: 'open', at: new Date().toISOString(), version: body.version ?? null,
        kind: ['circle', 'hand'].includes(body.kind) ? body.kind : 'point', targets: (body.targets || []).slice(0, 12) };
      if (body.handTest && JSON.stringify(body.handTest).length < 4000) comment.handTest = body.handTest;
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
      const formats = (body.formats || []).filter((f) => ['3mf', 'stl', 'step'].includes(f)), files = [];
      if (formats.length) { const { out } = await plan(id, { ...body, formats }); files.push(...formats.flatMap((f) => out[f] || [])); }
      const variables = body.formats?.includes('fcstd') ? await locked(`${id}/variables`, () => withVariables(id, body.v)) : undefined;
      const blend = body.formats?.includes('blend') ? await locked(`${id}/blend`, () => withBlender(id, body.v)) : undefined;
      files.push(...[variables, blend].filter(Boolean).map((made) => made.file));
      return { variables, blend, files: files.map((f) => ({ name: path.basename(f), path: f, url: `/files/${id}/${encodeURIComponent(path.basename(f))}` })) };
    },
    'POST /api/designs/:id/slice': (id, body) => estimate(id, body),
    'POST /api/designs/:id/open': async (id, body) => {
      const using = await slicer();
      if (!using) throw fail(422, 'Install Bambu Studio or OrcaSlicer to open prints in it.');
      const settings = await readJson(path.join(designDir(id), 'print.json'), {});
      // Without a printer set up in the slicer there are no settings to include, so send just the parts.
      const files = await using.problem() ? [(await plan(id, { ...body, formats: ['3mf'] })).out['3mf']].flat()
        : [(await toProject(id, body, { slice: false, byColor: splits(settings), saveIn: path.join(designDir(id), 'exports') })).saveTo];
      if (!body.dryRun) using.open(files);
      return { opened: using.name, file: files[0] };
    },
    'GET /api/designs/:id/publish': (id) => kitState(id),
    'PUT /api/designs/:id/publish': (id, body) => locked(`${id}/publish`, () => editWords(id, body)),
    'POST /api/designs/:id/publish': (id, body) => locked(`${id}/publish`, () => makeKit(id, body)),
    'POST /api/designs/:id/publish/show': async (id) => {
      const folder = kitDir(id);
      if (!fs.existsSync(folder)) throw fail(404, "There's no publish folder yet");
      spawn(process.platform === 'darwin' ? 'open' : 'explorer.exe', [folder], { detached: true, stdio: 'ignore' }).unref();
      return { folder };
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
    const put = (maker) => fsp.writeFile(path.join(dir, 'design.py'), maker === 'blender' ? text.replace('\n\n', '\n\nMADE_IN = "blender"\nBECAUSE = "It came as a detailed mesh, which has no sizes to change."\n\n') : text);
    const open = async (maker) => { await put(maker); return work('cad', 'build', { maker, source: path.join(dir, 'design.py'), values: {} }, {}, 300_000); };
    try {
      // FreeCAD would have to simplify a detailed mesh, so Blender takes those as they are. A small one could be a sculpt too.
      const sculpt = kind === 'mesh' && findTools().blender;
      if (sculpt && data.length > (ext === '.3mf' ? 4e5 : 2e6)) await open('blender');
      else if ((await open('freecad')).suits.app === 'blender' && sculpt) await open('blender');
    } catch (e) {
      await fsp.rm(dir, { recursive: true, force: true });   // created moments ago, by this request
      throw fail(422, `That file couldn't be opened. ${e.message}`);
    }
    emit({ type: 'list', id });
    return { id };
  }

  // ---------- pictures and hand tests for Copilot ----------

  const shots = new Map();   // what was asked for -> what to do with the answer
  const FAILED = { picture: 'The picture couldn\'t be drawn.', hands: 'It couldn\'t be tried in a hand.' };
  /** Ask a viewer for something once. Null if it goes away first, as when the canvas is reopened. */
  function askOnce(to, type, id, options, wait) {
    const shot = randomUUID();
    return new Promise((resolve, reject) => {
      const end = (finish, value) => { clearTimeout(timer); shots.delete(shot); to.off('close', gone); finish(value); };
      const gone = () => end(resolve, null);
      const timer = setTimeout(() => end(reject, fail(504, 'The 3D Builder canvas took too long to do this. Try again.')), wait);
      to.on('close', gone);
      shots.set(shot, (reply) => (reply.error === undefined ? end(resolve, reply) : end(reject, fail(422, `${FAILED[type]} ${reply.error}`.trim()))));
      tell(to, { type, id, shot, options });
    });
  }
  /** Ask whichever viewer is there, and another if that one closes. */
  async function ask(type, id, options, wait = 30_000) {
    for (let tries = 0; tries < 3; tries++) { const reply = await askOnce(await viewerFor(), type, id, options, wait); if (reply) return reply; }
    throw fail(409, 'The 3D Builder canvas kept closing before this was ready');
  }
  async function savePicture(id, name, image) {
    const dir = path.join(designDir(id), 'pictures'), file = path.join(dir, `${slug(name)}.png`);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(file, Buffer.from(image.replace(/^data:image\/png;base64,/, ''), 'base64'));
    return file;
  }
  /** Let Copilot look at its own work. */
  async function picture(id, options = {}) {
    await work('cad', 'build', await source(id));   // a mistake in the design is reported from here, in full
    const { image } = await ask('picture', id, options), { view = 'iso', section, explode, joints = {} } = options;
    return { file: await savePicture(id, [view, section && `section ${section}`, explode && `explode ${explode}`, ...Object.entries(joints).flat()].filter(Boolean).join(' '), image) };
  }
  /** Let Copilot see how its work sits in a person's hand: where the design says it's held, or at a point it asks about. */
  async function handTest(id, { grip, part, at, fingers, sizes, side = 'right' } = {}) {
    const model = await work('cad', 'build', await source(id));
    let grips = model.grips.filter((g) => !grip || g.name.toLowerCase() === grip.toLowerCase());
    if (part || at) {
      if (!part || at?.length !== 3 || !at.every(Number.isFinite)) throw fail(400, 'Give both the part and at, a point [x, y, z] on or inside what\'s gripped');
      grips = [{ name: model.parts.find((p) => p.id === part)?.name ?? part, part, at }];
    }
    if (!grips.length) throw fail(422, model.grips.length ? `There's no grip called "${grip}". This design has: ${model.grips.map((g) => g.name).join(', ')}.` : 'This design doesn\'t say where it\'s held. Give a part and a point, or add a Grip to design.py if it\'s meant to be held.');
    if (fingers !== undefined) grips = grips.map((g) => ({ ...g, fingers }));
    const { tried, image } = await ask('hands', id, { grips, sizes, sides: side === 'both' ? ['right', 'left'] : [side], picture: true }, 120_000);
    return { grips: tried, picture: await savePicture(id, `hand ${grips.map((g) => g.name).join(' ')} ${side}`, image) };
  }

  // ---------- http ----------

  const table = Object.entries(routes).map(([key, handler]) => {
    const [method, pattern] = key.split(' ');
    return { method, handler, re: new RegExp(`^${pattern.replace(/:\w+/g, '([^/]+)')}$`) };
  });
  const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.mp4': 'video/mp4', '.pdf': 'application/pdf', '.stl': 'model/stl', '.3mf': 'model/3mf', '.step': 'model/step', '.glb': 'model/gltf-binary', '.wav': 'audio/wav',
  };

  async function sendFile(res, base, rel, headers = {}, range = '') {
    const file = path.resolve(base, rel);
    if (!file.startsWith(base + path.sep)) throw fail(403, 'Not allowed');
    const data = await fsp.readFile(file).catch(() => { throw fail(404, 'Not found'); });
    const type = { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', ...headers };
    const part = /^bytes=(\d+)-(\d*)$/.exec(range), start = part && Number(part[1]), stop = part && Math.min(Number(part[2] || data.length), data.length - 1);
    if (part && start <= stop) {   // lets a video player skip around
      res.writeHead(206, { ...type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${stop}/${data.length}` });
      return res.end(data.subarray(start, stop + 1));
    }
    res.writeHead(200, type);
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
      listeners.set(res, url.searchParams.get('viewer'));
      req.on('close', () => listeners.delete(res));
      return;
    }
    if (where === '/api/import' && req.method === 'POST') return json(await importFile(req, url.searchParams.get('name') || ''));
    if (where.startsWith('/api/pictures/') && req.method === 'POST') {
      shots.get(where.slice(14))?.(await readBody(req));
      return json({});
    }
    const sent = /^\/api\/renders\/([\w-]+)(?:\/([^/]+))?$/.exec(where);
    if (sent && req.method === 'POST') {
      const job = renders.get(sent[1]);
      if (!job) throw fail(404, 'Those pictures are no longer needed');
      if (sent[2]) await job.save(sent[2], await readRaw(req, 60e6));
      else await job.done(await readBody(req));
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
    const kit = /^\/published\/([^/]+)\/(orbit\.gif|assembly(?:-short)?\.mp4|assembly\.pdf|images\/[\w-]+\.png)$/.exec(where);
    if (kit) return sendFile(res, kitDir(kit[1]), kit[2], {}, req.headers.range);
    return sendFile(res, path.join(ROOT, 'viewer'), where === '/' ? 'index.html' : where.slice(1));
  }

  const debounce = new Map();
  const watcher = fs.watch(designs, { recursive: true }, (_, file) => {
    const [id, name] = (file || '').split(path.sep);
    const type = { 'design.py': 'design', 'comments.json': 'comments', source: 'versions' }[name];
    if (!type) return;
    clearTimeout(debounce.get(`${id}/${type}`));
    debounce.set(`${id}/${type}`, setTimeout(() => emit({ type, id }), name === 'source' ? 1000 : 150));      // files are often replaced several at a time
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
  if (findTools().freecad) crews.freecad.cad.start();

  return {
    url: origins[0], designs, picture, handTest, emit,
    /** Run a route directly, as the canvas actions do. */
    call: (key, ...args) => routes[key](...args),
    close: () => { hidden.close(); clearInterval(updates); watcher.close(); for (const one of Object.values(crews).flatMap(Object.values)) one.stop(); server.closeAllConnections(); server.close(); },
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

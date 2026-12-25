// Reads Bambu Studio's printers and filaments, and has it build and slice projects.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { findTools } from './tools.js';

const fail = (message) => Object.assign(new Error(message), { status: 422 });
const readJson = async (file) => JSON.parse(await fsp.readFile(file, 'utf8'));
const short = (name) => name.split(' @')[0];
const list = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]);

/** Used when Bambu Studio isn't installed, so layout and export still work. */
const PLAIN = [
  { id: 'medium', name: 'Medium printer', bed: [220, 220, 250] },
  { id: 'large', name: 'Large printer', bed: [300, 300, 300] },
  { id: 'small', name: 'Small printer', bed: [180, 180, 180] },
];

// ---------- profiles ----------

const indexes = new Map();   // folder -> Map(profile name -> file)
const resolved = new Map();  // file -> merged profile

async function index(folder) {
  if (!indexes.has(folder)) {
    const files = await fsp.readdir(folder, { recursive: true }).catch(() => []);
    indexes.set(folder, new Map(files.filter((f) => f.endsWith('.json')).map((f) => [path.basename(f, '.json'), path.join(folder, f)])));
  }
  return indexes.get(folder);
}

/** Folders to search for a kind of profile. The user's own presets win over the built-in ones. */
async function sources(kind) {
  const { bambu } = findTools();
  if (!bambu) throw fail("Bambu Studio isn't installed");
  const users = await fsp.readdir(path.join(bambu.data, 'user')).catch(() => []);
  return { own: users.map((u) => path.join(bambu.data, 'user', u, kind)), builtIn: path.join(bambu.profiles, kind) };
}

async function locate(kind, name) {
  const { own, builtIn } = await sources(kind);
  for (const folder of own) {
    const file = (await index(folder)).get(name);
    if (file) return { file, own: true };
  }
  const file = (await index(builtIn)).get(name);
  return file ? { file, own: false } : null;
}

/** A profile with its parents merged in: Bambu's command line needs complete ones. */
export async function profile(kind, name, seen = []) {
  const found = await locate(kind, name);
  if (!found) throw fail(`Bambu Studio has no ${kind} profile called "${name}"`);
  if (seen.includes(name)) throw fail(`The "${name}" profile refers to itself`);
  if (resolved.has(found.file)) return resolved.get(found.file);
  const own = await readJson(found.file);
  const merged = {};
  for (const parent of [own.inherits, ...list(own.include)].filter(Boolean)) Object.assign(merged, await profile(kind, parent, [...seen, name]));
  for (const [key, value] of Object.entries(own)) {
    // In a user's preset "nil" means "same as the parent" for that nozzle type.
    merged[key] = found.own && Array.isArray(value) && value.includes('nil')
      ? value.map((v, i) => (v === 'nil' ? merged[key]?.[i] ?? merged[key]?.[0] ?? v : v)) : value;
  }
  delete merged.inherits;
  delete merged.include;
  resolved.set(found.file, merged);
  return merged;
}

/** Only the preset names and colours are read; the file also holds printer credentials. */
async function studioState() {
  const { bambu } = findTools();
  try {
    const raw = await fsp.readFile(path.join(bambu.data, 'BambuStudio.conf'), 'utf8');
    const { presets = {}, filaments = [], models = [] } = JSON.parse(raw.replace(/^# MD5.*$/m, ''));
    return { machine: presets.machine, loaded: presets.filaments || [], enabled: new Set(filaments), models: models.map((m) => m.model) };
  } catch { return { loaded: [], enabled: new Set(), models: [] }; }
}

// ---------- printers and filaments ----------

const idOf = (name) => name.replace(/^Bambu Lab /, '').toLowerCase().replace(/[^a-z0-9]/g, '');

export async function listPrinters() {
  const { bambu } = findTools();
  if (!bambu) return PLAIN;
  const names = [...(await index(path.join(bambu.profiles, 'machine'))).keys()].filter((n) => n.endsWith(' 0.4 nozzle') && !n.startsWith('fdm'));
  const { machine, models } = await studioState();
  const out = [];
  for (const machineName of names) {
    try {
      const p = await profile('machine', machineName);
      if (p.instantiation === 'false') continue;
      const points = list(p.printable_area).map((s) => s.split('x').map(Number));
      const name = machineName.replace(' 0.4 nozzle', '');
      const corner = list(p.bed_exclude_area).map((s) => s.split('x').map(Number)).filter((q) => q.length === 2);
      const [ex, ey] = [corner.map((q) => q[0]), corner.map((q) => q[1])];
      out.push({
        id: idOf(name), name, machine: machineName, process: p.default_print_profile, filament: list(p.default_filament_profile)[0],
        bed: [Math.max(...points.map((q) => q[0])), Math.max(...points.map((q) => q[1])), Number(p.printable_height)],
        reach: Math.min(...list(p.extruder_printable_area).map((a) => Math.max(...a.split(',').map((q) => Number(q.split('x')[0])))), Math.max(...points.map((q) => q[0]))),
        avoid: corner.length > 2 ? [[Math.min(...ex), Math.min(...ey), Math.max(...ex), Math.max(...ey)]] : [],
        current: machineName === machine, mine: models.includes(name),
      });
    } catch { /* a profile this version can't read shouldn't hide the rest */ }
  }
  const rank = (p) => (p.current ? 0 : p.mine ? 1 : 2);
  return out.filter((p) => p.bed.every(Number.isFinite) && p.process && p.filament)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Changes whenever a preset is added or edited, or Bambu Studio saves its state. */
async function studioStamp() {
  const { own } = await sources('filament');
  const { bambu } = findTools();
  const files = (await Promise.all(own.map(async (dir) => (await fsp.readdir(dir, { recursive: true }).catch(() => [])).map((f) => path.join(dir, f))))).flat();
  const when = await Promise.all([path.join(bambu.data, 'BambuStudio.conf'), bambu.exe, ...files].map((f) => fsp.stat(f).then((s) => `${f}:${s.mtimeMs}`, () => f)));
  return when.sort().join('|');
}

let lists = new Map(), stamp;   // printer id -> promise of its filaments
export async function listFilaments(printer) {
  if (!printer.machine) return [];
  const now = await studioStamp();
  if (now !== stamp) { stamp = now; lists = new Map(); indexes.clear(); resolved.clear(); }
  if (!lists.has(printer.id)) {
    const list = readFilaments(printer);
    lists.set(printer.id, list);
    list.catch(() => lists.delete(printer.id));
  }
  return lists.get(printer.id);
}

async function readFilaments(printer) {
  const { own, builtIn } = await sources('filament');
  const { loaded, enabled } = await studioState();
  const mine = new Set((await Promise.all(own.map(index))).flatMap((m) => [...m.keys()]));
  const stock = [...(await index(builtIn)).keys()].filter((n) => (enabled.size ? enabled.has(n) : n.includes(' @BBL ')));
  const out = [];
  for (const name of new Set([...mine, ...stock, printer.filament])) {
    try {
      const p = await profile('filament', name);
      if (!list(p.compatible_printers).includes(printer.machine)) continue;
      out.push({
        name, label: short(name), type: list(p.filament_type)[0] || 'Other', vendor: list(p.filament_vendor)[0] || '',
        group: loaded.includes(name) ? 'loaded' : mine.has(name) ? 'mine' : 'stock',
      });
    } catch { /* skip presets whose parent no longer exists */ }
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

// ---------- projects ----------

function run(exe, args, timeout) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => p.kill(), timeout);
    p.on('error', reject);
    p.on('exit', (code) => { clearTimeout(timer); resolve(code); });
  });
}

/**
 * Build a Bambu Studio project and optionally slice it.
 * plates: [{ name, tower, parts: [{ stl, name, color, filament, x, y }] }]
 * Only a position is passed on, so each stl must already be turned the way it should lie.
 */
export async function project({ printer, plates, slice, saveTo }) {
  const { bambu } = findTools();
  if (!bambu) throw fail("Bambu Studio isn't installed, so it can't prepare this print");
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), '3db-slice-'));
  try {
    const spools = [];     // one per distinct filament and colour, as in the AMS
    const spoolOf = (part) => {
      const at = spools.findIndex((s) => s.filament === part.filament && s.color === part.color);
      return at >= 0 ? at + 1 : spools.push({ filament: part.filament, color: part.color });
    };
    const assemble = { plates: plates.map((plate) => ({
      plate_name: plate.name, need_arrange: false,
      objects: plate.parts.map((p) => ({ path: p.stl, count: 1, filaments: [spoolOf(p)], pos_x: [p.x], pos_y: [p.y], pos_z: [0] })),
    })) };
    const put = async (name, data) => {
      const file = path.join(tmp, name);
      await fsp.writeFile(file, JSON.stringify(data));
      return file;
    };
    const settings = [await put('machine.json', await profile('machine', printer.machine)), await put('process.json', await profile('process', printer.process))];
    const filaments = await Promise.all(spools.map(async (s, i) => put(`filament${i}.json`, await profile('filament', s.filament))));
    const args = ['--load-settings', settings.join(';'), '--load-filaments', filaments.join(';'), '--filament-colour', spools.map((s) => s.color.toUpperCase()).join(';'),
      '--load-assemble-list', await put('plates.json', assemble), '--outputdir', tmp];
    const towers = plates.map((p) => p.tower).filter(Boolean);
    if (towers.length) {   // one position per plate; plates without a tower ignore theirs
      const corner = (k, inset) => plates.map((p) => ((p.tower || towers[0])[k] + inset).toFixed(2)).join(',');
      args.push(`--wipe-tower-x=${corner(0, 2)}`, `--wipe-tower-y=${corner(1, 4)}`);
    }
    if (slice) args.push('--slice', '0');
    if (saveTo) args.push('--export-3mf', 'project.3mf');
    const code = await run(bambu.exe, args, 240_000);
    const result = await readJson(path.join(tmp, 'result.json')).catch(() => ({}));
    if (code !== 0) throw fail(`Bambu Studio couldn't prepare this: ${result.error_string || `code ${code}`}`);
    if (saveTo) await fsp.copyFile(path.join(tmp, 'project.3mf'), saveTo);
    if (!slice) return {};
    return { plates: await Promise.all((result.sliced_plates || []).map(async (s, i) => {
      const gcode = await fsp.readFile(path.join(tmp, `plate_${i + 1}.gcode`), 'utf8').catch(() => '');
      const used = s.filaments.map((f) => ({ ...spools[f.id - 1], grams: f.total_used_g, inParts: f.main_used_g })).filter((f) => f.grams > 0);
      return {
        name: plates[i]?.name, seconds: s.total_predication, layers: Number(gcode.match(/total layer number: (\d+)/)?.[1]) || null,
        changes: s.filament_change_times || 0, grams: used.reduce((n, f) => n + f.grams, 0), used,
      };
    })) };
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}

export function openIn(slicer, file) {
  const tools = findTools();
  const exe = slicer === 'bambu' ? tools.bambu?.exe : tools.orca;
  if (!exe || !fs.existsSync(exe)) throw fail(`${slicer === 'bambu' ? 'Bambu Studio' : 'OrcaSlicer'} isn't installed`);
  spawn(exe, [].concat(file), { detached: true, stdio: 'ignore' }).unref();
}

// Printers, filaments, estimates and projects, through Bambu Studio or OrcaSlicer.
// The two share a code base, so most of this is common. They differ in how profiles are passed in.
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Profiles, list } from './profiles.js';

const fail = (message) => Object.assign(new Error(message), { status: 422 });
const readJson = async (file) => JSON.parse(await fsp.readFile(file, 'utf8'));
const short = (name) => name.split(' @')[0];
const idOf = (name) => name.replace(/^Bambu Lab /, '').replaceAll('+', 'plus').toLowerCase().replace(/[^a-z0-9]/g, '');
const NOZZLE = / \(?[\d.]+ nozzle\)?$/;

/** Used when there's no slicer, or it has no printer set up yet, so layout and export still work. */
export const PLAIN = [
  { id: 'medium', key: 'medium', name: 'Medium printer', bed: [220, 220, 250] },
  { id: 'large', key: 'large', name: 'Large printer', bed: [300, 300, 300] },
  { id: 'small', key: 'small', name: 'Small printer', bed: [180, 180, 180] },
];

// ---------- beds ----------

const points = (v) => list(v).map((s) => String(s).split('x').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
const span = (pts, k) => [Math.min(...pts.map((p) => p[k])), Math.max(...pts.map((p) => p[k]))];

/** The usable rectangle of a bed, measured from its own corner. A round bed becomes the largest square inside it. */
function bedOf(p) {
  const area = points(p.printable_area), height = Number(list(p.printable_height)[0]);
  if (area.length < 3 || !(height > 0)) return null;
  let [[x0, x1], [y0, y1]] = [span(area, 0), span(area, 1)], round = null;
  const filled = Math.abs(area.reduce((sum, [x, y], i) => { const [u, v] = area[(i + 1) % area.length]; return sum + x * v - u * y; }, 0)) / 2;
  if (filled < (x1 - x0) * (y1 - y0) * 0.9) {
    round = Math.min(x1 - x0, y1 - y0);
    const [cx, cy, half] = [(x0 + x1) / 2, (y0 + y1) / 2, round / 2 / Math.SQRT2];
    [x0, x1, y0, y1] = [cx - half, cx + half, cy - half, cy + half];
  }
  const no = points(p.bed_exclude_area), reaches = list(p.extruder_printable_area).map((a) => span(points(String(a).split(',')), 0)[1]).filter(Number.isFinite);
  return {
    bed: [x1 - x0, y1 - y0, height], round, origin: [x0, y0], reach: Math.min(x1, ...reaches) - x0,
    avoid: no.length > 2 ? [[span(no, 0)[0] - x0, span(no, 1)[0] - y0, span(no, 0)[1] - x0, span(no, 1)[1] - y0]] : [],
  };
}

// ---------- purge towers ----------

/**
 * What decides the size of OrcaSlicer's purge tower, which differs a lot between brands. The plate
 * packer turns this into a corner to keep clear. Null means Bambu Studio's, which is always the same.
 */
function towerOf(machine, process) {
  const value = (p, key, standard) => { const v = parseFloat(list(p[key])[0]); return Number.isFinite(v) ? v : standard; };
  const wall = list(process.wipe_tower_wall_type)[0] || 'rib', layer = value(process, 'layer_height', 0.2);
  // Some machines purge everything here instead of down a chute, which takes far more plastic.
  const flush = value(machine, 'purge_in_prime_tower', 1) && value(machine, 'single_extruder_multi_material', 0);
  const volume = /^Bambu Lab/.test(machine.printer_model) ? 80 : flush ? 280 : (value(process, 'prime_volume', 45) * value(process, 'wipe_tower_extra_spacing', 100)) / 100;
  return {
    used: value(process, 'enable_prime_tower', 0) === 1, width: value(process, 'prime_tower_width', 60), brim: value(process, 'prime_tower_brim_width', 3), swap: volume / layer,
    rib: wall === 'rib' ? [value(process, 'wipe_tower_rib_width', 8), value(process, 'wipe_tower_extra_rib_length', 0)] : null, cone: wall === 'cone' ? value(process, 'wipe_tower_cone_angle', 30) : 0,
  };
}

// ---------- slicers ----------

export class Slicer {
  lists = new Map();

  constructor(tool) {
    this.tool = tool;
    this.id = tool.kind;
    this.name = tool.name;
    this.profiles = new Profiles(tool);
  }

  async fresh() {
    if (await this.profiles.refresh()) { this.lists.clear(); this.printerList = null; }
  }

  /** Why filaments and estimates aren't available, or null when all is well. */
  async problem() {
    // Before 2.5, OrcaSlicer's command line crashes on projects like these. Packed profiles arrived in the same version.
    if (this.id === 'orca' && !(await fsp.readdir(this.tool.resources).catch(() => [])).some((f) => f.endsWith('.opc'))) return 'Update OrcaSlicer to version 2.5 or later to choose filaments and estimate prints here.';
    if ((await this.printers()) !== PLAIN) return null;
    return this.profiles.unreadable ? `3D Builder can't read the printer profiles in this version of ${this.name} yet, so it can't list filaments or estimate prints.`
      : `Open ${this.name} and add your printer. Then you can choose filaments and estimate prints here.`;
  }

  // ---------- printers ----------

  async printers() {
    await this.fresh();
    this.printerList ??= this.readPrinters().then((l) => (l.length ? l : PLAIN));
    return this.printerList;
  }

  async readPrinters() {
    const { state } = this.profiles, out = [];
    const current = state.machine && await this.profiles.get('machine', state.machine).catch(() => null);
    const isCurrent = (machine) => machine === state.machine || !!current?.own && current.chain.includes(machine);
    for (const { machine, name, mine } of await (this.id === 'bambu' ? this.bambuMachines() : this.orcaMachines())) {
      try {
        const { settings: p } = await this.profiles.get('machine', machine), bed = bedOf(p);
        const process = bed && await this.defaultFor('process', machine, p.default_print_profile);
        const filament = process && await this.defaultFor('filament', machine, list(p.default_filament_profile)[0]);
        if (!filament) continue;
        const id = idOf(name), tower = this.id === 'orca' ? towerOf(p, (await this.profiles.get('process', process)).settings) : null;
        out.push({ id, key: this.id === 'bambu' ? id : `${this.id}:${id}`, name, machine, process, filament, tower, nozzle: String(list(p.printer_variant)[0] || list(p.nozzle_diameter)[0] || '0.4'), ...bed,
          current: machine === state.machine, near: isCurrent(machine), mine });
      } catch { /* a profile this version can't read shouldn't hide the rest */ }
    }
    if (!out.some((p) => p.current)) { const near = out.find((p) => p.near); if (near) near.current = true; }
    for (const p of out) delete p.near;
    const rank = (p) => (p.current ? 0 : p.mine ? 1 : 2);
    return [...new Map(out.map((p) => [p.id, p])).values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }

  /** Every Bambu printer, with the user's own first. */
  async bambuMachines() {
    const { models } = this.profiles.state, { stock } = await this.profiles.names('machine');
    const out = [];
    for (const machine of stock.filter((n) => n.endsWith(' 0.4 nozzle') && !n.startsWith('fdm'))) {
      const { settings } = await this.profiles.get('machine', machine).catch(() => ({ settings: {} }));
      const name = machine.replace(NOZZLE, '');
      if (settings.instantiation !== 'false') out.push({ machine, name, mine: models.some((m) => m.model === name) });
    }
    return out;
  }

  /** The printers set up in OrcaSlicer, which knows over a thousand, plus any the user customised. */
  async orcaMachines() {
    const { models, machine: current } = this.profiles.state, { own, stock } = await this.profiles.names('machine');
    const byModel = new Map();
    for (const machine of stock) {
      const { settings: p } = await this.profiles.get('machine', machine).catch(() => ({ settings: {} }));
      if (!p.printer_model || p.instantiation === 'false') continue;
      const nozzle = String(p.printer_variant ?? machine.match(/([\d.]+) nozzle/)?.[1] ?? '');
      byModel.set(p.printer_model, [...(byModel.get(p.printer_model) || []), { machine, nozzle }]);
    }
    const out = [];
    for (const m of models) {
      const all = byModel.get(m.model) || [], wanted = String(m.nozzle_diameter || '').split(';').filter(Boolean);
      const have = all.filter((v) => wanted.includes(v.nozzle)), from = have.length ? have : all;
      const pick = from.find((v) => v.machine === current) || from.find((v) => v.nozzle === '0.4') || from[0];
      if (pick) out.push({ machine: pick.machine, name: m.model, mine: true });
    }
    return [...out, ...own.map((machine) => ({ machine, name: machine, mine: true }))];
  }

  /** Does a print or filament profile suit a machine? A customised machine takes what its built-in parent takes. */
  async suits(kind, name, machines) {
    const { settings: p } = await this.profiles.get(kind, name), only = list(p.compatible_printers);
    return p.instantiation !== 'false' && (!only.length || only.some((m) => machines.includes(m)));
  }

  /** The profile a machine names as its default, or the likeliest one that suits it. */
  async defaultFor(kind, machine, wanted) {
    const { chain } = await this.profiles.get('machine', machine);
    const last = this.profiles.state.recent.find((r) => chain.includes(r.machine))?.[kind];
    for (const name of [wanted, last].filter(Boolean)) if (await this.suits(kind, name, chain).catch(() => false)) return name;
    const { own, stock } = await this.profiles.names(kind);
    let best = null;
    for (const name of [...stock, ...own]) {
      try {
        const { settings: p } = await this.profiles.get(kind, name), only = list(p.compatible_printers);
        // Some brands have no filaments of their own, and rely on generic ones that suit every printer.
        const generic = kind === 'filament' && !only.length && list(p.filament_vendor)[0] === 'Generic';
        if (p.instantiation === 'false' || !(generic || only.some((m) => chain.includes(m)))) continue;
        const score = kind === 'process' ? Math.abs(Number(p.layer_height) - 0.2)
          : (list(p.filament_type)[0] === 'PLA' ? 0 : 2) + (generic ? 1 : 0) + (/^generic pla( @|$)/i.test(name) ? 0 : 0.5) + name.length / 1000;   // plainest name wins a tie
        if (!best || score < best.score) best = { name, score };
      } catch { /* skip presets whose parent no longer exists */ }
    }
    return best?.name ?? null;
  }

  // ---------- filaments ----------

  async filaments(printer) {
    if (!printer.machine) return [];
    await this.fresh();
    if (!this.lists.has(printer.id)) {
      const reading = this.readFilaments(printer);
      this.lists.set(printer.id, reading);
      reading.catch(() => this.lists.delete(printer.id));
    }
    return this.lists.get(printer.id);
  }

  async readFilaments(printer) {
    const { loaded, enabled, recent } = this.profiles.state, { own, stock } = await this.profiles.names('filament');
    const { chain } = await this.profiles.get('machine', printer.machine);
    const last = recent.find((r) => chain.includes(r.machine)) || {};
    const inUse = new Set([...loaded, ...Object.entries(last).filter(([k]) => /^filament(_\d+)?$/.test(k)).map(([, v]) => v)]);
    const mine = new Set(own), picked = [], fitting = [];
    for (const name of new Set([...own, ...stock])) {
      try {
        const { settings: p } = await this.profiles.get('filament', name);
        if (!(await this.suits('filament', name, chain))) continue;
        const item = { name, label: short(name), type: list(p.filament_type)[0] || 'Other', vendor: list(p.filament_vendor)[0] || '',
          group: inUse.has(name) ? 'loaded' : mine.has(name) ? 'mine' : 'stock' };
        const chosen = item.group !== 'stock' || name === printer.filament || enabled.has(name), specific = list(p.compatible_printers).length > 0;
        if (chosen) picked.push(item);
        else if (specific || item.vendor === 'Generic') fitting.push({ ...item, specific });
      } catch { /* skip presets whose parent no longer exists */ }
    }
    // Until the user has chosen filaments in the slicer, offer everything made for this printer, then generic ones for the gaps.
    const known = new Set([...picked, ...fitting.filter((f) => f.specific)].map((f) => f.label));
    const spare = fitting.filter((f) => f.specific || !known.has(f.label)).map(({ specific, ...f }) => f);
    const out = picked.some((f) => f.group === 'stock' && f.name !== printer.filament) ? picked : [...picked, ...spare];
    return out.sort((a, b) => a.label.localeCompare(b.label));
  }

  async has(filament) { await this.fresh(); return !!(await this.profiles.raw('filament', filament)); }

  // ---------- projects ----------

  /**
   * Build a project and optionally slice it.
   * plates: [{ name, tower, parts: [{ stl, name, color, filament, x, y }] }], where tower is its [x, y] or null
   * Only a position is passed on, so each stl must already be turned the way it should lie.
   */
  async project({ printer, plates, slice, saveTo }) {
    await this.fresh();
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), '3db-slice-'));
    try {
      const spools = [];     // one per distinct filament and colour, as in a multi-filament unit
      const spoolOf = (part) => {
        const at = spools.findIndex((s) => s.filament === part.filament && s.color === part.color);
        return at >= 0 ? at + 1 : spools.push({ filament: part.filament, color: part.color });
      };
      const [ox, oy] = printer.origin;
      const assemble = { plates: plates.map((plate) => ({
        plate_name: plate.name, need_arrange: false,
        objects: plate.parts.map((p) => ({ path: p.stl, count: 1, filaments: [spoolOf(p)], pos_x: [p.x + ox], pos_y: [p.y + oy], pos_z: [0] })),
      })) };
      const layout = path.join(tmp, 'plates.json');
      await fsp.writeFile(layout, JSON.stringify(assemble));
      const args = [...await this.settings(tmp, printer, spools.map((s) => s.filament)), '--filament-colour', spools.map((s) => s.color.toUpperCase()).join(';'),
        '--load-assemble-list', layout, '--outputdir', tmp];
      const towers = plates.map((p) => p.tower).filter(Boolean);
      // A few machines print a tower even for one filament, and its usual spot can be off a small bed.
      if (!towers.length && this.id === 'orca') towers.push([printer.bed[0] - 45, printer.bed[1] - 45]);
      if (towers.length) {   // one position per plate; plates without a tower ignore theirs
        const at = (k) => plates.map((p) => ((p.tower || towers[0])[k] + printer.origin[k]).toFixed(2)).join(',');
        args.push(`--wipe-tower-x=${at(0)}`, `--wipe-tower-y=${at(1)}`);
        if (this.id === 'orca') args.push('--wipe-tower-rotation-angle=0');   // some brands turn it, which would swing it out of its corner
      }
      if (slice) args.push('--slice', '0');
      if (saveTo) args.push('--export-3mf', 'project.3mf');
      const { code, log } = await run(this.tool.exe, args, 240_000);
      const result = await readJson(path.join(tmp, 'result.json')).catch(() => ({}));
      if (code !== 0) throw fail(`${this.name} couldn't prepare this: ${result.error_string || reason(log) || `code ${code}`}`);
      if (saveTo) await fsp.copyFile(path.join(tmp, 'project.3mf'), saveTo);
      if (!slice) return {};
      return { plates: await Promise.all(plates.map(async (plate, i) => {
        const gcode = await fsp.readFile(path.join(tmp, `plate_${i + 1}.gcode`), 'utf8').catch(() => { throw fail(`${this.name} finished without slicing ${plate.name}`); });
        const sliced = result.sliced_plates?.[i];   // only Bambu Studio writes one
        return { name: plate.name, ...readTotals(gcode, sliced, spools), warning: withNames(sliced?.warning_message, plate.parts) };
      })) };
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  }

  /** Command-line arguments that select the printer, print settings and filaments. */
  async settings(tmp, printer, filaments) {
    const wanted = [['machine', printer.machine], ['process', printer.process], ...filaments.map((f) => ['filament', f])];
    const load = (files) => ['--load-settings', files.slice(0, 2).join(';'), '--load-filaments', files.slice(2).join(';')];
    if (this.id === 'orca') {
      return ['--datadir', path.join(tmp, 'data'), ...load(await this.stubs(tmp, wanted)),
        `--printer-settings-id=${printer.machine}`, `--print-settings-id=${printer.process}`, `--filament-settings-id=${filaments.join(';')}`];
    }
    return load(await Promise.all(wanted.map(async ([kind, name], i) => {   // Bambu Studio's command line needs complete profiles
      const file = path.join(tmp, `${kind}${i}.json`);
      await fsp.writeFile(file, JSON.stringify((await this.profiles.get(kind, name)).settings));
      return file;
    })));
  }

  /**
   * OrcaSlicer only looks profiles up inside its own data folder. Rather than touch the user's, make a
   * temporary one holding their brands and a small preset that inherits from each profile we need.
   */
  async stubs(tmp, wanted) {
    const system = path.join(tmp, 'data', 'system');
    await fsp.mkdir(system, { recursive: true });
    for (const vendor of this.profiles.brands()) {
      const from = await this.profiles.brand(vendor);
      if (!from) continue;
      await fsp.copyFile(path.join(from.dir, `${vendor}.${from.packed ? 'opc' : 'json'}`), path.join(system, `${vendor}.${from.packed ? 'opc' : 'json'}`));
      if (!from.packed) await fsp.cp(path.join(from.dir, vendor), path.join(system, vendor), { recursive: true });
    }
    return Promise.all(wanted.map(async ([kind, name], i) => {
      const own = await this.profiles.changes(kind, name), title = `3D Builder ${kind} ${i}`;
      const folder = path.join(tmp, 'data', 'user', 'default', kind), file = path.join(folder, `${title}.json`);
      const id = { machine: 'printer_settings_id', process: 'print_settings_id', filament: 'filament_settings_id' }[kind];
      await fsp.mkdir(folder, { recursive: true });
      await fsp.writeFile(file, JSON.stringify({ version: '2.0.0.0', ...own?.settings, type: kind, name: title, from: 'User', inherits: own ? own.parent || '' : name, [id]: kind === 'filament' ? [title] : title }));
      return file;
    }));
  }

  open(files) { spawn(this.tool.exe, files, { detached: true, stdio: 'ignore' }).unref(); }
}

function run(exe, args, timeout) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { log = (log + d).slice(-4000); });
    const timer = setTimeout(() => p.kill(), timeout);
    p.on('error', reject);
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, log }); });
  });
}

/** A slicer's warning with parts called what the user calls them, not by file name. Null if there is none. */
function withNames(text, parts) {
  let out = text?.trim() || null;
  const files = parts.map((p) => [path.parse(p.stl).name, p.name]).sort(([a], [b]) => b.length - a.length);
  for (const [file, name] of files) out = out?.replace(new RegExp(`${file.replace(/[^\w-]/g, '\\$&')}(_\\d+)?(?![\\w-])`, 'g'), () => name) ?? null;
  return out;
}

/** The useful part of a slicer's error output. */
const reason = (log) => log.trim().split(/\r?\n/).filter((l) => l && !/found error, exit/.test(l)).pop()?.replace(/^.*?operator\(\):\s*/, '').slice(0, 300);

function seconds(text = '') {
  const unit = { d: 86400, h: 3600, m: 60, s: 1 };
  return [...text.matchAll(/([\d.]+)([dhms])/g)].reduce((sum, [, n, u]) => sum + n * unit[u], 0);
}

/** Time, weight and swaps for a plate: from Bambu Studio's results file, or else from the G-code itself. */
function readTotals(gcode, result, spools) {
  const line = (re) => gcode.match(re)?.[1];
  const layers = Number(line(/total layers? (?:number|count)\s*[:=]\s*(\d+)/)) || null;
  const settings = { layer: line(/^; layer_height = (.+)$/m), walls: line(/^; wall_loops = (.+)$/m), infill: line(/^; sparse_infill_density = (.+)$/m) };
  if (result) {
    const used = result.filaments.map((f) => ({ ...spools[f.id - 1], grams: f.total_used_g })).filter((f) => f.grams > 0);
    return { seconds: result.total_predication, layers, settings, changes: result.filament_change_times || 0, grams: used.reduce((n, f) => n + f.grams, 0), used };
  }
  const used = (line(/^; filament used \[g\] = (.+)$/m) || '').split(',').map((g, i) => ({ ...spools[i], grams: Number(g) || 0 })).filter((f) => f.grams > 0);
  const tools = [...gcode.matchAll(/^T(\d{1,2})(?=[\s;]|$)/gm)].map((m) => Number(m[1])).filter((t) => t < spools.length);
  return {
    seconds: seconds(line(/total estimated time: ([^\n;]+)/) || line(/^; estimated printing time \(normal mode\) = (.+)$/m)), layers, settings,
    changes: used.length > 1 ? tools.filter((t, i) => i && t !== tools[i - 1]).length : 0, grams: used.reduce((n, f) => n + f.grams, 0), used,
  };
}

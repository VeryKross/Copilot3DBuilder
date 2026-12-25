// Printer, print and filament profiles from Bambu Studio or OrcaSlicer, with inheritance filled in.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { readPack } from './opc.js';

export const list = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]);
const names = (dir) => fsp.readdir(dir).catch(() => []);
const readJson = async (file) => JSON.parse(await fsp.readFile(file, 'utf8'));
const exists = (file) => fsp.access(file).then(() => true, () => false);
const LIBRARY = 'OrcaFilamentLibrary';      // filaments every OrcaSlicer brand can build on

async function jsonIn(folder) {
  const files = await fsp.readdir(folder, { recursive: true }).catch(() => []);
  return new Map(files.filter((f) => f.endsWith('.json')).map((f) => [path.basename(f, '.json'), path.join(folder, f)]));
}

/** What the slicer remembers. Only names and colours are read; the file also holds printer credentials. */
async function readState(file) {
  try {
    const raw = await fsp.readFile(file, 'utf8');
    const { presets = {}, filaments = [], models = [], orca_presets: recent = [] } = JSON.parse(raw.replace(/^# MD5.*$/m, ''));
    return { machine: presets.machine, loaded: list(presets.filaments), enabled: new Set(filaments), models, recent };
  } catch { return { loaded: [], enabled: new Set(), models: [], recent: [] }; }
}

export class Profiles {
  /** tool: { kind: 'bambu' | 'orca', exe, resources, data } */
  constructor(tool) { this.tool = tool; }

  /** Forget everything when a preset is added or edited, or the slicer saves its state. */
  async refresh() {
    const { tool } = this, conf = path.join(tool.data, tool.kind === 'orca' ? 'OrcaSlicer.conf' : 'BambuStudio.conf');
    const users = (await names(path.join(tool.data, 'user'))).map((u) => path.join(tool.data, 'user', u));
    const own = (await Promise.all(users.map(async (u) => (await fsp.readdir(u, { recursive: true }).catch(() => [])).map((f) => path.join(u, f))))).flat();
    const stamps = await Promise.all([conf, tool.exe, path.join(tool.data, 'system'), ...own].map((f) => fsp.stat(f).then((s) => `${f}:${s.mtimeMs}`, () => f)));
    const now = stamps.sort().join('|');
    if (now === this.stamp) return false;
    Object.assign(this, { stamp: now, users, state: await readState(conf), sets: new Map(), merged: new Map(), unreadable: false });
    return true;
  }

  /** Brands whose profiles are needed: the ones the user's printers come from, then the shared library. */
  brands() { return [...new Set(this.state.models.map((m) => m.vendor).filter(Boolean)), LIBRARY]; }

  /** Where a brand's profiles are: unpacked JSON (older versions, or after an update) or a pack. */
  async brand(vendor) {
    for (const dir of [path.join(this.tool.data, 'system'), this.tool.resources]) {
      if (await exists(path.join(dir, `${vendor}.json`)) && await exists(path.join(dir, vendor))) return { vendor, dir, packed: false };
      if (await exists(path.join(dir, `${vendor}.opc`))) return { vendor, dir, packed: true };
    }
    return null;
  }

  async builtIn(kind) {
    if (this.tool.kind === 'bambu') return jsonIn(path.join(this.tool.resources, 'BBL', kind));
    const all = new Map();
    for (const vendor of this.brands()) {
      const found = await this.brand(vendor);
      if (!found) continue;
      const presets = found.packed ? (await this.pack(path.join(found.dir, `${vendor}.opc`)))[kind] : await jsonIn(path.join(found.dir, vendor, kind));
      for (const [name, p] of presets) if (!all.has(name)) all.set(name, p);
    }
    return all;
  }

  pack(file) {
    if (!this.sets.has(file)) {
      this.sets.set(file, readPack(file).catch((e) => {
        this.unreadable = true;
        console.error(`${path.basename(file)}: ${e.message}`);
        return { machine: new Map(), process: new Map(), filament: new Map() };
      }));
    }
    return this.sets.get(file);
  }

  /** { own, stock }: Maps of preset name to a file or to settings already read. */
  presets(kind) {
    if (!this.sets.has(kind)) {
      this.sets.set(kind, (async () => ({
        own: new Map((await Promise.all(this.users.map((u) => jsonIn(path.join(u, kind))))).flatMap((m) => [...m])),
        stock: await this.builtIn(kind),
      }))());
    }
    return this.sets.get(kind);
  }

  /** One preset as written, before its parents are filled in. */
  async raw(kind, name) {
    const { own, stock } = await this.presets(kind);
    const mine = own.has(name), found = mine ? own.get(name) : stock.get(name);
    if (!found) return null;
    return { own: mine, data: typeof found === 'string' ? await readJson(found) : found };
  }

  async names(kind) {
    const { own, stock } = await this.presets(kind);
    return { own: [...own.keys()], stock: [...stock.keys()] };
  }

  /** A preset with its parents merged in, plus `chain`: its own name and its parents', nearest first. */
  async get(kind, name, seen = []) {
    const key = `${kind}/${name}`;
    if (this.merged.has(key)) return this.merged.get(key);
    const found = await this.raw(kind, name);
    if (!found) throw Object.assign(new Error(`${this.tool.name} has no ${kind} profile called "${name}"`), { status: 422 });
    if (seen.includes(name)) throw Object.assign(new Error(`The "${name}" profile refers to itself`), { status: 422 });
    const own = found.data, out = {};
    const parents = [own.inherits, ...list(own.include)].filter(Boolean);
    let chain = [name];
    for (const parent of parents) {
      const p = await this.get(kind, parent, [...seen, name]);
      Object.assign(out, p.settings);
      if (parent === own.inherits) chain = [name, ...p.chain];
    }
    for (const [k, v] of Object.entries(own)) {
      // In a user's preset "nil" means "same as the parent" for that nozzle type.
      out[k] = found.own && Array.isArray(v) && v.includes('nil') ? v.map((x, i) => (x === 'nil' ? out[k]?.[i] ?? out[k]?.[0] ?? x : x)) : v;
    }
    delete out.inherits;
    delete out.include;
    const result = { settings: out, chain, own: found.own };
    this.merged.set(key, result);
    return result;
  }

  /** A user's preset as changes on top of the built-in one it comes from. Null for a built-in preset. */
  async changes(kind, name) {
    const layers = [];
    for (let at = name; at;) {
      const found = await this.raw(kind, at);
      if (!found?.own) return layers.length ? { settings: Object.assign({}, ...layers.reverse()), parent: at } : null;
      layers.push(found.data);
      at = found.data.inherits;
    }
    return { settings: Object.assign({}, ...layers.reverse()), parent: null };
  }
}

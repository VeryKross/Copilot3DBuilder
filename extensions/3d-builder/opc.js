// Reads the packed profiles OrcaSlicer ships since 2.5: one <brand>.opc file per printer brand.
// The layout is described in OrcaSlicer's docs/HLSD/preset-cache.md. Only the settings listed in
// KEEP are kept; the rest are stepped over. Anything unexpected throws, so callers can fall back.
import fsp from 'node:fs/promises';

const MAGIC = 0x4f52435a, VERSION = 2, HEADER = 20;
const VECTOR = 0x4000;
const KEEP = new Set(['printable_area', 'printable_height', 'bed_exclude_area', 'extruder_printable_area', 'printer_model', 'printer_variant', 'nozzle_diameter',
  'default_print_profile', 'default_filament_profile', 'layer_height', 'filament_type', 'filament_vendor', 'compatible_printers',
  'enable_prime_tower', 'prime_tower_width', 'prime_tower_brim_width', 'prime_volume', 'wipe_tower_extra_spacing', 'wipe_tower_wall_type',
  'wipe_tower_rib_width', 'wipe_tower_extra_rib_length', 'wipe_tower_cone_angle', 'purge_in_prime_tower', 'single_extruder_multi_material']);

class Reader {
  at = 0;
  constructor(data) { this.data = data; }
  u8() { return this.data[this.at++]; }
  u16() { this.at += 2; return this.data.readUInt16LE(this.at - 2); }
  u32() { this.at += 4; return this.data.readUInt32LE(this.at - 4); }
  i32() { this.at += 4; return this.data.readInt32LE(this.at - 4); }
  f64() { this.at += 8; return this.data.readDoubleLE(this.at - 8); }
  /** A length or count. No item is smaller than a byte, so a larger number means the layout has changed. */
  size() {
    this.at += 8;
    const n = Number(this.data.readBigUInt64LE(this.at - 8));
    if (n > this.data.length - this.at) throw new Error('This profile pack is not in a layout I know');
    return n;
  }
  text() { const n = this.size(); this.at += n; return this.data.toString('utf8', this.at - n, this.at); }
  list(item, n = this.size()) { const out = new Array(n); for (let i = 0; i < n; i++) out[i] = item(); return out; }
  texts() { return this.list(() => this.text()); }
}

const point = (r) => `${r.f64()}x${r.f64()}`;
/** How to read one option value, by OrcaSlicer's type number. Points come back as "XxY", as in its JSON files. */
const TYPES = {
  1: (r) => r.f64(), 2: (r) => r.i32(), 3: (r) => r.text(), 4: (r) => r.f64(), 5: (r) => [r.f64(), r.u8()][0],
  6: point, 7: (r) => [r.f64(), r.f64(), r.f64()], 8: (r) => r.u8(),
  10: (r) => r.list(() => point(r)).join(','), 11: (r) => r.list(() => r.i32()).join(','),
};

function value(r, type, enums) {
  const kind = type & ~VECTOR;
  if (kind === 9) {
    const names = r.list(() => { const i = r.u16(); return i ? enums[i] : r.i32(); }, r.u32());
    return type & VECTOR ? names : names[0];
  }
  const read = TYPES[kind];
  if (!read) throw new Error(`This profile pack has a setting type I don't know (${type})`);
  return type & VECTOR ? r.list(() => read(r)) : read(r);
}

function preset(r, keys, types, enums) {
  const out = { name: r.text() };
  r.text();                                   // path inside the brand's folder
  for (let n = r.u32(); n > 0; n--) {
    const i = r.u16(), v = value(r, types[i], enums);
    if (KEEP.has(keys[i])) out[keys[i]] = v;
  }
  out.inherits = r.text();
  out.include = r.texts();
  r.text();                                   // description
  out.instantiation = r.text();
  r.text(); r.text(); r.texts();              // setting id, filament id, old names
  return out;
}

function brand(r) {
  r.text(); r.text(); r.text(); r.text(); r.text();       // name, id, version and two links
  r.list(() => {                                          // printer models
    r.text(); r.text(); r.text(); r.u8(); r.text();
    r.texts(); r.texts(); r.texts();
    for (let i = 0; i < 9; i++) r.text();
  });
  r.texts(); r.texts();                                   // default materials
}

/** { process, filament, machine }, each a Map of preset name to its own settings and parents. */
export async function readPack(file) {
  const data = await fsp.readFile(file);
  if (data.length < HEADER || data.readUInt32LE(0) !== MAGIC || Number(data.readBigUInt64LE(8)) !== data.length - HEADER) throw new Error('This is not a profile pack');
  const r = new Reader(data.subarray(HEADER));
  if (r.u32() !== VERSION) throw new Error('This profile pack is a newer version than I know');
  r.text(); r.text();                                     // brand and version
  const keys = r.texts(), types = r.list(() => r.u16()), enums = r.texts();
  r.list(() => { r.text(); brand(r); });
  const presets = () => new Map(r.list(() => preset(r, keys, types, enums), r.u32()).map((p) => [p.name, p]));
  return { process: presets(), filament: presets(), machine: presets() };
}

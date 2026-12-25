// Working with Bambu Studio, OrcaSlicer, both or neither. Most tests use a made-up OrcaSlicer, so they need no slicer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { readPack } from '../extensions/3d-builder/opc.js';
import { startServer } from '../extensions/3d-builder/server.js';
import { findTools } from '../extensions/3d-builder/tools.js';

const real = findTools();
const orca = { skip: real.freecad && real.orca && fs.existsSync(path.join(real.orca.resources, 'Creality.opc')) ? false : 'FreeCAD or OrcaSlicer 2.5 is not installed' };
const root = fs.mkdtempSync(path.join(os.tmpdir(), '3db-slicers-'));
const at = (...bits) => path.join(root, ...bits);
const put = (file, data) => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), typeof data === 'string' ? data : JSON.stringify(data)); };
const setUp = (folder, models, more = {}) => put(`${folder}/OrcaSlicer.conf`, `${JSON.stringify({ models: models.map(([vendor, model, nozzle = '0.4']) => ({ vendor, model, nozzle_diameter: nozzle })), ...more })}\n# MD5 checksum 00\n`);
const MISSING = at('missing.exe');
let app;

/** A brand called Acme: a square bed that starts at 10,20, a round one, and one with no filaments of its own. */
function madeUp() {
  put('orca/orca-slicer.exe', '');
  put('orca/resources/profiles/Packed.opc', '');      // only its presence matters: it marks version 2.5 or later
  put('orca/resources/profiles/Acme.json', {});
  put('orca/resources/profiles/OrcaFilamentLibrary.json', {});
  const preset = (vendor, kind, name, data) => put(`orca/resources/profiles/${vendor}/${kind}/${name}.json`, { name, instantiation: 'true', ...data });
  const circle = Array.from({ length: 36 }, (_, i) => `${100 * Math.cos((i * Math.PI) / 18)}x${100 * Math.sin((i * Math.PI) / 18)}`);
  preset('Acme', 'machine', 'base', { instantiation: 'false', printable_height: '180', printer_variant: '0.4' });
  for (const nozzle of ['0.4', '0.6']) preset('Acme', 'machine', `Acme One ${nozzle} nozzle`, { inherits: 'base', printer_model: 'Acme One', printer_variant: nozzle, printable_area: ['10x20', '210x20', '210x220', '10x220'], default_print_profile: 'Fine', default_filament_profile: ['Acme PLA'] });
  preset('Acme', 'machine', 'Acme One+ 0.4 nozzle', { inherits: 'base', printer_model: 'Acme One+', printable_area: ['0x0', '300x0', '300x300', '0x300'] });
  preset('Acme', 'machine', 'Acme Round 0.4 nozzle', { inherits: 'base', printer_model: 'Acme Round', printable_area: circle });
  const all = ['Acme One 0.4 nozzle', 'Acme One 0.6 nozzle', 'Acme One+ 0.4 nozzle', 'Acme Round 0.4 nozzle'];
  preset('Acme', 'process', 'Fine', { layer_height: '0.12', compatible_printers: all });
  preset('Acme', 'process', 'Standard', { layer_height: '0.2', compatible_printers: all });
  preset('Acme', 'filament', 'Acme PLA', { filament_type: ['PLA'], filament_vendor: ['Acme'], compatible_printers: all.slice(0, 2) });
  preset('Acme', 'filament', 'Generic PETG @Acme', { filament_type: ['PETG'], filament_vendor: ['Generic'], compatible_printers: all.slice(0, 2) });
  for (const type of ['PLA', 'PETG']) preset('OrcaFilamentLibrary', 'filament', `Generic ${type} @System`, { filament_type: [type], filament_vendor: ['Generic'], compatible_printers: [] });
}

before(async () => {
  madeUp();
  setUp('data', [['Acme', 'Acme One'], ['Acme', 'Acme One+'], ['Acme', 'Acme Round']]);
  put('bambu/bambu-studio.exe', '');
  process.env.COPILOT_HOME = at('home');
  app = await startServer({ designs: at('designs') });
});
beforeEach(() => Object.assign(process.env, { BAMBU_STUDIO: MISSING, ORCA_SLICER: at('orca/orca-slicer.exe'), ORCA_SLICER_DATA: at('data'), BAMBU_STUDIO_DATA: at('bambu-data') }));
after(() => { app.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

const setup = () => app.call('GET /api/setup');

test('uses the slicer that is installed, and remembers a choice when both are', async () => {
  assert.equal((await setup()).slicer.name, 'OrcaSlicer');
  process.env.BAMBU_STUDIO = at('bambu/bambu-studio.exe');
  assert.equal((await setup()).slicer.name, 'Bambu Studio');
  await app.call('PUT /api/slicer', { slicer: 'orca' });
  const later = await startServer({ designs: at('elsewhere') });     // another project, after a restart
  assert.equal((await later.call('GET /api/setup')).slicer.name, 'OrcaSlicer');
  later.close();
  process.env.ORCA_SLICER = MISSING;                                 // the favourite was removed
  assert.equal((await setup()).slicer.name, 'Bambu Studio');
  await assert.rejects(app.call('PUT /api/slicer', { slicer: 'orca' }), /isn't installed/);
});

test('says what is missing instead of failing later', async () => {
  process.env.ORCA_SLICER = MISSING;
  const none = await setup();
  assert.deepEqual([none.slicer, none.slicers, none.printers[0].name], [null, [], 'Medium printer']);

  process.env.ORCA_SLICER = at('orca/orca-slicer.exe');
  process.env.ORCA_SLICER_DATA = at('new-user');
  assert.match((await setup()).slicer.problem, /add your printer/);

  process.env.ORCA_SLICER_DATA = at('data');
  fs.renameSync(at('orca/resources/profiles/Packed.opc'), at('Packed.opc'));
  assert.match((await setup()).slicer.problem, /version 2\.5 or later/);
  fs.renameSync(at('Packed.opc'), at('orca/resources/profiles/Packed.opc'));
});

test('lists only the printers set up in OrcaSlicer, whatever shape their bed is', async () => {
  const { printers, slicer } = await setup();
  assert.equal(slicer.problem, null);
  const [one, plus, round] = printers;
  assert.deepEqual(printers.map((p) => [p.name, p.machine, p.id]), [['Acme One', 'Acme One 0.4 nozzle', 'acmeone'], ['Acme One+', 'Acme One+ 0.4 nozzle', 'acmeoneplus'], ['Acme Round', 'Acme Round 0.4 nozzle', 'acmeround']]);
  assert.deepEqual([one.bed, one.origin, one.reach], [[200, 200, 180], [10, 20], 200]);
  assert.deepEqual([one.process, one.filament], ['Fine', 'Acme PLA']);
  assert.deepEqual([plus.process, plus.filament], ['Standard', 'Generic PLA @System']);   // it names no defaults
  assert.equal(Math.round(round.round), 200);
  assert.ok(Math.hypot(...round.origin) <= 100.01, 'the usable square stays inside the circle');

  // The checks have to use the chosen printer's bed, not a generic one.
  put('designs/wide/design.py', 'from kit import *\nPARAMS = []\ndef build(p):\n    return Design(parts=[Part("a", "A", box(0, 0, 0, 260, 10, 10))])\n');
  for (const [printer, level] of real.freecad ? [['acmeoneplus', 'pass'], ['acmeone', 'fail']] : []) {
    await app.call('PUT /api/designs/:id/print', 'wide', { printer });
    const checks = await app.call('POST /api/designs/:id/check', 'wide', {});
    assert.equal(checks.find((c) => c.title === 'Fits the printer').level, level, printer);
  }

  setUp('coarse', [['Acme', 'Acme One', '0.6']]);
  process.env.ORCA_SLICER_DATA = at('coarse');
  const [only, ...others] = (await setup()).printers;
  assert.deepEqual([only.machine, only.nozzle, others.length], ['Acme One 0.6 nozzle', '0.6', 0]);
});

test("offers the user's own presets, and fills gaps with generic filaments", async () => {
  put('mine/user/default/machine/Tuned.json', { name: 'Tuned', from: 'User', inherits: 'Acme One 0.4 nozzle' });
  put('mine/user/default/filament/My blue.json', { name: 'My blue', from: 'User', inherits: 'Acme PLA' });
  setUp('mine', [['Acme', 'Acme One']], { presets: { machine: 'Tuned' } });
  process.env.ORCA_SLICER_DATA = at('mine');
  const { printers } = await setup();
  assert.deepEqual(printers.map((p) => [p.name, p.current]), [['Tuned', true], ['Acme One', false]]);

  put('designs/d/design.py', 'from kit import *\nPARAMS = []\ndef build(p):\n    return Design(parts=[Part("a", "A", box(0, 0, 0, 10, 10, 10))])\n');
  const { filaments, standard } = await app.call('GET /api/designs/:id/filaments', 'd');
  assert.equal(standard, 'Acme PLA');
  assert.deepEqual(filaments.map((f) => [f.name, f.group]), [['Acme PLA', 'stock'], ['Generic PETG @Acme', 'stock'], ['Generic PLA @System', 'stock'], ['My blue', 'mine']]);
});

test("reads every brand OrcaSlicer ships, and refuses a layout it doesn't know", orca, async () => {
  const packs = fs.readdirSync(real.orca.resources).filter((f) => f.endsWith('.opc'));
  for (const file of packs) {
    const { machine, process: prints, filament } = await readPack(path.join(real.orca.resources, file));
    for (const p of [...machine.values(), ...prints.values(), ...filament.values()]) assert.ok(p.name && ['true', 'false', ''].includes(p.instantiation), `${file}: ${p.name}`);
  }
  const bytes = fs.readFileSync(path.join(real.orca.resources, 'Creality.opc'));
  bytes.writeUInt32LE(99, 20);
  fs.writeFileSync(at('newer.opc'), bytes);
  await assert.rejects(readPack(at('newer.opc')), /newer version/);
});

// Different tower sizes, one turned a quarter by its own profile, a bed that starts off zero, and a round bed centred on zero.
test('OrcaSlicer slices for other brands, apart and together', orca, async () => {
  Object.assign(process.env, { ORCA_SLICER: real.orca.exe, ORCA_SLICER_DATA: at('brands') });
  setUp('brands', [['Creality', 'Creality K1'], ['Snapmaker', 'Snapmaker A250'], ['Snapmaker', 'Snapmaker U1'], ['FLSun', 'FLSun Q5']]);
  put('designs/two/design.py', `from kit import *
PARAMS = []
def build(p):
    return Design(parts=[Part("a", "Plate", box(0, 0, 0, 40, 30, 2), "#ff0000"), Part("b", "Post", box(50, 0, 0, 80, 20, 4), "#0000ff")])
`);
  const { printers } = await setup();
  assert.equal(printers.length, 4);
  for (const { id, name } of printers) {
    await app.call('PUT /api/designs/:id/print', 'two', { printer: id, plates: 'color', filaments: { '*': 'Deleted since' } });
    const { chosen, other, slicer } = await app.call('POST /api/designs/:id/slice', 'two', {});
    assert.equal(slicer, 'OrcaSlicer');
    assert.deepEqual([chosen.plates.length, chosen.changes, other?.plates.length], [2, 0, 1], name);
    assert.ok(chosen.seconds > 60 && chosen.grams > 1 && chosen.plates.every((p) => p.layers > 5), name);
    assert.ok(other.changes > 0 && other.seconds > chosen.seconds, name);
  }
  const { file } = await app.call('POST /api/designs/:id/open', 'two', { dryRun: true });
  assert.ok(fs.statSync(file).size > 1000);
});

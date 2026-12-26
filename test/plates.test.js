// How parts are laid out on print plates. Needs FreeCAD; the last test also needs Bambu Studio.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startServer } from '../extensions/3d-builder/server.js';
import { findTools } from '../extensions/3d-builder/tools.js';

const tools = findTools();
const cad = { skip: tools.freecad ? false : 'FreeCAD is not installed' };
const bambu = { skip: tools.freecad && tools.bambu ? false : 'FreeCAD or Bambu Studio is not installed' };
let app, folder, printers;

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), '3db-plates-'));
  process.env.COPILOT_HOME = path.join(folder, '.home');   // not the user's own slicer choice
  app = await startServer({ designs: folder });
  ({ printers } = await app.call('GET /api/setup'));
});
after(() => {
  app.close();
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** A design of flat slabs, each [width, depth, color]. */
async function slabs(id, list, print) {
  const rows = list.map(([w, d, color]) => `(${w}, ${d}, "${color}")`).join(', ');
  fs.mkdirSync(path.join(folder, id));
  fs.writeFileSync(path.join(folder, id, 'design.py'), `from kit import *
PARAMS = []
def build(p):
    parts, x = [], 0
    for i, (w, d, color) in enumerate([${rows}]):
        parts.append(Part(f"s{i}", f"Slab {i}", box(x, 0, 0, x + w, d, 2), color))
        x += w + 5
    return Design(parts=parts)
`);
  await app.call('PUT /api/designs/:id/print', id, print);
  return (await app.call('POST /api/designs/:id/layout', id, {})).layout;
}
const RED = '#ff0000', BLUE = '#0000ff';

test('parts sharing a plate stay apart, on the bed and off the no-print corner', cad, async () => {
  for (const printer of printers.filter((p) => ['p1p', 'a1', 'medium'].includes(p.id))) {
    const [bw, bd] = printer.bed, sizes = [[bw * 0.43, bd * 0.9, RED], [bw * 0.5, bd * 0.39, RED], [30, 60, RED], [50, 20, RED]];
    const layout = await slabs(`fit-${printer.id}`, sizes, { printer: printer.id });
    assert.equal(layout.flat().length, 4);
    for (const plate of layout) {
      const rects = plate.map(({ id, x, y, turned }) => {
        const [w, d] = sizes[id.slice(1)];
        return [x, y, x + (turned ? d : w), y + (turned ? w : d)];
      });
      const apart = (a, b) => a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1];
      rects.forEach((r, i) => {
        assert.ok(r[0] >= 0 && r[1] >= 0 && r[2] <= bw && r[3] <= bd, `${printer.id}: ${plate[i].id} is off the bed`);
        for (const other of [...rects.slice(i + 1), ...(printer.avoid || [])]) assert.ok(apart(r, other), `${printer.id}: ${plate[i].id} overlaps something`);
      });
    }
  }
});

test('a plate only makes room for a purge tower when it mixes colors', cad, async () => {
  const printer = printers.find((p) => !p.avoid?.length);
  const quarter = (Math.min(...printer.bed.slice(0, 2)) - 23) / 2;
  const layout = await slabs('quarters', [...Array(4).fill([quarter, quarter, RED]), [quarter * 1.9, quarter * 1.9, BLUE]], { printer: printer.id, plates: 'one' });
  assert.deepEqual(layout.map((p) => p.length).sort(), [1, 4]);   // four red slabs fill a bed, corner included
});

test('a remembered design is rebuilt as soon as its file, sizes or edits change', cad, async () => {
  const design = (width) => `from kit import *
PARAMS = [Param("d", "Depth", 40, 10, 100)]
def build(p):
    return Design(parts=[Part("a", "A", box(0, 0, 0, ${width}, p["d"], 10), "${RED}")])
`;
  const file = path.join(folder, 'changing', 'design.py');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, design(60));
  const [width, depth] = [printers[0].bed[0], printers[0].bed[1]];
  const corner = async () => { const [[a]] = (await app.call('POST /api/designs/:id/layout', 'changing', {})).layout; return [a.x, a.y]; };
  assert.deepEqual(await corner(), [(width - 60) / 2, (depth - 40) / 2]);
  fs.writeFileSync(file, design(80));
  assert.deepEqual(await corner(), [(width - 80) / 2, (depth - 40) / 2]);
  await app.call('PUT /api/designs/:id/values', 'changing', { values: { d: 50 } });
  assert.deepEqual(await corner(), [(width - 80) / 2, (depth - 50) / 2]);
  await app.call('PUT /api/designs/:id/edits', 'changing', { edits: [{ op: 'push', part: 'a', point: [80, 25, 5], normal: [1, 0, 0], distance: 20 }] });
  assert.deepEqual(await corner(), [(width - 100) / 2, (depth - 50) / 2]);
});

test('exporting twice gives the same files', cad, async () => {
  await slabs('repeat', [[112, 230, RED], [230, 100, RED]], {});
  const stl = async () => (await app.call('POST /api/designs/:id/export', 'repeat', { formats: ['3mf', 'stl'] })).files.filter((f) => f.name.endsWith('.stl')).map((f) => fs.readFileSync(f.path, 'base64'));
  assert.deepEqual(await stl(), await stl());
});

test('Bambu Studio slices plates with turned parts and with a purge tower', bambu, async () => {
  const turned = await slabs('turned', [[112, 230, RED], [230, 100, RED]], { printer: 'p1p' });
  assert.ok(turned.length === 1 && turned[0].some((i) => i.turned));
  assert.equal((await app.call('POST /api/designs/:id/slice', 'turned', {})).chosen.plates.length, 1);

  const mixed = await slabs('mixed', [[150, 230, RED], [40, 150, BLUE]], { printer: 'p1p', plates: 'one' });
  assert.equal(mixed.length, 1);
  assert.ok((await app.call('POST /api/designs/:id/slice', 'mixed', {})).chosen.changes > 0);
});

test('a warning from Bambu Studio comes back with the estimate', bambu, async () => {
  const id = 'floating', dir = path.join(folder, id);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'design.py'), `from kit import *
PARAMS = []
def build(p):
    return Design(parts=[Part("hook", "Hook", fuse(box(0, 0, 0, 6, 6, 40), box(0, 5, 34, 6, 20, 40), box(0, 16, 20, 6, 20, 35)))])
`);
  const { chosen } = await app.call('POST /api/designs/:id/slice', id, {});
  assert.match(chosen.plates[0].warning, /object Hook has floating/);   // by its name, not its file's
});

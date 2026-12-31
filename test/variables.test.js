// FreeCAD files whose variables are a design's sizes: what converts, and that nothing wrong is ever handed over. Needs FreeCAD.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startServer } from '../extensions/3d-builder/server.js';
import { findTools } from '../extensions/3d-builder/tools.js';

const { freecad } = findTools(), cad = { skip: freecad ? false : 'FreeCAD is not installed' };
let app, folder;

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), '3db-variables-'));
  process.env.COPILOT_HOME = path.join(folder, '.home');
  app = await startServer({ designs: folder });
});
after(() => { app.close(); fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

const make = (id, params, body, more = {}) => {
  fs.mkdirSync(path.join(folder, id));
  fs.writeFileSync(path.join(folder, id, 'design.py'), `import math\nimport Part as P\nfrom kit import *\n\nPARAMS = [${params}]\n\n${body}\n`);
  for (const [name, data] of Object.entries(more)) fs.writeFileSync(path.join(folder, id, name), JSON.stringify(data));
};
const file = (id) => path.join(folder, id, 'exports', `${id}.FCStd`);
const save = async (id) => (await app.call('POST /api/designs/:id/export', id, { formats: ['fcstd'] })).variables;
/** Expects no file, and gives what the user and Copilot are told. */
async function refused(id) {
  const e = await save(id).then(() => assert.fail(`${id} was saved`), (err) => err);
  assert.equal(e.status, 422, e.stack);
  assert.equal(fs.existsSync(file(id)), false);
  return e;
}
/** Open a file in plain FreeCAD, with none of 3D Builder's code, and run some Python on it. Returns the lines it prints. */
const inFreecad = (id, code) => execFileSync(freecad, ['-c', `import sys, FreeCAD, Part\ndoc = FreeCAD.openDocument(sys.argv[1], hidden=True)\n${code}`, file(id)], { encoding: 'utf8', env: { ...process.env, PYTHONUTF8: '1' } }).trim().split(/\r?\n/);

for (const [example, tried, left] of [['hinged-box', 23, []], ['wall-hooks', 15, ['Number of hooks']]]) test(`${example} works in FreeCAD at every size`, cad, async () => {
  const { id } = await app.call('POST /api/designs', { example, name: example });
  const made = await save(id);
  assert.deepEqual([made.tried, made.fixed.map((f) => f.label), made.skipped], [tried, left, []]);
});

test('a file starts at the sizes as they are now, needs no add-on, and shows every part', cad, async () => {
  make('stand', 'Param("l", "Length", 40, 20, 80), Param("lean", "Lean", 10, -20, 30, 1, unit="°"), Param("shift", "Shift", 0, -5, 5)', `def build(p):
    base = rounded_box(p["l"], 30, 5, 4)
    post = box(-4, -4, 0, 4, 4, p["l"]).rotated(V(0, 0, 2), V(1, 0, 0), p["lean"]).translated(V(p["shift"], 0, 0))
    return Design(parts=[Part("base", "Base", base), Part("post", "Post", post), Part("twin", "Twin", post.translated(V(60, 0, 0)))])`, { 'params.json': { l: 50 } });
  assert.equal((await save('stand')).tried, 9);
  const [sizes, kinds, shown, volume] = inFreecad('stand', `
print(doc.Sizes.size_l.Value, doc.Sizes.lean.Value, doc.Sizes.shift.Value)          # FreeCAD can't read l in a formula
print(sorted({o.TypeId for o in doc.Objects if "Python" in o.TypeId or getattr(o, "Proxy", None)}))
print([(o.Label, o.TypeId == "App::Link", o.Visibility) for o in doc.Parts.Group])     # links are hidden when such a file is opened
doc.Sizes.size_l = 60; doc.recompute(); print(round(Part.getShape(doc.Parts.Group[1]).Volume))`);
  assert.equal(sizes, '50.0 10.0 0.0');
  assert.equal(kinds, '[]');
  assert.equal(shown, "[('Base', False, True), ('Post', False, True), ('Twin', False, True)]");
  assert.equal(volume, '3840');
});

test('faces are merged only where the design does it, whatever FreeCAD is set to do', cad, async () => {
  make('merging', 'Param("w", "Width", 20, 10, 60)', `def build(p):
    two = P.makeBox(p["w"], 10, 10).fuse(P.makeBox(p["w"], 10, 10, V(p["w"], 0, 0)))
    return Design(parts=[Part("a", "Two", two), Part("b", "One", two.translated(V(0, 50, 0)).removeSplitter())])`);
  await save('merging');
  assert.deepEqual(inFreecad('merging', 'print([len(Part.getShape(o).Faces) for o in doc.Parts.Group])'), ['[10, 6]']);
});

test('outlines, curves, turned shapes and tubes follow their sizes', cad, async () => {
  make('shapes', 'Param("w", "Width", 40, 30, 70), Param("h", "Height", 60, 40, 90), Param("r", "Radius", 5, 3, 7), Param("turn", "Turn", 270, 90, 350, 10, unit="°")', `def arch(p):
    w = p["w"]
    a, b, c, d = V(-w / 2, 0, 0), V(w / 2, 0, 0), V(w / 2, 20, 0), V(-w / 2, 20, 0)
    top, side = P.Arc(c, V(0, 20 + p["r"], 0), d).toShape(), P.Arc(b, V(w / 2 + 4, 10, 0), c).toShape()
    return P.Face(P.Wire([P.makeLine(a, b), side, top, P.makeLine(d, a)])).extrude(V(0, 0, 8))
def ring(p):
    wires = [P.Wire(P.makeCircle(q, V(100, 0, 0))) for q in (p["w"] / 2, p["r"])]
    return P.makeFace(wires, "Part::FaceMakerBullseye").extrude(V(0, 0, 6))
def cup(p):
    pts = [V(p["w"] / 2 - 3, 0, 0), V(p["w"] / 2, 0, 0), V(p["w"] / 2, 0, p["h"]), V(p["w"] / 2 - 3, 0, p["h"] - 5)]
    return P.Face(P.makePolygon(pts + pts[:1])).revolve(V(0, 0, 0), V(0, 0, 1), p["turn"]).translated(V(0, 100, 0))
def band(p):
    low, high = [[V(x * p["w"] / 40, z * p["h"] / 60 + t, 0) for x, z in ((0, 0), (8, 9), (17, 15), (27, 18), (38, 22), (48, 30), (57, 36), (66, 38), (76, 37))] for t in (0, p["r"])]
    a, b = P.BSplineCurve(), P.BSplineCurve()
    a.buildFromPoles(low)
    b.buildFromPoles(high)
    return P.Face(P.Wire([a.toShape(), P.makeLine(low[-1], high[-1]), b.toShape(), P.makeLine(high[0], low[0])])).extrude(V(0, 0, 5)).translated(V(100, 100, 0))
def wave(p):
    top = P.BSplineCurve()
    pts = [V(x, y + p["h"], 0) for x, y in ((0, 0), (10, 6), (22, 2), (35, 9), (50, 0))]
    top.interpolate(pts)
    a, b = V(0, 0, 0), V(50, 0, 0)
    return P.Face(P.Wire([P.makeLine(a, b), P.makeLine(b, pts[-1]), top.toShape(), P.makeLine(pts[0], a)])).extrude(V(0, 0, 5)).translated(V(200, 0, 0))
def handle(p):
    way = [(0, 0), (p["w"], 0), (p["w"], 15), (p["w"], p["h"] / 2), (p["w"], p["h"] - 10), (p["w"], p["h"]), (0, p["h"] + 15)]
    at, d = along([(0, a, b) for a, b in way], 0.5)
    return [tube([(0, a, b) for a, b in way], p["r"], 3).translated(V(0, 200, 0)), tube([(a, b, 0) for a, b in way], p["r"]).translated(V(100, 200, 0)),
            P.makeCone(3, 1, 8, at, d.cross(V(1, 0, 0))), tube([(20 * math.cos(i), 20 * math.sin(i), i * 9) for i in range(6)], 4, 2).translated(V(0, 300, 0))]
def build(p):
    return Design(parts=[Part(f"p{i}", f"Part {i}", s) for i, s in enumerate([arch(p), ring(p), cup(p), band(p), wave(p), *handle(p), P.makeSphere(p["r"], V(-60, 0, 0)), P.makeTorus(p["w"] / 2, p["r"], V(-100, 100, 0), V(0, 0, 1))])])`);
  const made = await save('shapes');
  assert.deepEqual([made.tried, made.skipped], [11, []]);
  // Every sketch has to end up where its own dimensions say, whatever it was before.
  const [wrong] = inFreecad('shapes', `import random
random.seed(1); wrong = 0; sketches = [o for o in doc.Objects if o.TypeId == "Sketcher::SketchObject"]
for i in range(60):
    doc.Sizes.w, doc.Sizes.size_h, doc.Sizes.r = random.choice((30, 70)), random.choice((40, 90)), random.choice((3, 7)); doc.recompute([doc.Sizes, doc.Calc, *sketches])
    for s in sketches:
        for c in s.Constraints:
            if c.Type in ("DistanceX", "DistanceY"):
                p = s.getPoint(c.Second, c.SecondPos); wrong += abs((p.x if c.Type == "DistanceX" else p.y) - c.Value) > 1e-3
print(wrong)`);
  assert.equal(wrong, '0');
});

test('rounding that can shrink to nothing works from either end', cad, async () => {
  for (const [id, now] of [['rounded', 4], ['square', 0]]) {
    make(id, `Param("corner", "Corner", ${now}, 0, 10, 0.5), Param("w", "Width", 40, 25, 80)`, `def build(p):
    return Design(parts=[Part("a", "Tray", cut(rounded_box(p["w"], 30, 12, p["corner"]), rounded_box(p["w"] - 6, 24, 20, p["corner"] - 3, 3)))])`);
    const { fixed, skipped } = await save(id);
    assert.deepEqual([fixed, skipped], [[], []]);
  }
});

test('hand edits are part of the file, and one that can\'t be says so', cad, async () => {
  const top = { part: 'a', point: [5, 0, 8], normal: [0, 0, 1] }, body = 'def build(p):\n    return Design(parts=[Part("a", "Plate", rounded_box(p["w"], 30, 8, 4))])', width = 'Param("w", "Width", 40, 30, 80)';
  make('edited', width, body, { 'edits.json': [{ op: 'hole', diameter: 5, ...top }, { op: 'pocket', width: 4, length: 6, depth: 2, ...top, point: [-8, 6, 8] }, { op: 'round', size: 1, ...top }] });
  assert.equal((await save('edited')).tried, 3);
  make('pulled', width, body, { 'edits.json': [{ op: 'push', distance: 3, ...top }] });
  assert.match((await refused('pulled')).detail, /Plate: a face pulled or pushed by hand, in hand edit 1/);
});

test('every part that can\'t be converted is reported, with where to look', cad, async () => {
  make('gaps', 'Param("w", "Width", 20, 10, 60)', `def shell(p):
    return box(0, 0, 0, p["w"], 20, 20).makeThickness([], -2, 0.01)
def screw(p):
    return fuse(cyl((0, 0, 0), (0, 0, 1), 4, p["w"]), P.makeHelix(2, p["w"], 4))
def build(p):
    return Design(parts=[Part("a", "Shell", shell(p)), Part("b", "Screw", screw(p)), Part("c", "Fine", box(0, 0, 0, p["w"], 5, 5))])`);
  const { message, detail } = await refused('gaps');
  assert.match(message, /^Shell and Screw are made in a way that 3D Builder can't write/);
  assert.match(detail, /Shell: Shape\.makeThickness, in shell\(\) at line 8 of design\.py/);
  assert.match(detail, /Screw: Part\.makeHelix, in screw\(\) at line 10 of design\.py/);
  assert.doesNotMatch(detail, /Fine/);
});

test('a choice that goes the other way at some size is caught, and named', cad, async () => {
  make('flips', 'Param("w", "Width", 20, 10, 60), Param("tall", "Height", 20, 10, 40)', `def rib(p):
    b = box(0, 0, 0, p["w"], 20, p["tall"])
    if p["w"] > 40:
        b = b.cut(box(5, 5, -1, 15, 15, 100))
    return b
def build(p):
    return Design(parts=[Part("a", "Rib", rib(p))])`);
  const { message, detail } = await refused('flips');
  assert.match(message, /didn't match this design with Width at 60 mm/);
  assert.match(detail, /volume 24000\.0 mm³ instead of 22000\.0.*rib\(\) line 9 decides by a size/);
});

test('a count stays as it is, even when it comes from several sizes', cad, async () => {
  make('fins', 'Param("w", "Width", 60, 30, 100), Param("gap", "Spacing", 10, 5, 20), Param("tall", "Height", 20, 10, 40)', `def build(p):
    n = int(p["w"] / p["gap"])
    return Design(parts=[Part("a", "Heat sink", fuse(box(0, 0, 0, p["w"], 30, 3), *[box(i * p["gap"], 0, 2, i * p["gap"] + 2, 30, p["tall"]) for i in range(n)]))])`);
  assert.deepEqual((await save('fins')).fixed, [{ label: 'Width', why: 'count' }, { label: 'Spacing', why: 'count' }]);
});

test('sculpted designs, imported shapes and ones without sizes get a plain answer', cad, async () => {
  make('sculpted', 'Param("w", "Width", 20, 10, 60)', `def build(p):
    while True:
        pass
    s = P.Shape()
    s.makeShapeFromMesh([], 0.1)`);
  assert.match((await refused('sculpted')).message, /sculpted rather than drawn from sizes/, 'told from its code, without running it');
  make('plain', '', 'def build(p):\n    return Design(parts=[Part("a", "Cube", box(0, 0, 0, 5, 5, 5))])');
  assert.match((await refused('plain')).message, /no sizes that could be changed/);
  make('preview', 'Param("w", "Width", 20, 10, 60), Param("show", "Show phone (1 = yes)", 1, 0, 1, 1, unit="")', `def build(p):
    parts = [Part("a", "Stand", box(0, 0, 0, p["w"], 20, 5))]
    if p["show"]:
        parts.append(Part("b", "Phone", load_step("source/phone.step")[0][1], make="buy"))
    return Design(parts=parts)`);
  assert.match((await refused('preview')).message, /^Phone can't be changed by size\. Turn off "Show phone \(1 = yes\)"/);
  await app.call('PUT /api/designs/:id/values', 'preview', { values: { show: 0 } });
  assert.deepEqual((await save('preview')).fixed, [{ label: 'Show phone (1 = yes)', why: 'switch' }]);
});

test('a size that could not be tried for lack of memory is never passed over', cad, async () => {
  make('starved', 'Param("w", "Width", 20, 10, 60)', `import sys
def build(p):
    if "variables" not in sys.modules and p["w"] > 50:      # so only when the file is tried
        raise MemoryError("Not enough memory available")
    return Design(parts=[Part("a", "Block", box(0, 0, 0, p["w"], 20, 5))])`);
  await assert.rejects(save('starved'), (e) => e.status === 507 && /^This PC ran out of memory/.test(e.message));
  assert.equal(fs.existsSync(file('starved')), false);
});

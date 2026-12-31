// Blender files: that they're set up properly, and which program a design is said to suit. Needs FreeCAD and Blender 5.2 or later.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Worker, startServer } from '../extensions/3d-builder/server.js';
import { findTools } from '../extensions/3d-builder/tools.js';

const { freecad, blender } = findTools(), cad = { skip: freecad ? false : 'FreeCAD is not installed' };
const both = { skip: freecad && blender ? false : 'FreeCAD or Blender 5.2 is not installed' };
const SCRIPTS = path.join(import.meta.dirname, '..', 'extensions', '3d-builder', 'blender');
let app, folder;

before(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), '3db-blend-test-'));
  process.env.COPILOT_HOME = path.join(folder, '.home');
  app = await startServer({ designs: folder });
});
after(() => { app.close(); fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

const make = (id, source) => { fs.mkdirSync(path.join(folder, id, 'source'), { recursive: true }); fs.writeFileSync(path.join(folder, id, 'design.py'), source); };
const save = async (id) => (await app.call('POST /api/designs/:id/export', id, { formats: ['blend'] })).blend;
const suits = async (id) => (await app.call('GET /api/designs/:id/model', id, undefined, new URLSearchParams())).suits;
const run = (...args) => execFileSync(blender, ['-b', '--factory-startup', '--python-exit-code', '1', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** Open a file in Blender and run some Python there. Returns the lines it says. */
function inBlender(file, code) {
  const script = path.join(folder, 'look.py');
  fs.writeFileSync(script, `import bpy, math\nfrom mathutils import Vector\nD = bpy.data\ndef say(*q): print("SAY", *q)\ndef box(scene, name):
    bpy.context.window.scene = D.scenes[scene]
    bpy.context.view_layer.update()
    seen = D.objects[name].evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = seen.to_mesh()
    pts = [seen.matrix_world @ v.co for v in mesh.vertices]
    return [round(f(p[i] for p in pts) + 1e-3, 1) for i in range(3) for f in (min, max)]\n${code}`);
  return run(file, '-P', script).split(/\r?\n/).filter((l) => l.startsWith('SAY ')).map((l) => l.slice(4));
}

// A bumpy ball made of facets, at any fineness, on a drawn plinth.
const sculpture = `import math
import Mesh
import Part as P
from kit import *
PARAMS = [Param("hole", "Hole", 0, 0, 5)]
def ball(n):
    r = lambda a, b: 20 + 1.5 * math.sin(3 * a) * math.sin(b) ** 2
    at = lambda i, j: V(*[r(2 * math.pi * i / n, math.pi * j / n) * q for q in (math.sin(math.pi * j / n) * math.cos(2 * math.pi * i / n), math.sin(math.pi * j / n) * math.sin(2 * math.pi * i / n), math.cos(math.pi * j / n))]) + V(0, 0, 25)
    top, end, tris = V(0, 0, 45), V(0, 0, 5), []
    for i in range(n):
        k = (i + 1) % n
        tris += [(top, at(i, 1), at(k, 1)), (end, at(k, n - 1), at(i, n - 1))]
        for j in range(1, n - 1):
            tris += [(at(i, j), at(i, j + 1), at(k, j + 1)), (at(i, j), at(k, j + 1), at(k, j))]
    return tris
def build(p):
    skin = P.makeShell([P.Face(P.makePolygon([*t, t[0]])) for t in ball(24)])
    body = P.makeSolid(skin)
    if body.Volume < 0:
        body.reverse()
    if p["hole"]:
        body = body.cut(cyl((0, 0, 25), (1, 0, 0), p["hole"], 60))
    return Design(parts=[Part("ball", "Bumpy ball", body, "#aa3311"), Part("foot", "Foot", box(-15, -15, 0, 15, 15, 5))])
`;

test('a design is judged by its finished shape, part by part', cad, async () => {
  const { id } = await app.call('POST /api/designs', { example: 'hinged-box', name: 'Drawn' });
  assert.equal((await suits(id)).app, 'freecad');
  make('carved', sculpture);
  assert.deepEqual(await suits('carved'), { app: 'blender', why: 'Bumpy ball is sculpted, so Blender suits this design best.' });
  make('bought', sculpture.replace('body, "#aa3311"', 'body, "#aa3311", make="buy"'));
  assert.equal((await suits('bought')).app, 'freecad', 'what isn\'t printed doesn\'t count');
});

test('a hinged box opens in Blender with a working hinge, and a print layout that follows it', both, async () => {
  const { id } = await app.call('POST /api/designs', { example: 'hinged-box', name: 'Box' });
  assert.equal((await save(id)).parts, 3);
  const [units, groups, shut, open, past, bed, edited, gpu] = inBlender(path.join(folder, id, 'exports', `${id}.blend`), `
say([(s.name, s.unit_settings.length_unit, round(s.unit_settings.scale_length, 4)) for s in D.scenes])
say(sorted(c.name for c in D.collections))
hinge = next(o for o in D.objects if "joint" in o)
def turned(d):
    hinge.rotation_euler.z = math.radians(d)
    return box("Assembled", "Lid")
say(turned(0)); say(turned(90)); say(turned(250) == turned(180))
say(box("Print layout", "Lid (print)"))                       # flat on the bed, though the lid is open
D.objects["Lid"].modifiers.new("Taller", "SOLIDIFY").thickness = -2
for v in D.objects["Lid"].data.vertices: v.co.x *= 2
say(box("Print layout", "Lid (print)"))
say([s.cycles.device for s in D.scenes])`);
  assert.equal(units, "[('Assembled', 'MILLIMETERS', 0.001), ('Print layout', 'MILLIMETERS', 0.001)]");
  assert.equal(groups, "['Hinged box', 'Joints', 'Parts to print', 'Stage']");
  assert.equal(shut, '[-45.0, 45.0, -30.0, 37.5, 28.5, 44.0]');
  assert.equal(open, '[-45.0, 45.0, 30.4, 46.0, 28.5, 96.0]');
  assert.equal(past, 'True', 'it stops at 180 degrees');
  assert.equal(bed, '[100.0, 190.0, 0.0, 67.5, 0.0, 15.6]');
  const [x0, x1, , , z0] = JSON.parse(edited);
  assert.ok(x1 - x0 > 179 && z0 < -1, `an edit and a modifier both reach the print layout: ${edited}`);
  assert.equal(gpu, "['GPU', 'GPU']");
});

test('a sculpt goes over in full detail, unless the design has changed it since', both, async () => {
  make('statue', sculpture);
  fs.writeFileSync(path.join(folder, 'finer.py'), `import sys, FreeCAD, Mesh\nns = {}\nsys.path.insert(0, sys.argv[1])\nexec(open(sys.argv[2], encoding="utf-8").read(), ns)\nMesh.Mesh([tuple(q) for t in ns["ball"](72) for q in t]).write(sys.argv[3])\n`);
  execFileSync(freecad, [path.join(folder, 'finer.py'), path.join(SCRIPTS, '..', 'engine'), path.join(folder, 'statue', 'design.py'), path.join(folder, 'statue', 'source', 'ball-fine.stl')]);
  const [{ part, file, used, triangles }] = (await save('statue')).finer;
  assert.deepEqual([part, file, used, triangles], ['Bumpy ball', 'ball-fine.stl', true, 72 * 2 * 71]);
  await app.call('PUT /api/designs/:id/values', 'statue', { values: { hole: 3 } });
  const { finer: [now], faces } = await save('statue');
  assert.equal(now.used, false, 'it would have lost the hole');
  assert.ok(faces > 500 && faces < 5000, `${faces} faces`);
});

test('a file that differs from the design is caught', both, async () => {
  const worker = new Worker(), at = (name) => path.join(folder, 'tamper', name);
  make('tamper', 'from kit import *\nPARAMS = []\ndef build(p):\n    return Design(parts=[Part("a", "Block", box(0, 0, 0, 30, 20, 10))])\n');
  await worker.call('hand_over', { source: at('design.py'), values: {}, out_dir: at('') });
  worker.stop();
  run('-P', path.join(SCRIPTS, 'make.py'), '--', at(''), at('good.blend'));
  const problems = (change) => {
    fs.writeFileSync(at('change.py'), `import bpy\nblock, scene = bpy.data.objects["Block"], bpy.data.scenes["Assembled"]\n${change}\nbpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(at('bad.blend'))})\n`);
    run(at('good.blend'), '-P', at('change.py'));
    run(at('bad.blend'), '-P', path.join(SCRIPTS, 'check.py'), '--', at(''));
    return JSON.parse(fs.readFileSync(at('checked.json'), 'utf8')).problems.join('; ');
  };
  assert.equal(problems(''), '');
  assert.match(problems('block.data.vertices[0].co.x -= 1'), /Block is 1\.00 mm out/);
  assert.match(problems('block.data.polygons[0].select = True\nimport bmesh\nb = bmesh.new(); b.from_mesh(block.data); b.faces.ensure_lookup_table(); b.faces.remove(b.faces[0]); b.to_mesh(block.data)'), /Block isn't closed/);
  assert.match(problems('scene.unit_settings.length_unit = "METERS"'), /Assembled isn't in millimeters/);
  assert.match(problems('bpy.data.objects.remove(block)'), /Block is missing/);
});

test('small round parts are not refused for being made of facets', both, async () => {
  make('beads', 'import Part as P\nfrom kit import *\nPARAMS = []\ndef build(p):\n    return Design(parts=[Part("a", "Cone", cone((0, 0, 0), (0, 0, 1), 5, 0.5, 14)), Part("b", "Bead", P.makeSphere(4, V(20, 0, 4)))])\n');
  assert.equal((await save('beads')).parts, 2);
});

test('without Blender, it says what to get', cad, async () => {
  const was = process.env.BLENDER;
  process.env.BLENDER = path.join(folder, 'nowhere.exe');
  try {
    const { id } = await app.call('POST /api/designs', { example: 'wall-hooks', name: 'Hooks' });
    await assert.rejects(save(id), (e) => e.status === 424 && /Blender 5\.2 or later/.test(e.message));
  } finally { if (was === undefined) delete process.env.BLENDER; else process.env.BLENDER = was; }
});

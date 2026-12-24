// Stress tests: choose what's held and what's pushed, then see a heat map.
import { THREE, app, api, at, busy, h, num, oops, segment, slider, stage, toast } from './shared.js';
import { floats, uints } from './stage.js';

const test = { part: null, held: [], pushed: [], mode: 'held', kg: 2, direction: 'down', result: null, bend: 1 };
const DIRECTIONS = { down: [0, 0, -1], up: [0, 0, 1], left: [-1, 0, 0], right: [1, 0, 0], front: [0, -1, 0], back: [0, 1, 0] };
const COLORS = { held: '#4aa3ff', pushed: '#ff8a3c' };
const RAMP = [[0, '#2b5fd9'], [0.3, '#2fb8c6'], [0.55, '#58c447'], [0.78, '#f2cf3b'], [1, '#e0322b']].map(([t, c]) => [t, new THREE.Color(c)]);
let marks = [], heat = null, rerender = () => {};

const ramp = (t, out) => {
  const i = Math.max(1, RAMP.findIndex(([edge]) => t <= edge)), [a, ca] = RAMP[i - 1], [b, cb] = RAMP[i];
  return out.copy(ca).lerp(cb, (t - a) / (b - a));
};
const partOf = () => stage.parts.get(test.part);

export function enterStress(render) {
  rerender = render;
  const p = partOf();
  if (!p) Object.assign(test, { part: null, held: [], pushed: [] });
  else for (const kind of ['held', 'pushed']) test[kind] = test[kind].map((f) => match(p, f.point));   // faces are renumbered when sizes change
  draw();
}
export function leaveStress() {
  clearMarks();
  clearHeat();
  stage.isolate(null);
  test.result = null;
}
export function resetStress() { leaveStress(); choosePart(null); }

function choosePart(id) {
  clearHeat();
  Object.assign(test, { part: id, held: [], pushed: [], mode: 'held', result: null });
  if (id) stage.parts.get(id).node.visible = true;
}

/** The face nearest a point on a part. */
function match(p, point) {
  const { faces } = p.data.mesh, hit = p.geometry.boundsTree.closestPointToPoint(new THREE.Vector3(...point));
  const face = faces.findIndex((f) => hit.faceIndex * 3 >= f.start && hit.faceIndex * 3 < f.start + f.count);
  return { face, point, normal: faces[face].normal };
}
function clearMarks() { for (const m of marks) { m.removeFromParent(); m.geometry.dispose(); m.material.dispose(); } marks = []; }
function clearHeat() {
  if (!heat) return;
  heat.mesh.removeFromParent();
  heat.mesh.geometry.dispose();
  heat.mesh.material.dispose();
  const p = stage.parts.get(heat.part);
  if (p) { p.mesh.visible = true; p.lines.visible = true; }
  heat = null;
  stage.invalidate();
}

function draw() {
  clearMarks();
  const p = partOf();
  stage.isolate(test.part);
  if (p && !heat) for (const kind of ['held', 'pushed']) for (const f of test[kind]) {
    const info = p.data.mesh.faces[f.face], g = new THREE.BufferGeometry();
    g.setAttribute('position', p.geometry.getAttribute('position'));
    g.setIndex(new THREE.BufferAttribute(p.geometry.index.array.slice(info.start, info.start + info.count), 1));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: COLORS[kind], transparent: true, opacity: 0.75, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    m.raycast = () => {};
    m.renderOrder = 1003;
    p.node.add(m);
    marks.push(m);
  }
  stage.model.updateMatrixWorld(true);
  stage.invalidate();
}

export function clickStress(hit) {
  if (!hit) return;
  clearHeat();
  test.result = null;
  if (!test.part) { const { mode } = test; choosePart(hit.part.id); test.mode = mode; }
  const other = test.mode === 'held' ? 'pushed' : 'held';
  test[other] = test[other].filter((f) => f.face !== hit.face);
  const had = test[test.mode].length;
  test[test.mode] = test[test.mode].filter((f) => f.face !== hit.face);
  if (test[test.mode].length === had) test[test.mode].push({ face: hit.face, point: hit.local.toArray(), normal: hit.info.normal });
  draw();
  rerender();
}

/** Load a test written into the design, matching its points to faces. */
function preset(t) {
  leaveStress();
  choosePart(t.part);
  const p = partOf();
  const dir = Object.entries(DIRECTIONS).find(([, v]) => v.every((x, i) => Math.abs(x - t.direction[i]) < 1e-6))?.[0] ?? t.direction;
  Object.assign(test, { held: t.held.map((q) => match(p, q)), pushed: t.pushed.map((q) => match(p, q)), kg: t.kg, direction: dir });
  draw();
  rerender();
}

/** What still has to be chosen, in order: [what, how to do it, which mode it needs]. */
const missing = () => [
  !test.part && ['part', 'Click a face on the part you want to test.', 'held'],
  !test.held.length && ['held', 'Click the faces that stay still, such as where it is screwed down or rests.', 'held'],
  !test.pushed.length && ['pushed', 'Click the faces the weight pushes on.', 'pushed'],
  !(test.kg > 0) && ['weight', 'Enter a weight above 0 kg.', test.mode],
].filter(Boolean);

export function stressOptions() {
  const kg = h('input', { type: 'number', min: '0.01', step: 'any', value: `${test.kg}`, 'aria-label': 'Weight in kg', onchange: () => { test.kg = kg.valueAsNumber || 0; rerender(); } });
  const dir = h('select', { 'aria-label': 'Push direction', onchange: () => { test.direction = dir.value; } },
    typeof test.direction !== 'string' && h('option', { value: '', selected: true }, 'As designed'),
    [['down', 'Down'], ['up', 'Up'], ['left', 'Left'], ['right', 'Right'], ['front', 'To front'], ['back', 'To back']]
      .map(([k, t]) => h('option', { value: k, selected: k === test.direction }, t)));
  const part = h('select', { 'aria-label': 'Part to test', onchange: () => { choosePart(part.value || null); draw(); rerender(); } },
    h('option', { value: '', selected: !test.part }, 'Choose a part'),
    [...stage.parts.values()].map((p) => h('option', { value: p.id, selected: p.id === test.part }, p.data.name)));
  const [next] = missing();
  const tip = next ? next[1] : test.mode === 'held' ? 'Ready. Click more held faces, or run the test.' : 'Ready. Click more pushed faces, or run the test.';
  return [
    h('label', {}, 'Test', part),
    segment('Choosing', [['held', `Held (${test.held.length})`], ['pushed', `Pushed (${test.pushed.length})`]], test.mode, (k) => { test.mode = k; rerender(); }),
    h('label', {}, kg, 'kg'), dir,
    h('button', { class: 'primary', onclick: (e) => {
      const [need] = missing();
      if (!need) return busy(e.target, 'Working…', run);
      test.mode = need[2];
      rerender();
      toast(need[1]);
    } }, 'Run test'),
    test.result ? slider('Bend shown', 0, 1, 0.01, test.bend, (v) => (v ? `×${num(v * heat.most, 0)}` : 'none'), (v) => { test.bend = v; bend(); }) : h('span', { class: 'tip', role: 'status' }, tip),
  ];
}
async function run() {
  if (!partOf()) return;
  const direction = typeof test.direction === 'string' ? DIRECTIONS[test.direction] : test.direction;
  const ask = (f) => ({ point: f.point, normal: f.normal });
  const r = await api('POST', at('/stress'), { v: app.version, part: test.part, held: test.held.map(ask), pushed: test.pushed.map(ask), kg: test.kg, direction });
  test.result = r;
  showHeat(r);
  rerender();
}

function showHeat(r) {
  clearMarks();
  clearHeat();
  const p = stage.parts.get(r.part), nodes = floats(r.nodes), stress = floats(r.stress), disp = floats(r.disp);
  const colors = new Float32Array(nodes.length), c = new THREE.Color();
  for (let i = 0; i < stress.length; i++) ramp(Math.min(1, stress[i] / r.peak), c).toArray(colors, i * 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(nodes.slice(), 3));
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.setIndex(new THREE.BufferAttribute(uints(r.tris), 1));
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, side: THREE.DoubleSide }));
  mesh.raycast = () => {};
  mesh.castShadow = true;
  p.node.add(mesh);
  p.mesh.visible = false;
  p.lines.visible = false;
  // Exaggerate so the largest movement reads as a few percent of the part's size.
  const size = new THREE.Vector3(...p.data.bbox[1]).distanceTo(new THREE.Vector3(...p.data.bbox[0]));
  heat = { mesh, nodes, disp, part: r.part, most: Math.max(1, Math.min(5000, (size * 0.06) / Math.max(r.bend, 1e-6))) };
  test.bend = 1;
  bend();
}

function bend() {
  if (!heat) return;
  const pos = heat.mesh.geometry.getAttribute('position'), k = test.bend * heat.most;
  for (let i = 0; i < pos.array.length; i++) pos.array[i] = heat.nodes[i] + heat.disp[i] * k;
  pos.needsUpdate = true;
  heat.mesh.geometry.computeVertexNormals();
  heat.mesh.geometry.computeBoundingSphere();
  stage.model.updateMatrixWorld(true);
  stage.invalidate();
}

export function stressPanel() {
  const r = test.result, presets = app.model.tests || [];
  const verdict = r && (r.flexible ? ['warn', 'Rubbery materials stretch too much for this estimate to mean much.']
    : r.factor >= 3 ? ['pass', 'Comfortable margin for a steady load.'] : r.factor >= 1.5 ? ['warn', 'Close to the limit. Thicken it or add support.'] : ['fail', 'Likely to break or bend for good.']);
  return [h('h2', {}, 'Stress test'),
    presets.length > 0 && h('div', { class: 'stack' }, presets.map((t) => h('button', { onclick: () => { try { preset(t); } catch (e) { oops(e); } } }, `${t.name}, ${num(t.kg)} kg`))),
    r ? [h('div', { class: `check ${verdict[0]}` }, h('span', { 'aria-hidden': 'true' }, { pass: '✓', warn: '!', fail: '✕' }[verdict[0]]), h('b', {}, verdict[1])),
      h('div', { class: 'legend' }, h('i', {}), h('div', {}, h('span', {}, '0'), h('span', {}, `${num(r.peak)} MPa`))),
      h('dl', { class: 'stats' },
        h('dt', {}, 'Peak stress'), h('dd', {}, `${num(r.peak)} MPa`), h('dt', {}, `Typical ${r.material} limit`), h('dd', {}, `${r.strength} MPa`),
        h('dt', {}, 'Safety margin'), h('dd', {}, r.factor > 50 ? 'over 50×' : `${num(r.factor)}×`), h('dt', {}, 'Bends by'), h('dd', {}, r.bend < 0.01 ? 'under 0.01 mm' : mmText(r.bend))),
      h('p', {}, 'Assumes a solid part, a steady load and typical strength between layers. It ignores infill, joints, tipping and impacts, so test anything that matters for real.')]
      : [checklist(), h('p', {}, 'A test covers one part at a time, so the others fade out. To test a different one, change the part next to Test.')]];
}
function checklist() {
  const faces = (list) => `${list.length} ${list.length === 1 ? 'face' : 'faces'}`;
  const rows = [
    [!!test.part, 'Part', partOf()?.data.name ?? 'click one to start'],
    [test.held.length > 0, 'Held still', test.held.length ? faces(test.held) : 'none yet'],
    [test.pushed.length > 0, 'Pushed on', test.pushed.length ? faces(test.pushed) : 'none yet'],
    [test.kg > 0, 'Weight', test.kg > 0 ? `${num(test.kg, 2)} kg` : 'not set'],
  ];
  return h('div', {}, rows.map(([done, name, value]) => h('div', { class: `check ${done ? 'pass' : 'todo'}` },
    h('span', { role: 'img', 'aria-label': done ? 'Done' : 'Still needed' }, done ? '✓' : '○'), h('b', {}, `${name}: ${value}`))));
}
const mmText = (v) => `${num(v, 2)} mm`;

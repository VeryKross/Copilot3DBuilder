// Hand editing: click a face, give sizes, and the change is replayed on top of the design.
import { $, app, api, at, banner, fill, floatAt, h, num, oops, segment, stage } from './shared.js';

const FIELDS = {
  hole: { label: 'Hole', fields: [['diameter', 'Diameter', 5], ['depth', 'Depth (blank goes through)', '']] },
  post: { label: 'Post', fields: [['diameter', 'Diameter', 8], ['height', 'Height', 10]] },
  block: { label: 'Block', fields: [['width', 'Width', 15], ['length', 'Length', 15], ['height', 'Height', 8]] },
  pocket: { label: 'Pocket', fields: [['width', 'Width', 15], ['length', 'Length', 15], ['depth', 'Depth', 2]] },
  push: { label: 'Move face', fields: [['distance', 'Out (use minus for in)', 5]] },
  round: { label: 'Round edges', fields: [['size', 'Size', 1]] },
};
let op = 'hole', editing = null, onChange = () => {};
export const setEditHandler = (fn) => { onChange = fn; };

const describe = (e) => {
  const size = { hole: () => `${num(e.diameter)} mm hole${e.depth ? `, ${num(e.depth)} deep` : ''}`, post: () => `${num(e.diameter)} × ${num(e.height)} mm post`,
    block: () => `${num(e.width)} × ${num(e.length)} × ${num(e.height)} mm block`, pocket: () => `${num(e.width)} × ${num(e.length)} mm pocket, ${num(e.depth)} deep`,
    push: () => `Face moved ${num(Math.abs(e.distance))} mm ${e.distance > 0 ? 'out' : 'in'}`, round: () => `Edges ${e.bevel ? 'bevelled' : 'rounded'} ${num(e.size)} mm` };
  return size[e.op]();
};

/** On a design made in Blender, a face isn't something that can be moved or rounded. */
const FACES = ['push', 'round'], meshes = () => app.model?.madeIn === 'blender';
export function editOptions(rerender) {
  if (meshes() && FACES.includes(op)) op = 'hole';
  return [segment('Edit', Object.entries(FIELDS).filter(([k]) => !meshes() || !FACES.includes(k)).map(([k, f]) => [k, f.label]), op, (k) => { op = k; closeEdit(); rerender(); }),
  h('span', {}, op === 'push' ? 'Click a flat face to move it.' : op === 'round' ? 'Click a face to round its edges.' : 'Click where it should go.'),];
}

export function clickEdit(hit, x, y) {
  if (!hit) return closeEdit();
  if (hit.info.kind === 'Mesh' && !meshes()) return banner('', 'This imported mesh is too detailed to edit by hand.');
  stage.highlight(hit.part, hit.face);
  const snap = (v) => Math.round(v * 2) / 2;
  const n = hit.info.normal, p = hit.local.toArray();
  // Round the position for tidy numbers, but only along the face so it stays on the surface.
  const point = n ? p.map((v, i) => (Math.abs(n[i]) > 0.01 ? v : snap(v))) : p;
  openForm({ op, part: hit.part.id, point, normal: n }, null, x, y, hit.info.center);
}

function openForm(edit, index, x, y, center) {
  editing = { edit, index };
  const { label, fields } = FIELDS[edit.op];
  const part = app.model.parts.find((p) => p.id === edit.part);
  const input = (id, text, value) => h('label', { class: 'field' }, text, h('input', { id, type: 'number', step: 'any', value: value === '' ? '' : `${value}` }));
  const placed = !['push', 'round'].includes(edit.op);
  fill($('#edit'), h('strong', {}, `${label} on ${part?.name ?? 'a removed part'}`),
    fields.map(([k, text, standard]) => input(`e-${k}`, text, edit[k] ?? (index === null ? standard : ''))),
    edit.op === 'round' && h('label', { class: 'field' }, 'Bevel instead', h('input', { id: 'e-bevel', type: 'checkbox', checked: !!edit.bevel })),
    placed && h('div', { class: 'xyz' }, ['X', 'Y', 'Z'].map((axis, i) => input(`e-p${i}`, axis, num(edit.point[i], 2)))),
    placed && center && h('button', { type: 'button', class: 'link', onclick: () => center.forEach((v, i) => { $(`#e-p${i}`).value = num(v, 2); }) }, 'Center on this face'),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => { closeEdit(); stage.highlight(null); } }, 'Cancel'), h('button', { class: 'primary' }, index === null ? 'Add' : 'Update')));
  floatAt($('#edit'), x, y);
  $('#edit input').focus();
  $('#edit input').select();
}

export function closeEdit() { $('#edit').hidden = true; editing = null; }

async function save(edits) {
  const { model, state } = await api('PUT', at('/edits'), { edits });
  app.state = state;
  stage.highlight(null);
  onChange(model);
}

$('#edit').onsubmit = async (e) => {
  e.preventDefault();
  const { edit, index } = editing, next = { ...edit };
  for (const [k] of FIELDS[edit.op].fields) {
    const v = $(`#e-${k}`).valueAsNumber;
    if (Number.isFinite(v)) next[k] = v; else delete next[k];
  }
  if ($('#e-bevel')) next.bevel = $('#e-bevel').checked;
  if ($('#e-p0')) next.point = [0, 1, 2].map((i) => ($(`#e-p${i}`).valueAsNumber || 0));
  const edits = [...app.state.edits];
  if (index === null) edits.push(next); else edits[index] = next;
  try { await save(edits); closeEdit(); } catch (err) { oops(err); }
};

export function editsPanel() {
  const edits = app.state.edits;
  if (!edits.length || app.version) return [];
  return [h('h2', {}, 'Hand edits'), edits.map((e, i) => h('div', { class: 'comment' },
    h('div', {}, `${i + 1}. ${describe(e)}`), h('small', {}, app.model.parts.find((p) => p.id === e.part)?.name ?? 'Part removed'),
    h('div', { class: 'row' },
      h('button', { class: 'link', onclick: (ev) => openForm(e, i, ev.clientX - 320, ev.clientY) }, 'Change'),
      h('button', { class: 'link', onclick: () => save(edits.filter((_, k) => k !== i)).catch(oops) }, 'Remove')))),
  h('p', {}, 'Edits stay where you put them when sizes change.')];
}

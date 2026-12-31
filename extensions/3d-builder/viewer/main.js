import { $, THREE, api, app, at, banner, canvas, fill, floatAt, h, mm, num, oops, press, segment, slider, stage, toast, waiting, working } from './shared.js';
import { Playground } from './playground.js';
import { FINGERS, SIZES } from './hand.js';
import { Handling } from './handling.js';
import { Room } from './room.js';
import { Speaker } from './sound.js';
import { clickEdit, closeEdit, editOptions, editsPanel, setEditHandler } from './edit.js';
import { clickStress, enterStress, leaveStress, resetStress, stressOptions, stressPanel } from './stress.js';
import { buildBox, buildPanel, enterBuild, forgetBuild, leaveBuild, trying } from './build.js';
import { takePicture, tryHands } from './answer.js';
import { lifted, report, sentence, why } from './gripping.js';
import { kitChanged, sendPictures } from './publish.js';
// ---------- loading ----------

async function open(id) {
  Object.assign(app, { id, model: null, version: null, checks: null, measure: [] });
  forgetBuild();
  resetStress();
  $('#designs').textContent = `${nameOf(id)} ▾`;
  history.replaceState(null, '', `#${id}`);
  await refresh({ fit: true });
}

async function refresh({ fit = false } = {}) {
  working('Building the model…', fit ? 150 : 500);
  try {
    app.state = await api('GET', at());
    const model = await api('GET', at(`/model${app.version ? `?v=${app.version}` : ''}`));
    banner();
    show(model);
  } catch (e) {
    if (app.version) banner('bad', `v${app.version} can't be shown${isPartial(app.version) ? '. It was saved without its imported files, and it doesn\'t work with the current ones.' : `: ${e.message}`}`, goBack());
    else banner('bad', `This design has an error: ${e.message}`);
    console.error(e.message, e.trace);
    return;
  } finally { working(); if (app.state) renderVersion(); }
  if (app.version) {
    const partial = isPartial(app.version);
    banner(partial ? 'bad' : '', partial ? `v${app.version} was saved without its imported files, and they've changed since. This is v${app.version} with the current files, so it may look different.` : `Viewing v${app.version}`,
      h('button', { class: 'primary', onclick: () => restore(app.version) }, partial ? 'Restore with current files' : 'Restore this version'), goBack());
  }
  if (fit) stage.view('iso');
  await enterTab(app.tab);
}

function show(model) {
  app.printer = (app.setup.printers.find((p) => p.id === app.state.print.printer) ?? app.setup.printers[0])?.id;
  app.model = model;
  closeNote();
  app.measure = [];
  stage.highlight(null);
  leaveStress();
  forgetBuild();
  stage.setModel(model);
  if (app.active === 'stress' && model.madeIn === 'blender') setTool('look');
  else if (app.active === 'stress') enterStress(refreshStress);
  document.title = `${model.meta.title || app.id} · 3D Builder`;
  const program = model.madeIn === 'blender' ? 'Blender' : 'FreeCAD';
  Object.assign($('#made'), { hidden: false, textContent: program, title: `Made in ${program}. ${model.because || model.suits.why}` });
  runChecks();
}

let checkTimer, checkRun = 0;
function runChecks() {
  app.checks = null;
  renderChecks();
  clearTimeout(checkTimer);
  const mine = ++checkRun;
  checkTimer = setTimeout(async () => {
    try {
      const checks = await api('POST', at('/check'), { v: app.version });
      if (mine === checkRun) app.checks = checks;
    } catch (e) {
      if (mine === checkRun) app.checks = [{ level: 'fail', title: "Checks couldn't run", detail: e.message }];
    }
    if (mine === checkRun) renderChecks();
  }, 500);
}

// ---------- sizes ----------

let sending = false, queued = null;
async function setValues(values) {
  if (sending) { queued = values; return; }
  sending = true;
  working('Updating the model…', 500);
  try {
    const { model, dirty } = await api('PUT', at('/values'), { values });
    app.state.dirty = dirty;
    if (!queued) { banner(); show(model); syncSizes(); renderParts(); renderVersion(); }
  } catch (e) {
    console.error(e.trace);
    if (!queued) { banner('bad', "That size doesn't work for this shape, so nothing changed."); syncSizes(); }
  } finally {
    sending = false;
    if (queued) { const next = queued; queued = null; setValues(next); } else working();
  }
}

function currentValues() {
  const out = {};
  for (const p of app.model.params) {
    const v = $(`#p-${p.key}`).valueAsNumber;
    const value = Number.isFinite(v) ? Math.min(Math.max(v, p.min), p.max) : p.value;
    if (value !== p.default) out[p.key] = value;
  }
  return out;
}

function syncSizes() {
  for (const p of app.model.params) {
    const n = $(`#p-${p.key}`), r = $(`#r-${p.key}`);
    if (!n) return;
    if (document.activeElement !== n) n.value = num(p.value, 3);
    r.value = p.value;
  }
}

function sizesPanel() {
  const groups = Map.groupBy(app.model.params, (p) => p.group);
  const locked = !!app.version;
  return h('section', {},
    h('h2', {}, 'Sizes', !locked && h('button', { class: 'link', onclick: () => {
      for (const p of app.model.params) $(`#p-${p.key}`).value = p.default;
      setValues({});
    } }, 'Reset')),
    [...groups].map(([name, list]) => [groups.size > 1 && h('h3', {}, name), ...list.map((p) => {
      const number = h('input', { id: `p-${p.key}`, type: 'number', min: `${p.min}`, max: `${p.max}`, step: 'any', value: num(p.value, 3), disabled: locked,
        onchange: () => { number.value = Math.min(Math.max(number.valueAsNumber || p.min, p.min), p.max); range.value = number.value; setValues(currentValues()); } });
      const range = h('input', { id: `r-${p.key}`, type: 'range', min: `${p.min}`, max: `${p.max}`, step: `${p.step}`, value: `${p.value}`, disabled: locked,
        'aria-label': `${p.label} slider`, oninput: () => { number.value = range.value; setValues(currentValues()); } });
      return h('div', { class: 'param', title: p.help }, h('label', { for: `p-${p.key}` }, `${p.label} (${p.unit})`), number, range);
    })]));
}

// ---------- side panels ----------

const slot = (id) => h('section', { id });

function renderSide() {
  const side = $('#side');
  if (app.tab === 'design') {
    side.replaceChildren(slot('stress'), slot('comments'), sizesPanel(), slot('edits'), slot('parts'), slot('checks'));
    renderComments(); renderParts(); renderChecks(); renderTool();
  } else if (app.tab === 'try') {
    fill(side, h('h2', {}, 'Live readings'), app.play ? h('dl', { class: 'stats', id: 'readings' }) : waiting('Getting the parts ready…'), app.play && handPanel(),
      h('p', {}, 'Printed parts are weighed as solid plastic. A real print has infill, so it will be lighter. Treat this as a preview, not proof.'));
  } else fill(side, buildPanel());
}
const NAMES = { index: 'Index finger', middle: 'Middle finger', ring: 'Ring finger', little: 'Little finger' };
/** Which hand to use, and what the grip shows. */
function handPanel() {
  const choose = (key, options) => segment(key === 'side' ? 'Which hand' : 'Hand size', options, wearing[key], (v) => { wearing[key] = v; wear().catch(oops); });
  if (!app.setup.hand) return [h('p', {}, 'Drag any part to push or lift it. Drag the background to look around. Turn on Hand to pick things up the way a person would.')];
  const { grip, state } = app.hand || {}, row = (k, v, note) => [h('dt', {}, k, note && h('small', {}, note)), h('dd', {}, v)];
  const tell = (hit, found, middle) => h('button', { onclick: (e) => noteHand(hit, found, middle, e.target) }, 'Note this for Copilot');
  return [
    h('h2', {}, 'Hand'), choose('side', [['left', 'Left'], ['right', 'Right']]), choose('size', Object.entries(SIZES).map(([k, s]) => [k, s.label])),
    state === 'holding' ? [
      h('h2', {}, 'Grip'),
      h('dl', { class: 'stats' },
        grip.kind === 'wrap' ? row('Fingers that fit', `${grip.fingers.filter((f) => f.fits).length} of 4`) : row('Held between', 'Fingertips'),
        grip.kind === 'wrap' && FINGERS.map((f, i) => [f, grip.fingers[i]]).filter(([, f]) => !f.fits).map(([f, r]) => row(NAMES[f], r.outside ? 'Outside' : 'No room', r.outside ? null : why(r).replace(/^./, (c) => c.toUpperCase()))),
        grip.length && row('Usable handle length', `${num(grip.length.has, 0)} mm`, `${grip.length.has < grip.length.needs - 4 ? 'Too short: four' : 'Four'} fingers need ${num(grip.length.needs, 0)}`),
        grip.room !== null && row('Room behind fingers', `${num(grip.room, 0)} mm`, grip.room < 5 ? 'Knuckles will rub' : null),
        row('Thickness held', `${num(grip.thickness, 0)} mm`)),
      h('dl', { class: 'stats', id: 'weight' }),
      tell(app.hand.hit, grip, app.hand.middle),
      h('p', {}, 'Drag it to move it. Click it again, or press Esc, to let go. It shows what fits and how it balances, not how comfortable it feels.'),
    ] : [
      app.missed && [h('h2', {}, 'Grip'), h('p', {}, `${app.missed.hit.part.data.name}: ${app.missed.found.problem}`), tell(app.missed.hit, app.missed.found)],
      h('p', {}, 'Click a part to take hold of it. Drag the background to look around.'),
    ],
  ];
}
function renderTool() {
  fill($('#stress'), app.active === 'stress' ? stressPanel() : []);
  fill($('#edits'), editsPanel());
}
function refreshStress() { renderOptions(); renderTool(); }
setEditHandler((model) => { banner(); show(model); renderSide(); renderVersion(); });

function renderParts() {
  fill($('#parts'), h('h2', {}, 'Parts'), ...app.model.parts.map((p) => {
    const size = p.bbox[1].map((v, i) => num(v - p.bbox[0][i]));
    const view = stage.parts.get(p.id);
    const toggle = h('button', { class: 'link', 'aria-label': `Show or hide ${p.name}`, onclick: () => {
      view.node.visible = !view.node.visible;
      toggle.textContent = view.node.visible ? 'Hide' : 'Show';
      stage.applySection();
      stage.invalidate();
    } }, view.node.visible ? 'Hide' : 'Show');
    return h('div', { class: 'part' }, h('i', { style: { background: p.color } }), h('span', {}, p.name), toggle,
      h('small', {}, `${size.join(' × ')} mm, ${num(p.physics.mass)} g solid ${p.material}`));
  }));
}

function renderChecks() {
  const mark = { pass: ['✓', 'Passed'], warn: ['!', 'Warning'], fail: ['✕', 'Failed'] };
  fill($('#checks'), h('h2', {}, 'Checks'), ...(app.checks
    ? app.checks.map((c) => h('div', { class: `check ${c.level}` },
      h('span', { role: 'img', 'aria-label': mark[c.level][1] }, mark[c.level][0]), h('b', {}, c.title), c.detail && h('small', {}, c.detail)))
    : [waiting('Checking fit, movement and printability…')]));
}

function renderComments() {
  const list = app.state.comments;
  const openCount = list.filter((c) => c.status === 'open').length;
  fill($('#comments'), h('h2', {}, 'Change notes'),
    h('p', {}, openCount ? 'In chat, say "apply my notes" and Copilot will make these changes.'
      : 'Choose Change below, then click or circle a spot to say what should be different.'),
    ...list.toReversed().map((c) => h('div', { class: `comment ${c.status}` },
      h('div', {}, `${c.id}. ${c.text}`),
      h('small', {}, [c.targets.map((t) => t.partName).filter((n, i, a) => a.indexOf(n) === i).join(', ') || 'Whole design', c.version && `v${c.version}`].filter(Boolean).join(', ')),
      c.reply && h('small', {}, `Copilot: ${c.reply}`),
      h('div', { class: 'row' },
        c.targets.length > 0 && h('button', { class: 'link', onclick: () => spotlight(c) }, 'Show'),
        h('button', { class: 'link', onclick: () => editNote(c, { status: c.status === 'open' ? 'done' : 'open' }) }, c.status === 'open' ? 'Mark done' : 'Reopen'),
        h('button', { class: 'link', onclick: () => api('DELETE', at(`/comments/${c.id}`)).then(reloadNotes).catch(oops) }, 'Delete')))));
  renderPins();
}
const editNote = (c, change) => api('PATCH', at(`/comments/${c.id}`), change).then(reloadNotes).catch(oops);
async function reloadNotes() { app.state = await api('GET', at()); renderComments(); renderVersion(); }

function spotlight(c) {
  const t = c.targets[0], part = stage.parts.get(t.part);
  if (!part) return toast('That part is no longer in the design.');
  const same = part.data.mesh.faces[t.face]?.kind === t.kind;
  stage.highlight(same ? part : null, t.face);
}

// ---------- versions ----------

/** Was this version saved before versions kept a design's imported files? */
const isPartial = (v) => !!app.state?.versions.find((m) => m.v === v)?.filesNotSaved;
const goBack = () => h('button', { onclick: () => { app.version = null; refresh(); } }, 'Back to current');

function renderVersion() {
  const { versions, dirty } = app.state;
  const now = app.version || versions[0]?.v;
  $('#version').textContent = `${now ? `v${now}` : 'Not saved yet'}${dirty && !app.version && now ? ' + changes' : ''} ▾`;
  const note = h('input', { type: 'text', placeholder: 'What changed?', 'aria-label': 'Version note', maxlength: '300' });
  fill($('#version-menu'),
    dirty && h('form', { onsubmit: async (e) => {
      e.preventDefault();
      try {
        const v = await api('POST', at('/versions'), { note: note.value });
        toast(`Saved v${v.v}`);
        toggleMenu(false);
      } catch (err) { oops(err); }
    } }, note, h('button', { class: 'primary' }, 'Save version')),
    versions.length > 0 && h('small', {}, 'Choose a version to look at it. You can then restore it.'),
    ...versions.map((v) => h('button', { class: 'item', 'aria-current': String(v.v === now), onclick: () => {
      toggleMenu(false);
      app.version = v.v === versions[0].v && !dirty ? null : v.v;
      refresh().catch(oops);
    } }, `v${v.v}  ${v.note || 'No note'}`, h('small', {}, `${new Date(v.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}${v.filesNotSaved ? '. Without its imported files' : ''}`))),
    !versions.length && !dirty && h('p', {}, 'No versions yet'));
}
function toggleMenu(show) {
  $('#version-menu').hidden = !show;
  $('#version').setAttribute('aria-expanded', String(show));
}
$('#version').onclick = () => toggleMenu($('#version-menu').hidden);
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#version-wrap')) toggleMenu(false); });

async function restore(v) {
  try {
    const partial = isPartial(v), made = await api('POST', at('/restore'), { v });
    app.version = null;
    await refresh();
    toast(`Restored v${v} as v${made.v}${partial ? ', but with the current imported files' : ''}`);
  } catch (e) { oops(e); }
}

// ---------- tabs and tools ----------

const TOOLS = { look: 'Look', change: 'Change', measure: 'Measure', edit: 'Edit', stress: 'Stress' };
const TOGGLES = { section: 'Section', explode: 'Explode', move: 'Move' };

async function enterTab(tab) {
  app.tab = tab;
  document.body.dataset.tab = tab;
  for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  closeNote();
  leaveTry();
  leaveBuild();
  stage.highlight(null);
  stage.model.visible = true;
  stage.grid.visible = true;
  app.measure = [];
  if (tab === 'design') {
    stage.pose();
    stage.setSection(app.toggles.has('section') ? app.section : null);
    setTool(app.tool === 'stress' && app.model?.madeIn === 'blender' ? 'look' : app.tool);
  } else {
    stage.setSection(null);
    setTool('look', false);
    if (tab === 'try') {
      renderSide();          // getting ready can take a few seconds, and the page can be used meanwhile
      renderTools();
      await enterTry();
      if (app.tab !== tab) return;
    }
  }
  const ready = tab === 'build' && enterBuild(() => { if (app.tab === 'build') renderSide(); });
  renderSide();
  renderTools();
  renderPins();
  stage.invalidate();
  await ready;
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => enterTab(b.dataset.tab).then(() => { if (b.dataset.tab !== 'try' && app.tab === b.dataset.tab) stage.fit(b.dataset.tab === 'build' ? buildBox() : undefined); }).catch(oops);

function setTool(tool, remember = true) {
  if (remember) app.tool = tool;
  if (app.active === 'stress' && tool !== 'stress') leaveStress();
  app.active = tool;
  closeNote();
  closeEdit();
  if (tool === 'stress') enterStress(refreshStress);
  renderTool();
  app.measure = [];
  stage.highlight(null);
  // Change uses left-drag for circling, so turning the view moves to the right button.
  Object.assign(stage.controls.mouseButtons, tool === 'change'
    ? { LEFT: null, RIGHT: THREE.MOUSE.ROTATE } : { LEFT: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN });
  stage.controls.touches.ONE = tool === 'change' ? null : THREE.TOUCH.ROTATE;
  $('#stage').dataset.cursor = tool === 'look' ? 'grab' : 'cross';
}

function renderTools() {
  const bar = $('#tools');
  if (app.tab === 'design') {
    const movable = Object.keys(stage.joints).length > 0;
    bar.replaceChildren(
      ...Object.entries(TOOLS).filter(([k]) => k !== 'stress' || app.model?.madeIn !== 'blender').map(([k, label]) => press(label, app.active === k, () => { setTool(k); renderTools(); stage.invalidate(); })),
      ...Object.entries(TOGGLES).filter(([k]) => k !== 'move' || movable).map(([k, label]) => press(label, app.toggles.has(k), () => {
        if (!app.toggles.delete(k)) app.toggles.add(k);
        if (k === 'explode') stage.explode = app.toggles.has(k) ? 1 : 0;
        if (k === 'section') stage.setSection(app.toggles.has(k) ? app.section : null);
        if (k === 'move' && !app.toggles.has(k)) for (const i in stage.joints) stage.joints[i] = Math.max(app.model.joints[i].min, Math.min(0, app.model.joints[i].max));
        stage.pose();
        if (k === 'explode') stage.fit();
        renderTools();
      })));
  } else if (app.tab === 'try' && app.play) {
    const play = app.play, held = app.hand?.state === 'holding';
    bar.replaceChildren(
      held ? h('button', { class: 'primary', onclick: () => app.hand.letGo() }, 'Let go') : press('Hand', !!app.setup.hand, () => useHand(!app.setup.hand).catch(oops)),
      h('button', { onclick: () => play.dropBall() }, 'Drop a marble'),
      ...play.joints.map((j) => {
        const far = Math.abs(j.spec.max) > Math.abs(j.spec.min) ? j.spec.max : j.spec.min;
        const name = j.spec.name || 'joint';
        const b = h('button', { onclick: () => {
          const opening = j.target === undefined || j.target === null || j.target !== far;
          play.drive(j, opening ? far : Math.max(j.spec.min, 0));
          b.textContent = `${opening ? 'Close' : 'Open'} ${name.toLowerCase()}`;
        } }, `Open ${name.toLowerCase()}`);
        return b;
      }),
      press('Pause', play.paused, () => { play.paused = !play.paused; renderTools(); }),
      press('Slow motion', play.speed < 1, () => { play.speed = play.speed < 1 ? 1 : 0.2; renderTools(); }),
      h('button', { onclick: () => enterTab('try') }, 'Start over'),
      press('Workbench', !!app.setup.workbench, () => useBench(!app.setup.workbench).catch(oops)),
      press('Sound', !!app.setup.sound, () => useSound(!app.setup.sound).catch(oops)));
  } else bar.replaceChildren();
  bar.hidden = !bar.childElementCount;
  renderOptions();
}

function renderOptions() {
  const rows = [];
  if (app.tab === 'design') {
    if (app.active === 'change') rows.push(h('span', {}, 'Click a spot, or drag a circle around an area. Right-drag to turn the view.'));
    if (app.active === 'measure') rows.push(measureText());
    if (app.active === 'edit') rows.push(app.version ? h('span', {}, 'Go back to the current version to edit.') : editOptions(renderOptions));
    if (app.active === 'stress') rows.push(stressOptions());
    if (app.toggles.has('section')) {
      const s = app.section;
      const apply = () => stage.setSection(s);
      rows.push(h('div', { class: 'seg', role: 'group', 'aria-label': 'Cut direction' },
        ...[['x', 'Side'], ['y', 'Front'], ['z', 'Top']].map(([a, label]) => press(label, s.axis === a, () => { s.axis = a; apply(); renderOptions(); })),
        press('Flip', s.flip, () => { s.flip = !s.flip; apply(); renderOptions(); })),
      slider('Cut', 0, 1, 0.002, s.t, () => mm(stage.cutAt ?? 0), (v) => { s.t = v; apply(); }));
    }
    if (app.toggles.has('explode')) rows.push(slider('Spread', 0, 1.5, 0.01, stage.explode, (v) => `${Math.round(v * 100)}%`, (v) => { stage.explode = v; stage.pose(); }));
    if (app.toggles.has('move')) for (const i in stage.joints) {
      const j = app.model.joints[i], unit = j.kind === 'revolute' ? '°' : ' mm';
      rows.push(slider(j.name || 'Joint', j.min, j.max, (j.max - j.min) / 180, stage.joints[i], (v) => `${num(v, 0)}${unit}`, (v) => { stage.joints[i] = v; stage.pose(); }));
    }
  } else if (app.tab === 'try' && app.play) {
    if (app.hand?.state === 'holding') rows.push(...[['away', 'Tip away'], ['side', 'Tip sideways']].map(([k, label]) => slider(label, -120, 120, 1, app.hand.tip[k], (v) => `${v}°`, (v) => app.hand.turn(k, v))));
    else rows.push(slider('Tilt table', 0, 45, 1, app.tilt || 0, (v) => `${v}°`, setTilt));
  }
  fill($('#options'), rows);
  $('#options').hidden = !rows.length;
}

for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => stage.view(b.dataset.view, app.tab === 'build' ? buildBox() : undefined);
$('#fit').onclick = () => stage.fit(app.tab === 'build' ? buildBox() : undefined);
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('#note').hidden) closeNote();
    else if (app.hand?.state === 'holding') app.hand.letGo();
    else if (!$('#edit').hidden) closeEdit();
    else if (app.measure.length) { app.measure = []; stage.highlight(null); renderOptions(); stage.invalidate(); }
    toggleMenu(false);
  }
  if (e.key === 'f' && !e.ctrlKey && !e.target.closest('input, textarea, select')) $('#fit').click();
});

// ---------- measure ----------

const worldOf = (m) => m.local.clone().applyMatrix4(m.part.node.matrixWorld);

function measureResult() {
  const [a, b] = app.measure;
  if (!b) return null;
  const d = b.assembled.clone().sub(a.assembled);
  if (!a.snapped && !b.snapped && a.info.normal && b.info.normal) {
    const na = new THREE.Vector3(...a.info.normal).transformDirection(a.part.assembled);
    const nb = new THREE.Vector3(...b.info.normal).transformDirection(b.part.assembled);
    const gap = Math.abs(d.dot(na));
    if (Math.abs(na.dot(nb)) > 0.99999 && gap > 1e-3) return { kind: 'Face to face', value: gap, d };
  }
  return { kind: 'Distance', value: d.length(), d };
}

function measureText() {
  const [a] = app.measure, r = measureResult();
  if (r) return h('span', {}, `${r.kind}: ${mm(r.value)}.  Across ${num(Math.abs(r.d.x), 2)}, deep ${num(Math.abs(r.d.y), 2)}, up ${num(Math.abs(r.d.z), 2)}`);
  if (!a) return h('span', {}, 'Click two points or two faces. Corners snap. Click a round face for its diameter.');
  const round = a.info.radius && !a.snapped ? `${a.info.hole ? 'Hole' : 'Round'}, ${mm(a.info.radius * 2)} across. ` : '';
  return h('span', {}, `${round}Click a second spot to measure to.`);
}

function clickMeasure(x, y) {
  let hit = stage.pick(x, y);
  if (hit) hit = stage.snap(hit, x, y);
  app.measure = !hit ? [] : app.measure.length === 1 ? [app.measure[0], hit] : [hit];
  stage.highlight(hit && !hit.snapped ? hit.part : null, hit?.face);
  renderOptions();
}

// ---------- change notes ----------

const target = (hit) => ({
  part: hit.part.id, partName: hit.part.data.name, face: hit.face, kind: hit.info.kind,
  point: hit.local.toArray().map((v) => Number(v.toFixed(2))),
  normal: hit.info.normal, radius: hit.info.radius, hole: hit.info.hole, center: hit.info.center,
});

function openNote(kind, targets, x, y, path, text = '') {
  const r = $('#stage').getBoundingClientRect();
  app.note = { kind, targets, path, x: x - r.left, y: y - r.top };
  const names = [...new Set(targets.map((t) => t.partName))];
  $('#note-about').textContent = names.length ? `Change on ${names.join(' and ')}` : 'Change the design';
  const form = $('#note');
  $('#note-text').value = text;
  floatAt(form, x, y);
  $('#note-text').focus();
}
function closeNote() {
  $('#note').hidden = true;
  $('#lasso').removeAttribute('d');
  app.note = null;
}
$('#note-cancel').onclick = () => { closeNote(); stage.highlight(null); };
$('#note-text').onkeydown = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('#note').requestSubmit(); };

/** Start a change note with what the hand found, for the user to add to. */
function noteHand(hit, found, middle, button) {
  const { hand } = app.hand.view, r = button.getBoundingClientRect(), handTest = { ...report(found, hand), ...(middle && lifted(app.model, [...stage.parts.values()], hit.part.id, middle)) }, left = handTest.leftBehind;
  const text = [sentence(handTest), left && `${new Intl.ListFormat('en').format(left)} would be left behind.`, 'Make it better to hold.'].filter(Boolean).join(' ');
  openNote('hand', [target(hit)], $('#stage').getBoundingClientRect().right, r.top - 40, null, text);
  Object.assign(app.note, { handTest, picture: stage.snapshot() });    // as it is now, before they let go
}

async function noteImage({ path, x, y, picture }) {
  const img = new Image();
  img.src = picture || stage.snapshot();
  await img.decode();
  const scale = Math.min(1, 1400 / canvas.clientWidth);
  const c = h('canvas', { width: Math.round(canvas.clientWidth * scale), height: Math.round(canvas.clientHeight * scale) });
  const g = c.getContext('2d');
  g.scale(scale, scale);
  g.drawImage(img, 0, 0, canvas.clientWidth, canvas.clientHeight);
  g.strokeStyle = '#ff5a1f';
  g.lineWidth = 4;
  if (path) g.stroke(new Path2D(path));
  else if (!picture) { g.beginPath(); g.arc(x, y, 14, 0, Math.PI * 2); g.stroke(); }
  return c.toDataURL('image/png');
}

$('#note').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('#note-text').value.trim();
  if (!text) return $('#note-text').focus();
  try {
    const { kind, targets, handTest } = app.note;
    await api('POST', at('/comments'), { text, kind, targets, handTest, version: app.version || app.state.versions[0]?.v, image: await noteImage(app.note) });
    closeNote();
    stage.highlight(null);
    await reloadNotes();
    toast('Note added. In chat, say "apply my notes".');
  } catch (err) { oops(err); }
};

function finishLasso(points) {
  const inside = ([x, y]) => points.reduce((odd, [x1, y1], i) => {
    const [x2, y2] = points[(i + 1) % points.length];
    return (y1 > y) !== (y2 > y) && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1 ? !odd : odd;
  }, false);
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const found = new Map(), N = 16;
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    const p = [x0 + ((x1 - x0) * i) / N, y0 + ((y1 - y0) * j) / N];
    const hit = inside(p) && stage.pick(...p);
    if (!hit) continue;
    const key = `${hit.part.id}/${hit.face}`, off = Math.hypot(p[0] - (x0 + x1) / 2, p[1] - (y0 + y1) / 2);
    const seen = found.get(key) || { n: 0, off: Infinity };
    found.set(key, { n: seen.n + 1, ...(off < seen.off ? { off, hit } : { off: seen.off, hit: seen.hit }) });
  }
  const best = [...found.values()].sort((a, b) => b.n - a.n).slice(0, 8);
  const r = $('#stage').getBoundingClientRect();
  const path = `M${points.map(([x, y]) => `${(x - r.left).toFixed(1)} ${(y - r.top).toFixed(1)}`).join('L')}Z`;
  openNote('circle', best.map((b) => target(b.hit)), x1, y0, path);
  $('#lasso').setAttribute('d', path);
}

// ---------- pointer ----------

let down = null;
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  down = { x: e.clientX, y: e.clientY, path: [[e.clientX, e.clientY]] };
  if (app.tab === 'try' && app.play) {
    const hit = stage.pick(e.clientX, e.clientY);
    if (app.hand ? pressHand(hit, e) : hit && (app.play.seize(hit), true)) {
      stage.controls.enabled = false;
      canvas.setPointerCapture(e.pointerId);
    }
  } else if (app.active === 'change') {
    closeNote();
    canvas.setPointerCapture(e.pointerId);
  }
}, { capture: true });
canvas.addEventListener('pointermove', (e) => {
  if (app.hand) {
    if (down?.hand) dragHand(e);
    else if (!down) app.hand.hover(e.clientX, e.clientY);
  }
  if (app.play?.grab) return app.play.pull(stage.aim(e.clientX, e.clientY), stage.camera);
  if (down && app.active === 'change') {
    down.path.push([e.clientX, e.clientY]);
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) down.drawn = true;
    const r = $('#stage').getBoundingClientRect();
    if (down.drawn) $('#lasso').setAttribute('d', `M${down.path.map(([x, y]) => `${x - r.left} ${y - r.top}`).join('L')}`);
  }
});
const lift = (e) => {
  stage.controls.enabled = true;
  app.play?.release();
  const d = down;
  down = null;
  if (!d || e.type === 'pointercancel') return;
  const still = Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5;
  if (d.hand === 'held' && still) return app.hand?.letGo();
  if (app.active === 'change' && d.drawn && d.path.length > 6) finishLasso(d.path);
  else if (app.active === 'change' && still) {
    const hit = stage.pick(e.clientX, e.clientY);
    stage.highlight(hit?.part, hit?.face);
    if (hit) openNote('point', [target(hit)], e.clientX, e.clientY);
  } else if (app.active === 'measure' && still) clickMeasure(e.clientX, e.clientY);
  else if (app.active === 'edit' && still && !app.version) clickEdit(stage.pick(e.clientX, e.clientY), e.clientX, e.clientY);
  else if (app.active === 'stress' && still) clickStress(stage.pick(e.clientX, e.clientY));
};
canvas.addEventListener('pointerup', lift);
canvas.addEventListener('pointercancel', lift);
canvas.addEventListener('pointerleave', () => app.hand?.away());

// ---------- labels over the model ----------

function renderPins() {
  const pins = app.tab !== 'design' || app.version ? [] : app.state.comments.filter((c) => c.status === 'open' && c.targets.length && stage.parts.has(c.targets[0].part));
  $('#pins').replaceChildren(
    ...pins.map((c) => Object.assign(h('button', { class: 'pin', title: c.text, 'aria-label': `Note ${c.id}: ${c.text}`, onclick: () => spotlight(c) }, String(c.id)),
      { where: () => new THREE.Vector3(...c.targets[0].point).applyMatrix4(stage.parts.get(c.targets[0].part)?.node.matrixWorld ?? new THREE.Matrix4()),
        partId: c.targets[0].part })));
  stage.invalidate();
}

stage.onRender = () => {
  const put = (el, w) => {
    const s = stage.toScreen(w);
    el.style.transform = `translate(${s.x}px, ${s.y}px)`;
    el.hidden = s.behind || (!!el.partId && !stage.parts.get(el.partId)?.node.visible);
    return s;
  };
  for (const el of $('#pins').querySelectorAll('.pin')) put(el, el.where());
  for (const el of $('#pins').querySelectorAll('.dot, .tag')) el.remove();
  const ruler = $('#ruler');
  const pts = app.measure.map((m) => { const w = worldOf(m), el = h('div', { class: 'dot' }); $('#pins').append(el); put(el, w); return w; });
  const r = measureResult();
  ruler.style.display = r ? '' : 'none';
  if (r) {
    const [a, b] = pts.map((w) => stage.toScreen(w));
    for (const [k, v] of Object.entries({ x1: a.x, y1: a.y, x2: b.x, y2: b.y })) ruler.setAttribute(k, v);
    const el = h('div', { class: 'tag' }, mm(r.value));
    $('#pins').append(el);
    put(el, pts[0].clone().lerp(pts[1], 0.5));
  }
};

// ---------- Try it ----------

const wearing = { side: 'right', size: 'average' };   // kept while the canvas is open
/** Pick things up with a hand, or drag them about. It's remembered for next time. */
async function useHand(on) {
  app.setup.hand = on;
  await Promise.all([wear(), api('PUT', '/preferences', { hand: on })]);
}
/** Put on the chosen hand, or take it off. */
async function wear() {
  if (!app.play) return;
  if (!app.setup.hand) { app.hand?.dispose(); app.hand = null; }
  else {
    if (!app.hand) { app.hand = new Handling(app.play, stage); app.hand.changed = () => { if (app.tab === 'try') { renderTools(); renderSide(); } }; }
    await app.hand.wear(wearing.side, wearing.size);
  }
  if (app.tab === 'try') { renderTools(); renderSide(); }
}
/** Where the pointer is, on a plane facing the viewer through what's held. In the table's frame. */
function handPoint(e, through) {
  const at = stage.root.localToWorld(through.clone()), facing = stage.camera.getWorldDirection(new THREE.Vector3());
  const p = stage.aim(e.clientX, e.clientY).ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(facing, at), new THREE.Vector3());
  return p && stage.root.worldToLocal(p);
}
/** Start a drag, or take hold. Returns whether the hand will use this press. */
function pressHand(hit, e) {
  const { hand } = app;
  if (!hit) return false;
  if (hand.state === 'holding') {
    if (!hand.holds(hit.part.id)) return false;
    down.hand = 'held';
    down.plane = hand.spot.clone();
  } else if (hand.state === 'hover' || hand.state === 'away') {
    down.hand = 'new';
    down.plane = stage.root.worldToLocal(hit.point.clone());
    hand.take(hit).then((found) => {
      app.missed = found?.problem ? { hit, found } : null;
      if (app.missed) toast(found.problem);
      renderSide();
    }).catch(oops);
  } else return false;
  down.start = handPoint(e, down.plane);
  hand.press();
  return true;
}
function dragHand(e) {
  const p = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5 && handPoint(e, down.plane);
  if (p) app.hand.drag(p.sub(down.start));
}

/** Put the model on a workbench, or back on the plain grid. It's remembered for next time. */
async function useBench(on) {
  app.setup.workbench = on;
  renderTools();
  await Promise.all([furnish(), api('PUT', '/preferences', { workbench: on })]);
}
const speaker = new Speaker();
/** Let knocks be heard, or not. It's remembered too. */
async function useSound(on) {
  app.setup.sound = on;
  renderTools();
  await Promise.all([hear(), api('PUT', '/preferences', { sound: on })]);
}
/** Make the sound match the setting. */
async function hear() {
  const { play } = app;
  if (!play || !app.setup.sound) { speaker.sleep(); if (play) play.heard = null; return; }
  play.heard = (knock) => {
    const { x } = stage.toScreen(stage.root.localToWorld(new THREE.Vector3(...knock.at)));
    speaker.play(knock, { pan: THREE.MathUtils.clamp((x / canvas.clientWidth) * 2 - 1, -1, 1) * 0.6, slow: play.speed < 1 });
  };
  await speaker.wake();
}
// Browsers keep quiet until the first click or key press, whatever that is on.
for (const press of ['pointerdown', 'keydown']) addEventListener(press, () => { if (app.play?.heard) speaker.wake().catch(oops); }, { capture: true });
/** Make the surroundings match the setting. */
async function furnish() {
  const { play } = app, on = app.setup.workbench;
  if (!play || on === !!stage.room) return;
  working(on && 'Setting up the workbench…', 300);
  const room = on ? await Room.open(stage).finally(() => working()) : null;
  if (app.play !== play || on !== app.setup.workbench || on === !!stage.room) return;   // they've moved on
  if (room) room.enter(); else stage.room.leave();
  play.setTable(room);
}

let tries = 0;
/** Everything that casts a shadow, as spheres. */
function casters() {
  const { play, hand } = app, held = hand?.view?.group.visible && hand.view.mesh.castShadow, world = (v) => stage.root.localToWorld(v);
  return [
    ...[...stage.parts.values()].filter((p) => p.node.visible).map((p) => {
      if (!p.geometry.boundingSphere) p.geometry.computeBoundingSphere();
      const { center, radius } = p.geometry.boundingSphere;
      return { at: center.clone().applyMatrix4(p.node.matrixWorld), radius };
    }),
    ...play.balls.map(({ mesh }) => ({ at: world(mesh.position.clone()), radius: mesh.geometry.parameters.radius })),
    ...(held ? [{ at: world(new THREE.Vector3().setFromMatrixPosition(hand.view.group.matrix)), radius: hand.view.hand.reach }] : []),
  ];
}

async function enterTry() {
  const mine = ++tries;
  app.missed = null;
  app.tilt = 0;
  stage.explode = 0;
  app.toggles.delete('explode');
  working('Getting the parts ready…', 300);
  const play = await Playground.create(stage, () => mine !== tries).finally(() => { if (mine === tries) working(); });
  if (mine !== tries) return play?.dispose();     // they've already gone elsewhere, or started again
  app.play = play;
  let last = performance.now();
  const run = app.play;
  const frame = (now) => {
    if (app.play !== run) return;
    run.advance((now - last) / 1000);
    app.hand?.frame(Math.min((now - last) / 1000, 0.05));
    last = now;
    stage.shade(casters());
    stage.render();
    readings();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  hear().catch(oops);
  await furnish().catch(oops);
  await wear();
}
function leaveTry() {
  tries++;
  if (!app.play) working();        // it may still be getting ready
  if (!app.play) return;
  app.hand?.dispose();
  app.hand = null;
  app.play.dispose();
  app.play = null;
  stage.room?.leave();
  stage.light();
  speaker.sleep();
  stage.root.rotation.set(0, 0, 0);
  stage.root.updateMatrixWorld(true);
  stage.pose();
}
function setTilt(deg) {
  app.tilt = deg;
  stage.root.rotation.x = THREE.MathUtils.degToRad(deg);
  const g = new THREE.Vector3(0, 0, -98.1).applyQuaternion(stage.root.quaternion.clone().invert());
  app.play.world.gravity = { x: g.x, y: g.y, z: g.z };
  for (const { rb } of [...app.play.bodies.values(), ...app.play.balls]) rb.wakeUp();
}
let readAt = 0;
function readings() {
  const now = performance.now(), el = $('#readings');
  if (!el || now - readAt < 120) return;
  readAt = now;
  const lean = app.play.lean();
  const rows = app.play.joints.map((j) => [j.spec.name || 'Joint', `${num(app.play.read(j), 0)}${j.turn ? '°' : ' mm'}`]);
  rows.push(['Standing', lean < 3 ? 'Level' : lean < 60 ? `Leaning ${num(lean, 0)}°` : 'Tipped over'], ['Marbles', String(app.play.balls.length)]);
  const held = $('#weight'), felt = held && app.play.carry && app.play.feel();
  if (held && app.play.carry) {
    const up = felt && !app.play.resting();
    fill(held, h('dt', {}, 'Weight in hand'), h('dd', {}, up ? `${num(felt.weight, 0)} g` : 'On the table'), up && [h('dt', {}, 'Hangs to the side', h('small', {}, 'Further feels heavier')), h('dd', {}, `${num(felt.off, 0)} mm`)]);
  }
  el.replaceChildren(...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

// ---------- designs and files ----------

const nameOf = (id) => id.replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase());

function toggleDesigns(show) {
  $('#design-menu').hidden = !show;
  $('#designs').setAttribute('aria-expanded', String(show));
  if (!show) return;
  const item = (label, fn, props = {}) => h('button', { class: 'item', onclick: () => { toggleDesigns(false); Promise.resolve(fn()).catch(oops); }, ...props }, label);
  const make = async (body) => { const { id } = await api('POST', '/designs', body); await reloadSetup(); await open(id); };
  fill($('#design-menu'),
    app.setup.designs.map((d) => item(nameOf(d), () => open(d), { 'aria-current': String(d === app.id) })), h('hr'),
    item('New blank design', () => make({ name: 'New design' })),
    app.setup.examples.map((x) => item(`Example: ${nameOf(x).toLowerCase()}`, () => make({ example: x }))),
    item('Open a file…', () => $('#file').click()), h('small', {}, `Saved in ${app.setup.folder}`), app.setup.version && h('small', {}, `3D Builder ${app.setup.version}`));
}
$('#designs').onclick = () => toggleDesigns($('#design-menu').hidden);
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#design-wrap')) toggleDesigns(false); });

async function reloadSetup() { app.setup = await api('GET', '/setup'); renderUpdate(); }

/** A running copy keeps its old code after a plugin update, which looks like a fix that didn't work. */
function renderUpdate() {
  const { version, updated } = app.setup;
  $('#update').hidden = !updated;
  if (updated) $('#update').textContent = `Version ${updated} is installed, but this is still ${version}. Ask Copilot to "reload extensions", then open 3D Builder again.`;
}

async function importFile(file) {
  banner('', `Opening ${file.name}…`);
  try {
    const res = await fetch(`/api/import?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    await reloadSetup();
    await open(data.id);
  } catch (e) { banner('bad', e.message, h('button', { onclick: () => banner() }, 'Close')); }
}
$('#file').onchange = (e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; };
const zone = $('#stage');
zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.dataset.drop = 'true'; });
zone.addEventListener('dragleave', () => { delete zone.dataset.drop; });
zone.addEventListener('drop', (e) => { e.preventDefault(); delete zone.dataset.drop; if (e.dataTransfer.files[0]) importFile(e.dataTransfer.files[0]); });

// ---------- live updates and start ----------

function listen() {
  const events = new EventSource(`/api/events?viewer=${app.viewer}`);
  let lost = false;
  events.onopen = () => { if (lost) { lost = false; refresh().catch(oops); } };
  events.onerror = () => { lost = true; banner('bad', '3D Builder stopped. Ask Copilot to open it again.'); };
  events.onmessage = async ({ data }) => {
    const e = JSON.parse(data);
    try {
      if (e.type === 'updated') { app.setup.updated = e.version; renderUpdate(); }
      else if (e.type === 'list') await reloadSetup();
      else if (e.type === 'slicer') {
        await reloadSetup();
        forgetBuild();
        if (app.tab === 'build' && app.model) await enterTab('build');
      }
      else if (e.type === 'picture') takePicture(e);
      else if (e.type === 'hands') tryHands(e);
      else if (e.type === 'render') await sendPictures(e);
      else if (e.type === 'show' && (e.id !== app.id || app.version)) { await reloadSetup(); await open(e.id); }
      if (e.id !== app.id) return;
      if (e.type === 'design' && !app.version) await refresh();
      else if (e.type === 'comments') await reloadNotes();
      else if (e.type === 'published') kitChanged();
      else if (e.type === 'trying') trying(e);
      else if (e.type === 'versions') { app.state = await api('GET', at()); renderVersion(); }
    } catch (err) { oops(err); }
  };
}

async function start() {
  await reloadSetup();
  if (!app.setup.tools.freecad) {
    const win = navigator.userAgent.includes('Windows');
    return banner('bad', win ? "FreeCAD isn't installed. Run this in a terminal, then try again: winget install FreeCAD.FreeCAD" : "FreeCAD isn't installed. Get it from freecad.org, then try again.",
      h('button', { class: 'primary', onclick: () => start().catch(oops) }, 'Try again'));
  }
  banner();
  const { designs } = app.setup, wanted = decodeURIComponent(location.hash.slice(1));
  const first = designs.includes(wanted) ? wanted : designs[0];
  if (first) await open(first);
  else banner('', 'No designs yet. Ask Copilot to make something, or pick an example from the Designs menu.');
}
listen();
start().catch(oops).finally(() => { app.ready = true; });

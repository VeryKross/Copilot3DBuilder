// Build it: print plates and filament, assembly steps, publishing.
import { $, THREE, app, api, at, busy, fill, h, num, oops, segment, stage, toast, waiting, working } from './shared.js';
import { forgetPublish, publishPanel } from './publish.js';
import { assembly, moveParts, reach } from './steps.js';

const view = { part: 'print', step: 0, filaments: null, layout: null, problem: null, estimate: null, other: null };
let bedBox = null, timer = null, visit = 0, redraw = () => {};
export const buildBox = () => (view.part === 'print' ? bedBox : view.part === 'assemble' && app.model.steps.length ? reach(stage, app.model) : undefined);
export const buildState = view;

const body = (more = {}) => ({ v: app.version, ...more });
const printed = () => app.model.parts.filter((p) => p.make === 'print');
const time = (s) => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const save = async (change) => { app.state.print = await api('PUT', at('/print'), change); view.estimate = null; view.layout = null; };

export async function enterBuild(render) {
  redraw = render;
  if (['print', 'publish'].includes(view.part) && !printed().length) view.part = 'assemble';
  await show();
}
export function leaveBuild() {
  visit++;   // anything still loading belongs to the view being left
  working();
  cancelAnimationFrame(timer);
  clearExtras();
  stage.model.visible = true;
  stage.grid.visible = true;
  for (const p of stage.parts.values()) p.node.visible = true;
  stage.explode = app.toggles.has('explode') ? 1 : 0;
}
export function forgetBuild() { forgetPublish(); Object.assign(view, { filaments: null, layout: null, problem: null, estimate: null, other: null, step: 0 }); }

async function show() {
  leaveBuild();
  stage.explode = 0;
  stage.pose();
  if (view.part === 'print') await showBeds();
  else if (view.part === 'assemble' && app.model.steps.length) playStep();
  redraw();
}

function clearExtras() {
  for (const o of [...stage.extras.children]) {
    o.removeFromParent();
    o.traverse((c) => { if (c.userData.own) c.geometry.dispose(); c.material?.dispose?.(); });
  }
}

// ---------- plates ----------

async function showBeds() {
  const mine = ++visit;
  if (!view.layout) {
    stage.model.visible = false;
    stage.grid.visible = false;
    stage.invalidate();
    view.problem = null;
    working('Laying out plates…', 120);
    redraw();
    try {
      const layout = await api('POST', at('/layout'), body());
      if (mine !== visit) return;
      view.layout = layout;
      // The slicer or its printers can change while this is open, from chat, another session or the slicer itself.
      if (layout.slicer !== (app.setup.slicer?.id ?? null) || !app.setup.printers.some((p) => p.id === layout.printer)) app.setup = await api('GET', '/setup');
      if (mine !== visit) return;
    } catch (e) {
      if (mine !== visit) return;
      view.problem = `The plates couldn't be laid out. ${e.message}`;
      clearExtras();
      return;
    } finally { if (mine === visit) working(); }
  }
  app.printer = view.layout.printer;
  const [bw, bd] = app.setup.printers.find((p) => p.id === app.printer).bed, { layout } = view.layout;
  clearExtras();
  stage.model.visible = false;
  stage.grid.visible = false;
  bedBox = new THREE.Box3();
  const across = Math.ceil(Math.sqrt(layout.length));
  layout.forEach((plate, i) => {
    const bed = stage.makeBed(plate, [bw, bd]);
    bed.position.set((i % across) * (bw + 40), -Math.floor(i / across) * (bd + 40), 0);
    stage.extras.add(bed);
    bedBox.expandByPoint(bed.position).expandByPoint(bed.position.clone().add(new THREE.Vector3(bw, bd, 30)));
  });
  stage.fit(bedBox);
}

function filamentPicker(id, label, value, standard, change) {
  const { filaments } = view.filaments, recent = app.setup.slicer.id === 'orca' ? 'Last used in OrcaSlicer' : 'Loaded in Bambu Studio';
  const groups = [[recent, filaments.filter((f) => f.group === 'loaded')], ['Your presets', filaments.filter((f) => f.group === 'mine')],
    ...[...Map.groupBy(filaments.filter((f) => f.group === 'stock'), (f) => f.type)].sort(([a], [b]) => a.localeCompare(b))];
  const pick = h('select', { id, 'aria-label': label, onchange: () => change(pick.value) }, standard && h('option', { value: '', selected: !value }, standard),
    groups.filter(([, l]) => l.length).map(([name, l]) => h('optgroup', { label: name }, l.map((f) => h('option', { value: f.name, selected: f.name === value }, f.label)))));
  return pick;
}

function printPanel() {
  const { printers, slicers, slicer } = app.setup, chosen = app.state.print.filaments?.[printers.find((p) => p.id === app.printer)?.key] || {};
  const usable = slicer && !slicer.problem;
  const again = async () => { try { await showBeds(); } catch (e) { oops(e); } redraw(); };
  // Same color in a different filament still means a swap.
  const spools = new Set(printed().map((p) => `${p.color}|${chosen[p.id] || chosen['*'] || ''}`)).size;
  const printer = h('select', { id: 'printer', onchange: async () => { await save({ printer: printer.value }).catch(oops); app.printer = printer.value; view.filaments = null; await again(); } },
    printers.map((p) => h('option', { value: p.id, selected: p.id === app.printer }, `${p.name} (${p.round ? `${num(p.round, 0)} mm round, ${num(p.bed[2], 0)} mm tall` : `${p.bed.map((v) => num(v, 0)).join(' × ')} mm`})`)));
  // The answer comes back as an event, which also covers Copilot changing it.
  const prefer = h('select', { id: 'slicer', onchange: () => api('PUT', '/slicer', { slicer: prefer.value }).catch(oops) },
    slicers.map((s) => h('option', { value: s.id, selected: s.id === slicer?.id }, s.name)));
  if (usable && !view.filaments) {
    view.filaments = { filaments: [] };
    const asked = view.filaments;
    api('GET', at('/filaments')).then((f) => { if (view.filaments === asked) { view.filaments = f; redraw(); } }).catch(oops);
  }
  const ready = view.filaments?.filaments.length > 0;
  const choose = (key) => async (name) => { await save({ filaments: { ...chosen, [key]: name } }).catch(oops); await again(); };
  const download = (format, label) => h('button', { onclick: (e) => busy(e.target, 'Preparing…', () => fetchFiles([format])) }, label);
  return [
    slicers.length > 1 && [h('h2', {}, h('label', { for: 'slicer' }, 'Slicer')), h('div', { class: 'stack' }, prefer), h('p', {}, 'Used for every design until you change it.')],
    h('h2', {}, h('label', { for: 'printer' }, 'Printer')), h('div', { class: 'stack' }, printer),
    h('h2', {}, 'Plates'),
    segment('Plates', [['color', 'One per color'], ['one', 'All together']], (app.state.print.plates ?? 'color'), async (k) => { await save({ plates: k }).catch(oops); await again(); }),
    view.problem ? h('p', {}, view.problem) : !view.layout ? waiting('Laying out plates…') : h('p', {}, spools < 2 && view.layout.layout.length < 2 ? 'Everything prints on one plate.'
      : view.layout.split ? `${view.layout.layout.length} plates, each printed without color changes.`
      : spools > 1 ? `${spools} filaments share a plate. That suits a multi-tool printer. With a single nozzle, it swaps filament on nearly every layer, which wastes time and plastic.` : 'Everything is one color, so there are no swaps to avoid.'),
    h('h2', {}, 'Filament'),
    ready ? h('div', { class: 'stack' }, filamentPicker('filament', 'Filament for every part', chosen['*'] || view.filaments.standard, null, choose('*')))
      : usable ? waiting(`Reading your filaments from ${slicer.name}…`) : h('p', {}, slicer?.problem || 'Install Bambu Studio or OrcaSlicer to choose filaments and estimate prints.'),
    printed().map((p) => h('div', { class: 'part' }, h('i', { style: { background: p.color } }), h('span', {}, p.name),
      ready && printed().length > 1 ? filamentPicker(`f-${p.id}`, `Filament for ${p.name}`, chosen[p.id], 'Same', choose(p.id)) : h('span', {}),
      h('small', {}, `${p.print.size.map((v) => num(v)).join(' × ')} mm on the bed`), p.notes && h('small', {}, p.notes))),
    slicer && h('h2', {}, 'Print'),
    slicer && h('div', { class: 'stack' },
      usable && h('button', { class: 'primary', onclick: (e) => busy(e.target, 'Slicing…', async () => { view.estimate = await api('POST', at('/slice'), body()); redraw(); }) }, 'Estimate time and filament'),
      view.estimate && estimatePanel(view.estimate),
      h('button', { onclick: (e) => busy(e.target, 'Opening…', async () => { const r = await api('POST', at('/open'), body()); toast(`Opening in ${r.opened}`); }) }, `Open in ${slicer.name}`)),
    h('h2', {}, 'Download'),
    h('div', { class: 'stack' }, download('3mf', '3MF for printing'), download('stl', 'STL, one per part'), download('step', 'STEP for other CAD')),
    ...otherPanel(),
  ];
}

/** Files for carrying on in another program, with the one that suits this design first. */
function otherPanel() {
  const { app: best, why } = app.model.suits, { busy: making, text } = view.other || {}, carved = best === 'blender';
  const button = (id, label, get, off) => h('button', { id, class: id === best ? 'suggested' : '', disabled: !!making || off, onclick: () => get().catch(oops) }, making === id ? 'Making it…' : label);
  const both = [button('freecad', 'FreeCAD with variables', getFreecad, carved), button('blender', 'Blender file', getBlender)];
  return [h('h2', {}, 'Carry on elsewhere'),
    h('p', { id: 'suits' }, why, carved ? ' FreeCAD can\'t change a sculpted shape by its sizes.' : ' Its file has them as variables. Each one is tried first, which can take a few minutes.'),
    h('div', { class: 'stack' }, carved ? both.reverse() : both),
    h('p', { id: 'other-news', role: 'status' }, text ?? 'What you change there stays there. It doesn\'t come back to 3D Builder.')];
}

function estimatePanel(e) {
  const names = e.byColor ? ['One per color', 'All together'] : ['All together', 'One per color'];
  const col = (t) => [time(t.seconds), `${num(t.grams)} g`, String(t.changes)];
  const rows = [['Time', 0], ['Filament', 1], ['Color changes', 2]];
  const [a, b] = [col(e.chosen), e.other && col(e.other)];
  const byColor = e.byColor ? e.chosen : e.other, together = e.byColor ? e.other : e.chosen;
  const saved = byColor && together && { g: together.grams - byColor.grams, s: together.seconds - byColor.seconds };
  return h('div', {},
    e.chosen.plates.filter((p) => p.warning).map((p) => h('div', { class: 'check warn caution', role: 'alert' }, h('span', { 'aria-hidden': 'true' }, '!'),
      h('b', {}, `${e.slicer} has a warning${e.chosen.plates.length > 1 ? ` about ${p.name}` : ''}`), h('small', {}, p.warning))),
    h('table', {}, b && h('tr', {}, h('td', {}), names.map((n) => h('th', { scope: 'col' }, n))),
      rows.map(([label, i]) => h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, a[i]), b && h('td', {}, b[i])))),
    saved && saved.g > 0.5 && h('p', {}, `One plate per color saves ${num(saved.g, 0)} g of filament${saved.s > 60 ? ` and ${time(saved.s)}` : ''}.`),
    e.chosen.plates.length > 1 && e.chosen.plates.map((p) => h('div', { class: 'part' }, h('i', { style: { background: p.used[0]?.color } }), h('span', {}, p.name), h('span', {}, `${time(p.seconds)}, ${num(p.grams)} g`))),
    h('p', {}, `Sliced with ${e.slicer} for the ${e.printer}: ${e.nozzle} mm nozzle, ${e.process}.`));
}

const keep = async (files) => { for (const f of files) { h('a', { href: f.url, download: f.name }).click(); await new Promise((r) => setTimeout(r, 250)); } };
async function fetchFiles(formats) {
  const { files } = await api('POST', at('/export'), body({ formats }));
  await keep(files);
  toast(`Saved ${files.length > 1 ? `${files.length} files` : files[0].name}, also in the design's exports folder`);
}

/** These can take minutes, so say how it's going, and leave what came of it on screen. told(result) puts it in words. */
async function getOther(program, format, start, told) {
  const mine = view.other = { busy: program, text: start };
  redraw();
  try {
    const made = await api('POST', at('/export'), body({ formats: [format] }));
    if (view.other !== mine) return;
    keep(made.files);
    mine.text = `Saved ${made.files[0].name}, also in the design's exports folder. ${told(made)}`;
  } catch (e) { mine.text = e.message; } finally { mine.busy = null; redraw(); }
}
const getBlender = () => getOther('blender', 'blend', 'Making it in Blender. This can take a minute or two…', ({ blend }) => {
  const finer = blend.finer.filter((f) => f.used);
  return `It has ${blend.parts === 1 ? 'the part' : `${blend.parts} parts`} at real size, and a second scene laid out for printing.${finer.length ? ` ${finer.map((f) => f.part).join(' and ')} ${finer.length > 1 ? 'are the full-detail sculpts' : 'is the full-detail sculpt'}, not the simplified one shown here.` : ''} The "Read me" text inside explains the rest.`;
});
const getFreecad = () => getOther('freecad', 'fcstd', 'Drawing it with variables…', ({ variables }) => {
  const kept = variables.fixed.map((f) => f.label);
  return `It matched this design in all ${variables.tried} settings tried.${variables.skipped.length ? ` ${variables.skipped.length} more couldn't be compared, as the design itself doesn't work there.` : ''}${kept.length ? ` These stay as they are: ${kept.join(', ')}.` : ''}`;
});
export function trying({ done, of }) {
  if (view.other?.busy !== 'freecad') return;
  view.other.text = `Trying its sizes in FreeCAD: ${done} of ${of} settings…`;
  const news = $('#other-news');
  if (news) news.textContent = view.other.text;
}

// ---------- assembly ----------

function playStep() {
  cancelAnimationFrame(timer);
  stage.pose();
  const step = assembly(stage, app.model)[view.step], seconds = step.joins ? 2.4 : 1.3;
  for (const p of stage.parts.values()) p.node.visible = !step.shown || step.shown.has(p.id);
  const t0 = performance.now();
  const tick = (now) => {
    const t = Math.min(1, Math.max(0, (now - t0 - 350) / 1000 / seconds));
    moveParts(stage, step, 1 - t);
    stage.render();
    if (t < 1) timer = requestAnimationFrame(tick);
  };
  timer = requestAnimationFrame(tick);
}

function assemblePanel() {
  const { steps, supplies, parts } = app.model, go = (n) => { view.step = n; playStep(); redraw(); };
  const make = { print: 'printed', buy: 'bought' };
  const counts = [...Map.groupBy(parts, (p) => `${p.name.replace(/ \d+$/, '')}|${p.make}`)].map(([k, l]) => { const [name, kind] = k.split('|'); return [name, `${l.length}, ${make[kind]}`]; });
  return [h('h2', {}, "What you'll need"), h('dl', { class: 'stats' }, [...counts, ...supplies.map((s) => [s.name, s.quantity, s.note])].map(([name, qty, note]) => [h('dt', {}, name, note && h('small', {}, note)), h('dd', {}, qty)])),
    h('h2', {}, 'Steps'),
    steps.length ? [h('ol', { class: 'steps' }, steps.map((s, i) => h('li', { 'aria-current': i === view.step ? 'step' : null }, h('button', { onclick: () => go(i) }, s.title), i === view.step && s.text && h('p', {}, s.text)))),
      h('div', { class: 'row' }, h('button', { disabled: !view.step, onclick: () => go(view.step - 1) }, 'Back'), h('button', { onclick: () => go(view.step) }, 'Play again'),
        h('button', { class: 'primary', disabled: view.step === steps.length - 1, onclick: () => go(view.step + 1) }, 'Next'))]
      : h('p', {}, 'No steps yet. In chat, ask Copilot to write assembly steps for this design.')];
}

export function buildPanel() {
  const tabs = [printed().length && ['print', 'Print'], ['assemble', 'Assemble'], printed().length && ['publish', 'Publish']].filter(Boolean);
  const choose = segment('Build', tabs, view.part, (k) => { view.part = k; show().then(() => k !== 'print' && stage.view('iso', buildBox())).catch(oops); });
  choose.classList.add('wide');
  return [choose, { print: printPanel, assemble: assemblePanel, publish: () => publishPanel(() => redraw()) }[view.part]()];
}

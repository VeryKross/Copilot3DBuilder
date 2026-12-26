// Publish: gathers what a model library asks for into one folder, ready to upload by hand.
import { $, api, app, at, fill, h, oops, stage, toast, waiting } from './shared.js';
import { shoot } from './studio.js';

const view = { kit: null, asked: null, problem: null, busy: '' };
let redraw = () => {}, unsaved = {}, owner, timer, saving = Promise.resolve();

// ---------- the words ----------

/** Typing saves itself after a pause. */
function type(key, value) {
  view.kit.words[key] = value;
  unsaved[key] = value;
  owner = app.id;
  clearTimeout(timer);
  timer = setTimeout(() => save().catch(oops), 700);
}
function save() {
  clearTimeout(timer);
  const words = unsaved;
  unsaved = {};
  if (Object.keys(words).length) {
    const id = owner;
    saving = api('PUT', `/designs/${id}/publish`, words).then(({ todo }) => {
      if (id !== app.id || !view.kit) return;
      view.kit.todo = todo;
      fill($('#todo'), rows(todo));
    });
  }
  return saving;
}

async function load() {
  const asked = view.asked = {}, id = app.id;
  try {
    await saving.catch(() => {});
    const kit = await api('GET', `/designs/${id}/publish`);
    if (view.asked === asked) view.kit = kit;
  } catch (e) { if (view.asked === asked) view.problem = e.message; }
  if (view.asked === asked) redraw();
}
export function forgetPublish() {
  save().catch(oops);
  Object.assign(view, { kit: null, asked: null, problem: null });
}
/** Copilot, or another window, made a new kit. */
export function kitChanged() {
  if (view.busy) return;   // this window is making it, and will get the answer directly
  forgetPublish();
  redraw();
}

// ---------- making the kit ----------

function progress(text) {
  if (!view.busy) return;
  view.busy = text;
  if ($('#making')) $('#making').textContent = text;
}

async function make() {
  const id = app.id, direction = stage.camera.position.clone().sub(stage.controls.target).normalize().toArray();
  view.busy = 'Getting ready…';
  redraw();
  try {
    await save();
    const kit = await api('POST', at('/publish'), { v: app.version, viewer: app.viewer, cover: { direction, joints: { ...stage.joints } } });
    if (id === app.id) view.kit = kit;
    toast('Your publish kit is ready');
  } catch (e) { oops(e); } finally { view.busy = ''; redraw(); }
}

/** The server asked this window for pictures. */
export async function sendPictures({ design, v, job, layout, bed, cover, words, film }) {
  const send = async (name, blob) => {
    const res = await fetch(`/api/renders/${job}/${name}`, { method: 'POST', body: blob });
    if (!res.ok) throw new Error((await res.json()).error);
  };
  let error, filmErrors;
  try {
    const model = await api('GET', `/designs/${design}/model${v ? `?v=${v}` : ''}`);
    ({ filmErrors } = await shoot({ model, layout, bed, cover, words }, send, film && send, progress));
    progress('Finishing the files and text…');
  } catch (e) { console.error(e); error = e.message; }
  await api('POST', `/renders/${job}`, { error, filmErrors });
}

// ---------- panel ----------

const rows = (todo) => todo.map((t) => h('div', { class: `check ${t.done ? 'pass' : 'todo'}` }, h('span', { 'aria-label': t.done ? 'Done' : 'To do' }, t.done ? '✓' : '○'), h('b', {}, t.text)));

export function publishPanel(render) {
  redraw = render;
  if (!view.kit && !view.asked) load();
  if (view.problem) return [h('p', {}, view.problem)];
  const making = view.busy && h('button', { class: 'primary working', disabled: true }, h('i', { class: 'spinner', 'aria-hidden': 'true' }), h('span', { id: 'making', role: 'status' }, view.busy));
  if (!view.kit) return [making ? h('div', { class: 'stack' }, making) : waiting('Loading…')];
  const { words, made, todo, added, sites, movie } = view.kit;
  const text = (key, label, rowsTall, props = {}) => {
    const value = Array.isArray(words[key]) ? words[key].join(', ') : words[key];
    const typed = () => {
      if (!rowsTall && box.value.includes('\n')) box.value = box.value.replace(/\s*\n\s*/g, ' ');   // wraps to show it all, but stays one line
      type(key, box.value);
    };
    const box = h('textarea', { rows: rowsTall || 1, oninput: typed, ...props }, value);
    return h('label', {}, label, box);
  };
  const count = (folder) => made.files.filter((f) => f.startsWith(folder)).length, has = (name) => made.files.includes(name);
  const link = (name) => `/published/${app.id}/${name}?${encodeURIComponent(made.at)}`;
  return [
    h('p', {}, 'Gathers what model libraries like MakerWorld, Printables and Thangs ask for into one folder. You upload it yourself.'),
    h('h2', {}, 'Pictures and files'),
    h('p', {}, 'Turn the model first if you like: the cover picture uses the angle you see now.'),
    h('div', { class: 'stack' }, making || h('button', { class: 'primary', onclick: make }, made ? 'Update the publish kit' : 'Make the publish kit')),
    movie === 'yes' && h('div', { class: 'words' }, h('label', { class: 'tick' }, h('input', { type: 'checkbox', checked: words.movie, disabled: !!view.busy, onchange: (e) => type('movie', e.target.checked) }), 'Include an assembly movie (takes longer)')),
    made && [
      h('img', { class: 'orbit', src: link('orbit.gif'), alt: `${words.title}, turning around once` }),
      has('assembly.mp4') && h('video', { class: 'orbit', src: link('assembly.mp4'), controls: true, preload: 'metadata', 'aria-label': 'Assembly movie' }),
      h('p', {}, `${count('images/')} pictures, a GIF, ${has('assembly.mp4') ? 'an assembly movie, ' : ''}${has('assembly-short.mp4') ? 'a version of it under 30 seconds, ' : ''}${has('assembly.pdf') ? 'an assembly PDF, ' : ''}${count('files/')} print files, listing.txt and checklist.txt.`),
      made.kept?.length > 0 && h('p', {}, `You had edited ${made.kept.join(' and ')}, so your version was kept. The new one is in ${made.kept.map((f) => f.replace(/(\.\w+)$/, '-new$1')).join(' and ')}.`),
      h('div', { class: 'stack' }, h('button', { onclick: () => api('POST', at('/publish/show'), {}).catch(oops) }, 'Open the folder')),
    ],
    movie === 'no-ffmpeg' && h('p', {}, `Want a movie of how it goes together? Install FFmpeg by running "${/Mac/.test(navigator.platform) ? 'brew install ffmpeg' : 'winget install Gyan.FFmpeg'}" in a terminal, then make the kit again.`),
    h('h2', {}, 'Before you publish'), h('div', { id: 'todo' }, rows(todo)),
    h('h2', {}, 'Listing'),
    h('p', {}, `Ask Copilot to "write the listing for this design", or fill it in here.${made ? ' Changes go straight into listing.txt.' : ''}`),
    h('div', { class: 'words' },
      text('title', 'Title', 0, { maxLength: 120 }), text('summary', 'One-line summary', 0, { maxLength: 120 }), text('description', 'Description', 4),
      text('tips', 'Printing tips, one per line', 2, { placeholder: 'None yet' }), text('tags', 'Tags, separated by commas', 0, { placeholder: 'None yet' }), text('ai', 'How AI was used', 4),
      h('label', { class: 'tick' }, h('input', { type: 'checkbox', checked: !!words.printed, onchange: (e) => type('printed', e.target.checked) }), "I've printed this and it works")),
    h('h2', {}, 'Added to the listing for you'),
    h('p', {}, `From the design${made ? ' and your slicer' : '. Print settings and time come from your slicer when you make the kit'}.`),
    added.map(([name, lines]) => h('details', { open: true }, h('summary', {}, name), h('p', { class: 'listed' }, lines))),
    h('h2', {}, 'What each site needs'),
    sites.map((s) => h('details', {}, h('summary', {}, s.name), h('ul', {}, s.needs.map((n) => h('li', {}, n))), h('a', { href: s.url, target: '_blank', rel: 'noopener' }, s.url.replace('https://', '')))),
  ];
}

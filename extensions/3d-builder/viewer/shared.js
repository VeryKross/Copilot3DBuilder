import { Stage, THREE } from './stage.js';

export { THREE };
export const $ = (sel) => document.querySelector(sel);
export const canvas = $('#view');
export const stage = new Stage(canvas);
export const app = {
  id: null, viewer: crypto.randomUUID(), state: null, model: null, setup: null, version: null, tab: 'design', tool: 'look', active: 'look',
  toggles: new Set(), section: { axis: 'x', t: 0.5, flip: false }, measure: [], checks: null, printer: null, play: null,
};
window.builder = { app, stage };   // lets Copilot inspect the open page

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else if (v !== null && v !== undefined && v !== false) el.setAttribute(k, v);
  }
  el.append(...present(kids));
  return el;
}
const present = (kids) => kids.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false);
export const fill = (el, ...kids) => el?.replaceChildren(...present(kids));

export async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { trace: data.trace, status: res.status });
  return data;
}
export const at = (path = '') => `/designs/${app.id}${path}`;
export const num = (v, d = 1) => Number(v.toFixed(d)).toString();
export const mm = (v) => `${num(v, 2)} mm`;

let toastTimer;
export function toast(text) {
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 5000);
}
export const oops = (e) => { console.error(e); toast(e.message); };

export function banner(kind, text, ...actions) {
  const el = $('#banner');
  el.hidden = !text;
  el.className = kind || '';
  fill(el, h('span', {}, text || ''), ...actions);
}

export async function busy(button, label, fn) {
  const was = button.textContent;
  button.disabled = true;
  button.classList.add('working');
  fill(button, spinner(), label);
  try { return await fn(); } catch (e) { oops(e); } finally { button.disabled = false; button.classList.remove('working'); button.textContent = was; }
}

const spinner = () => h('i', { class: 'spinner', 'aria-hidden': 'true' });
/** A line of text beside a small spinner, for lists that are still loading. */
export const waiting = (text) => h('p', { class: 'waiting' }, spinner(), text);

let workTimer;
/** Show a busy sign over the view, after a delay if the job is often quick. No text hides it. */
export function working(text, delay = 0) {
  clearTimeout(workTimer);
  const el = $('#working');
  const show = () => { el.lastElementChild.textContent = text; el.hidden = false; };
  if (!text) el.hidden = true;
  else if (delay && el.hidden) workTimer = setTimeout(show, delay);
  else show();
}

export const press = (label, on, fn, props = {}) => h('button', { type: 'button', 'aria-pressed': String(on), onclick: fn, ...props }, label);
export const segment = (label, choices, value, fn) => h('div', { class: 'seg', role: 'group', 'aria-label': label },
  choices.map(([k, text]) => press(text, k === value, () => fn(k))));

export function slider(label, min, max, step, value, show, fn) {
  const out = h('output', {}, show(value));
  return h('label', {}, label, h('input', { type: 'range', min: `${min}`, max: `${max}`, step: `${step}`, value: `${value}`,
    oninput: (e) => { fn(e.target.valueAsNumber); out.textContent = show(e.target.valueAsNumber); } }), out);
}

/** Put a floating form beside a point on the view, keeping it on screen. */
export function floatAt(form, x, y) {
  const r = $('#stage').getBoundingClientRect();
  form.hidden = false;
  form.style.left = `${Math.max(8, Math.min(x - r.left + 16, r.width - form.offsetWidth - 8))}px`;
  form.style.top = `${Math.max(8, Math.min(y - r.top + 16, r.height - form.offsetHeight - 8))}px`;
}

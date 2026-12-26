// The assembly movie, and the step pictures for the PDF. Both follow the same steps as the Assemble tab.
import { between, breathe, corners, draw, fit, holding, place, resize, spread, toBlob } from './lens.js';
import { needs } from './needs.js';
import { THREE } from './stage.js';
import { SHORT, assembly, ease, moveParts, offset, shorten } from './steps.js';

const FILM = [1920, 1080], FPS = 30, PAGE = [1600, 1000];
const FONT = '"Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif';
const INK = '#1b1e22', SOFT = '#5c636c', ACCENT = '#c2560c', GLOW = '#f0a04b', NIGHT = '#15181c';
const heading = ({ turn, lift }) => new THREE.Vector3(Math.cos(turn) * Math.cos(lift), Math.sin(turn) * Math.cos(lift), Math.sin(lift));

// ---------- steps ----------

/** The steps, each with the angle that shows it best. */
const plan = (stage, { model, pose, standard }) => assembly(stage, model).map((step) => {
  const scene = { ...step, pose };
  scene.view = scene.arriving.some((a) => a.from.length()) ? bestView(stage, scene, standard) : standard;
  return scene;
});

/** Set up a step with its arriving parts some of the way out: 1 is where they start, 0 is in place. */
function arrange(stage, scene, out) {
  scene.pose(undefined, scene.shown ? 0 : 1);   // before anything is placed, show all the parts, pulled apart
  for (const p of stage.parts.values()) p.node.visible = !scene.shown || scene.shown.has(p.id);
  moveParts(stage, scene, out);
}

/** Look from all around, and pick where most of the arriving parts can be seen. Prefers the standard side when it's close. */
function bestView(stage, scene, standard) {
  const { renderer, scene: world, camera } = stage, [w, h] = [192, 120], pixels = new Uint8Array(w * h * 4);
  const target = new THREE.WebGLRenderTarget(w, h), red = new THREE.MeshBasicMaterial({ color: '#f00' }), black = new THREE.MeshBasicMaterial({ color: '#000' });
  const views = Array.from({ length: 12 }, (_, i) => ({ turn: standard.turn + (i * Math.PI) / 6, lift: standard.lift }));
  const news = new Set(scene.arriving.map((a) => a.part)), was = { background: world.background, tone: renderer.toneMapping, aspect: camera.aspect };
  arrange(stage, scene, 0.6);
  const points = corners(stage), frame = fit(stage, views.map((v) => ({ points, direction: heading(v) })));
  const materials = [...stage.parts.values()].map((p) => [p, p.mesh.material]);
  for (const [p] of materials) { p.mesh.material = news.has(p) ? red : black; p.lines.visible = false; }
  stage.ground.visible = false;
  world.background = null;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setRenderTarget(target);
  const seen = (view) => {
    let count = 0;
    for (const out of [0.6, 0]) {
      arrange(stage, scene, out);
      place(stage, frame, heading(view));
      renderer.clear();
      renderer.render(world, camera);
      renderer.readRenderTargetPixels(target, 0, 0, w, h, pixels);
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 100) count++;
    }
    return count;
  };
  const best = views.map((view, i) => ({ view, score: seen(view) * (1 - 0.35 * Math.min(i, 12 - i) / 6) })).sort((a, b) => b.score - a.score)[0].view;
  renderer.setRenderTarget(null);
  renderer.toneMapping = was.tone;
  world.background = was.background;
  stage.ground.visible = true;
  for (const [p, material] of materials) { p.mesh.material = material; p.lines.visible = true; }
  for (const thing of [target, red, black]) thing.dispose();
  return best;
}

// ---------- text ----------

function type(g, size, weight = 400, color = INK) { g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.textBaseline = 'alphabetic'; }
function wrap(g, text, width) {
  const lines = [];
  let line = '';
  // Languages without spaces break anywhere; the rest only between words.
  for (const word of (text || '').match(/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]|[^\s\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]+\s*/g) || []) {
    if (line && g.measureText((line + word).trimEnd()).width > width) { lines.push(line.trimEnd()); line = ''; }
    line += word;
  }
  return line ? [...lines, line.trimEnd()] : lines;
}
/** Write lines from a baseline down, and return the next baseline. */
function write(g, lines, x, y, leading) { for (const l of lines) { g.fillText(l, x, y); y += leading; } return y; }

const PANEL = { x: 60, width: 1800, pad: 34, text: 190 };
function captionHeight(g, { text }) {
  type(g, 33);
  return 2 * PANEL.pad + 88 + wrap(g, text, PANEL.width - PANEL.text - PANEL.pad).length * 45;
}
function caption(g, scene, n, count, alpha) {
  const height = captionHeight(g, scene), top = FILM[1] - 44 - height, { x, width, pad, text } = PANEL;
  g.save();
  g.shadowColor = '#0003';
  g.shadowBlur = 40;
  g.shadowOffsetY = 10;
  g.fillStyle = '#fffffff2';
  g.beginPath();
  g.roundRect(x, top, width, height, 26);
  g.fill();
  g.restore();
  g.globalAlpha = alpha;
  g.fillStyle = ACCENT;
  g.beginPath();
  g.arc(x + 96, top + pad + 48, 50, 0, Math.PI * 2);
  g.fill();
  type(g, 54, 700, '#fff');
  g.textAlign = 'center';
  g.fillText(String(n), x + 96, top + pad + 67);
  g.textAlign = 'left';
  type(g, 23, 600, ACCENT);
  g.fillText(`STEP ${n} OF ${count}`, x + text, top + pad + 22);
  type(g, 46, 700);
  g.fillText(wrap(g, scene.title, width - text - pad)[0] || '', x + text, top + pad + 74);
  type(g, 33, 400, SOFT);
  write(g, wrap(g, scene.text, width - text - pad), x + text, top + pad + 124, 45);
  g.globalAlpha = 1;
}

// ---------- movie ----------

/** Seconds a step lasts: long enough to see the move and read the caption. */
const lasts = ({ title, text, joins }) => Math.min(13, Math.max(joins ? 6.5 : 5, 1.5 + (title.length + (text || '').length) / 17));

/**
 * Takes frames from the pad, and passes them on in runs. Uses the graphics card's own video encoder if there is one, at a quality
 * high enough that FFmpeg can still make a small, clean file from it. Otherwise each frame becomes a JPEG, which is slower.
 */
async function recorder(pad, send) {
  let batch = [], size = 0, sending = Promise.resolve(), problem;
  const pass = async () => {
    const run = batch;
    batch = [];
    size = 0;
    await sending;
    sending = Promise.all(run).then((bits) => bits.length && send(new Blob(bits)));
    sending.catch(() => {});   // reported by the next await
  };
  const config = { codec: 'avc1.64002a', width: FILM[0], height: FILM[1], framerate: FPS, bitrate: 4e7, hardwareAcceleration: 'prefer-hardware', avc: { format: 'annexb' } };
  // The encoder starts out blotchy and settles at its second keyframe. So it gets the first frame for a second beforehand, and that part is dropped.
  const start = (from = 0) => {
    const e = new VideoEncoder({ output: (chunk) => { if (chunk.timestamp < from * 1e6 - 1) return; const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); batch.push(data); size += data.length; }, error: (e) => { problem = e; } });
    e.configure(config);
    return e;
  };
  const encode = (e, n) => { const frame = new VideoFrame(pad, { timestamp: Math.round((n * 1e6) / FPS) }); e.encode(frame, { keyFrame: n % FPS === 0 }); frame.close(); };
  let encoder = null;
  try {
    if ((await VideoEncoder.isConfigSupported(config)).supported) {
      const trial = start();   // it can still turn out not to work, so try one frame first
      encode(trial, 0);
      await trial.flush();
      trial.close();
      if (batch.length && !problem) encoder = start(1);
    }
  } catch { /* not in this browser, or not on this PC */ }
  batch = [];
  size = 0;
  problem = null;
  if (!encoder) return {
    add: async () => { batch.push(toBlob(pad, 'image/jpeg', 0.93)); if (batch.length === 10) await pass(); },
    finish: async () => { await pass(); await sending; },
  };
  return {
    add: async (n) => {
      if (problem) throw problem;
      if (!n) for (let i = 0; i < FPS; i++) encode(encoder, i);
      encode(encoder, n + FPS);
      while (encoder.encodeQueueSize > 6 && !problem) await new Promise((resolve) => { encoder.addEventListener('dequeue', resolve, { once: true }); });
      if (size > 2e6) await pass();
    },
    finish: async () => { await encoder.flush(); encoder.close(); if (problem) throw problem; await pass(); await sending; },
  };
}

/**
 * Draw the movie frame by frame. send(blob) takes runs of video, or of JPEGs, in order. Returns how many seconds it lasts.
 * The short one fits in SHORT seconds: no parts list, only the steps' titles, and one closing shot.
 */
export async function film(stage, set, words, send, progress, short = false) {
  const { model, pose, rest, away, standard } = set, pad = document.createElement('canvas'), last = document.createElement('canvas');
  const g = pad.getContext('2d', { alpha: false });
  resize(stage, FILM);
  Object.assign(pad, { width: FILM[0], height: FILM[1] });
  Object.assign(last, { width: FILM[0], height: FILM[1] });
  // Without a graphics card, drawing at double size would take many minutes.
  const began = performance.now();
  for (let i = 0; i < 3; i++) draw(stage, FILM, pad).getImageData(0, 0, 1, 1);
  if (performance.now() - began > 450) resize(stage, FILM, 1);
  const all = (set.scenes ??= plan(stage, set)), whole = () => { for (const p of stage.parts.values()) p.node.visible = true; pose(); };
  const list = needs(model), doors = set.moving.slice(0, short ? 1 : 4), EACH = 2.4;   // seconds for each lid or slider to open and close in the finale
  const lengths = short ? { title: 2.2, hero: 5.2 } : { title: 3.6, needs: Math.min(7, 3 + list.length * 0.5), low: 2.8, high: 2.6, hero: Math.max(6.2, 2.8 + EACH * doors.length) };
  const fixed = Object.values(lengths).reduce((a, b) => a + b);
  const scenes = short ? shorten(all, SHORT - fixed) : all.map((s, i) => ({ ...s, number: i + 1, seconds: lasts(s) }));
  const total = Math.round((fixed + scenes.reduce((n, s) => n + s.seconds, 0)) * FPS);
  const record = await recorder(pad, send);
  let made = 0;

  /** Film one shot. paint(t, seconds) draws it, with t running from 0 to 1. The first moments blend in from the shot before. */
  const shot = async (seconds, paint, blend = 0.45) => {
    const count = Math.round(seconds * FPS), fade = made ? Math.round(blend * FPS) : 0;
    if (fade) last.getContext('2d').drawImage(pad, 0, 0);
    for (let f = 0; f < count; f++) {
      paint(f / (count - 1), f / FPS);
      if (f < fade) { g.globalAlpha = 1 - ease((f + 1) / (fade + 1)); g.drawImage(last, 0, 0); g.globalAlpha = 1; }
      await record.add(made);
      if (made++ % 15 === 0) progress(`Making the ${short ? 'short' : 'assembly'} movie (${Math.min(99, Math.round((made / total) * 100))}%)…`);
      await breathe();
    }
  };

  // ---------- title page ----------
  whole();
  const finished = corners(stage), sway = (from, to) => [from, (from + to) / 2, to].map((turn) => ({ points: finished, direction: heading({ turn: standard.turn + turn, lift: standard.lift }) }));
  const beside = fit(stage, sway(-0.45, 0.1), [0.47, 0.07, 0.97, 0.93]);
  // It opens complete, because players and sites use the first frame as the thumbnail.
  await shot(lengths.title, (t) => {
    place(stage, beside, heading({ turn: standard.turn - 0.45 + 0.55 * ease(t), lift: standard.lift }));
    draw(stage, FILM, pad);
    type(g, 92, 700);
    const title = wrap(g, words.title, 790);
    type(g, 36, 400, SOFT);
    const about = wrap(g, words.summary, 760);
    let y = FILM[1] / 2 - (title.length * 104 + about.length * 50 + 40) / 2 + 40;
    type(g, 27, 700, ACCENT);
    g.fillText('HOW TO PUT IT TOGETHER', 110, y);
    type(g, 92, 700);
    y = write(g, title, 105, y + 104, 104);
    type(g, 36, 400, SOFT);
    write(g, about, 110, y - 22, 50);
  });

  // ---------- what you need ----------
  const flat = spread(stage), above = [0.1, -0.05].map((turn) => ({ turn: standard.turn + turn, lift: 0.95 }));
  stage.extras.add(stage.layParts(flat.plate));
  stage.model.visible = false;
  const laid = fit(stage, above.map((v) => ({ points: flat.points, direction: heading(v) })), [0.42, 0.06, 0.98, 0.94]);
  if (!short) await shot(lengths.needs, (t) => {
    place(stage, laid, heading({ turn: above[0].turn + (above[1].turn - above[0].turn) * t, lift: 0.95 }));
    draw(stage, FILM, pad);
    const leading = Math.min(92, 760 / list.length), top = Math.max(230, FILM[1] / 2 - (list.length * leading) / 2 + 30);
    type(g, 62, 700);
    g.fillText('What you need', 110, top - 50);
    list.forEach((item, i) => {
      g.globalAlpha = ease(t * lengths.needs * 3 - 0.6 - i * 0.5);
      const y = top + 34 + i * leading;
      g.fillStyle = item.color || '#fff';
      g.strokeStyle = item.color ? '#0002' : SOFT;
      g.lineWidth = 2.5;
      g.beginPath();
      g.arc(126, y - 12, 14, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      const number = /^\d+$/.test(item.count), size = Math.min(37, leading * 0.7), name = `${item.name}${number && item.count !== '1' ? ` × ${item.count}` : ''}`;
      const amount = [number ? '' : item.count, item.note].filter(Boolean).join(', ');
      type(g, size, 600);
      g.fillText(wrap(g, name, 620)[0], 160, y);
      if (amount && leading > 68) { type(g, 26, 400, SOFT); g.fillText(wrap(g, amount, 640)[0], 160, y + 34); }
      g.globalAlpha = 1;
    });
  });
  stage.extras.clear();
  stage.model.visible = true;

  // ---------- steps ----------
  const free = 1 - (Math.max(...scenes.map((s) => captionHeight(g, s))) + 70) / FILM[1], region = [0.05, 0.05, 0.95, free];
  let from = null;
  for (const scene of scenes) {
    const { seconds } = scene, drift = Math.min(0.28, 0.035 * seconds);
    let turn = scene.view.turn;
    if (from) turn += Math.round((from.turn - turn) / (Math.PI * 2)) * Math.PI * 2;   // the short way round
    const points = [1, 0.5, 0].flatMap((out) => { arrange(stage, scene, out); return corners(stage); });
    const goal = fit(stage, [turn - drift, turn, turn + drift].map((t) => ({ points, direction: heading({ turn: t, lift: scene.view.lift }) })), region);
    arrange(stage, scene, 0);
    const landed = between(goal, fit(stage, [turn - drift, turn, turn + drift].map((t) => ({ points: corners(stage), direction: heading({ turn: t, lift: scene.view.lift }) })), region), 0.7);
    goal.floor = landed.floor = 0;
    const moving = short ? seconds * 0.5 : scene.joins ? 2.8 : 1.5, travel = short ? seconds * 0.25 : 1.1, was = from;
    const arrive = short ? travel : travel + Math.min(2.2, Math.max(0, seconds - moving - 3.5) * 0.35 + 0.5);
    let now;
    await shot(seconds, (t, s) => {
      const k = was ? ease(s / travel) : 1, here = turn + drift * (2 * t - 1), { lift } = scene.view;
      const aimed = between(goal, landed, ease((s - arrive - moving + 1) / 2));
      now = { turn: was ? was.turn + (here - was.turn) * k : here, lift: was ? was.lift + (lift - was.lift) * k : lift, at: was ? between(was.at, aimed, k) : aimed };
      arrange(stage, scene, 1 - (s - arrive) / moving);
      // Swinging round a corner needs more room than either end does.
      if (k < 1) now.at = between(now.at, holding(stage, now.at, corners(stage), heading(now)), ease(s / (short ? 0.25 : 0.5)));
      place(stage, now.at, heading(now));
      draw(stage, FILM, pad);
      caption(g, scene, scene.number, all.length, was ? ease(s / 0.4) : 1);
    }, was ? 0.25 : 0.45);
    from = now;
  }

  // ---------- the finished model ----------
  whole();
  const lamp = night(stage, model), around = Array.from({ length: 12 }, (_, i) => heading({ turn: (i * Math.PI) / 6, lift: 0.4 }));
  const open = doors.flatMap((i) => [0.5, 1].flatMap((t) => { pose({ ...rest, [i]: rest[i] + (away[i] - rest[i]) * t }); return corners(stage); }));
  const close = fit(stage, around.map((direction) => ({ points: finished, direction }))), full = fit(stage, around.map((direction) => ({ points: [...finished, ...open], direction })), [0.04, 0.03, 0.96, 0.9]);
  pose();
  const look = (at, view, zoom) => {
    const f = { ...at, back: at.back * zoom }, d = heading(view);
    place(stage, f, d);
    lamp(f, d);
    draw(stage, FILM, pad);
    vignette(g);
  };
  const low = { ...close, middle: close.middle.clone().add(new THREE.Vector3(0, 0, close.radius * 0.1)) };
  const closing = [-0.3, 0].map((turn) => ({ points: finished, direction: heading({ turn: standard.turn + turn, lift: 0.46 }) })), ending = fit(stage, closing, [0.06, 0.05, 0.94, 0.86]);
  if (!short) await shot(lengths.low, (t) => look(low, { turn: standard.turn + 0.95 - 0.5 * t, lift: 0.16 + 0.1 * t }, 0.86 - 0.08 * t), 0.7);
  if (!short) await shot(lengths.high, (t) => look(close, { turn: standard.turn + 2.6 + 0.45 * t, lift: 0.75 - 0.2 * t }, 0.74 + 0.08 * t));
  await shot(lengths.hero, (t, s) => {
    // Lids and sliders each open and close once as the camera comes round.
    const turn = (s - 0.7) / EACH, i = doors[Math.floor(turn)];
    pose(i === undefined ? rest : { ...rest, [i]: rest[i] + (away[i] - rest[i]) * (1 - Math.cos((turn % 1) * Math.PI * 2)) / 2 });
    // Stand back while things open, then settle in close.
    look(between(full, ending, ease((s - 0.7 - EACH * doors.length * 0.75) / 2.4)), { turn: standard.turn - 2.6 * (1 - ease(t * 1.08)), lift: 0.24 + 0.22 * ease(t) }, 1);
    g.globalAlpha = ease((s - lengths.hero + 2.6) / 0.8);
    type(g, 66, 700, '#fff');
    g.fillText(wrap(g, words.title, 1500)[0], 96, FILM[1] - 92);
    g.fillStyle = GLOW;
    g.fillRect(98, FILM[1] - 180, 90, 7);
    g.globalAlpha = ease((s - lengths.hero + 0.6) / 0.55);   // fade out
    g.fillStyle = NIGHT;
    g.fillRect(0, 0, ...FILM);
    g.globalAlpha = 1;
  });
  await record.finish();
  lamp.off();
  return made / FPS;
}

/** A dark stage, with a cool light from behind to pick out the edges. The main light stays white, so colors stay true. Returns what to call after each camera move, with off() to undo it all. */
function night(stage, model) {
  const { scene } = stage, was = { background: scene.background, environmentIntensity: scene.environmentIntensity, fog: scene.fog }, { material } = stage.ground, { intensity } = stage.sun, bright = (c) => { const { r, g, b } = new THREE.Color(c); return 0.21 * r + 0.72 * g + 0.07 * b; };
  // Black parts would vanish on a black stage, so give those a lighter one.
  const backdrop = new THREE.Color(model.parts.every((p) => bright(p.color) < 0.05) ? '#59616c' : NIGHT);
  scene.background = backdrop;
  scene.environmentIntensity = 0.5;
  scene.fog = new THREE.Fog(backdrop, 1, 2);
  stage.ground.material = new THREE.MeshStandardMaterial({ color: backdrop.clone().multiplyScalar(1.5), roughness: 0.8 });
  stage.sun.intensity = 3.2;
  const rim = new THREE.DirectionalLight('#cfe0ff', 2.4);
  scene.add(rim, rim.target);
  const light = ({ center, radius, back }, d) => {
    Object.assign(scene.fog, { near: back + radius * 0.9, far: back + radius * 6 });
    rim.target.position.copy(center);
    rim.position.copy(center).add(new THREE.Vector3(-d.x - d.y * 0.7, -d.y + d.x * 0.7, 0.7).normalize().multiplyScalar(radius * 4));
  };
  light.off = () => {
    stage.ground.material.dispose();
    stage.ground.material = material;
    stage.sun.intensity = intensity;
    Object.assign(scene, was);
    scene.remove(rim, rim.target);
  };
  return light;
}
function vignette(g) {
  const [w, h] = FILM, shade = g.createRadialGradient(w / 2, h / 2, h * 0.45, w / 2, h / 2, w * 0.62);
  shade.addColorStop(0, '#0000');
  shade.addColorStop(1, '#000a');
  g.fillStyle = shade;
  g.fillRect(0, 0, w, h);
}

// ---------- pictures for the PDF ----------

/** The finished model, the parts laid out, and each step with arrows. send(name, blob) stores one. */
export async function pages(stage, set, send, progress) {
  const { pose, rest, moving, away, standard } = set, pad = document.createElement('canvas'), { background } = stage.scene;
  const save = async (name) => send(`page-${name}.jpg`, await toBlob(pad, 'image/jpeg', 0.9));
  const scenes = (set.scenes ??= plan(stage, set));
  stage.scene.background = new THREE.Color('#fff');
  resize(stage, PAGE);
  progress('Drawing the assembly steps…');
  const paint = (points, view) => { const d = heading(view); place(stage, fit(stage, [{ points, direction: d }]), d); return draw(stage, PAGE, pad); };

  for (const p of stage.parts.values()) p.node.visible = true;
  pose();
  paint(corners(stage), standard);
  await save('finished');

  const flat = spread(stage);
  stage.extras.add(stage.layParts(flat.plate));
  stage.model.visible = false;
  paint(flat.points, { turn: standard.turn, lift: 0.95 });
  await save('parts');
  stage.extras.clear();
  stage.model.visible = true;

  for (const [i, scene] of scenes.entries()) {
    // An arrow only helps when there's something to attach to.
    const news = new Set(scene.arriving.map((a) => a.part)), arrows = scene.shown?.size > 1 ? scene.arriving.filter((a) => a.from.length()) : [];
    // Parts already in place go pale, so the new ones stand out.
    if (arrows.length) for (const p of stage.parts.values()) {
      if (news.has(p)) { p.lines.material.color.set(ACCENT); p.lines.material.opacity = 1; } else { p.mesh.material.color.lerp(new THREE.Color('#fff'), 0.55); p.lines.material.opacity = 0.3; }
    }
    arrange(stage, scene, 0);
    const home = corners(stage);
    const out = !arrows.length ? 0 : scene.joins ? 0.9 : 0.7;
    arrange(stage, scene, out);
    const g = paint([...home, ...corners(stage)], scene.view);
    for (const a of arrows) {
      const { part, from, own } = a, alone = own.length() > 1;
      part.geometry.computeBoundingBox();
      const middle = part.geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(part.node.matrixWorld);
      // Parts that meet each other first point at each other. The one they meet points home.
      const way = alone ? own.clone().multiplyScalar(ease(out * 2 - 1)) : offset({ from, own }, scene, out);
      arrow(g, flatten(stage, middle), flatten(stage, middle.clone().sub(way)));
    }
    for (const p of stage.parts.values()) { p.mesh.material.color.set(p.data.color); p.lines.material.color.set(stage.edgeColor); p.lines.material.opacity = 0.55; }
    await save(`step-${i + 1}`);
  }
  // The end result, opened up or from behind, so it isn't the cover picture again.
  for (const p of stage.parts.values()) p.node.visible = true;
  pose(moving.length ? { ...rest, [moving[0]]: rest[moving[0]] + (away[moving[0]] - rest[moving[0]]) * 0.6 } : undefined);
  paint(corners(stage), moving.length ? standard : { ...standard, turn: standard.turn + Math.PI * 0.8 });
  await save('done');
  stage.scene.background = background;
  pose();
}

function flatten(stage, point) {
  const p = point.clone().project(stage.camera);
  return [((p.x + 1) / 2) * PAGE[0], ((1 - p.y) / 2) * PAGE[1]];
}
function arrow(g, [ax, ay], [bx, by]) {
  const length = Math.hypot(bx - ax, by - ay);
  if (length < 45) return;   // coming straight at the reader
  const head = Math.min(46, length * 0.45), [ux, uy] = [(bx - ax) / length, (by - ay) / length];
  for (const [color, extra] of [['#fff', 14], [ACCENT, 0]]) {
    g.strokeStyle = g.fillStyle = color;
    g.lineWidth = 15 + extra;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(ax, ay);
    g.lineTo(bx - ux * head, by - uy * head);
    g.stroke();
    g.beginPath();
    g.moveTo(bx, by);
    g.lineTo(bx - ux * head - uy * head * 0.55, by - uy * head + ux * head * 0.55);
    g.lineTo(bx - ux * head + uy * head * 0.55, by - uy * head - ux * head * 0.55);
    g.closePath();
    g.fill();
    if (extra) { g.lineWidth = extra; g.stroke(); }
  }
}

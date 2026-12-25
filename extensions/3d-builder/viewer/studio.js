// Makes the pictures and the turning GIF for a publish kit, off screen, so the view the user sees never moves.
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { Stage, THREE, VIEWS } from './stage.js';

const PICTURE = [1600, 1200], GIF = [960, 720];
const TURN = { frames: 90, delay: 60 };   // about five and a half seconds per turn

/** Let the page breathe. Unlike a timer, this isn't slowed down when the page is in the background. */
const breathe = () => new Promise((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); resolve(); }; c.port2.postMessage(0); });
const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

/** Where each part's outer corners are right now. */
function corners(stage) {
  const out = [];
  for (const p of stage.parts.values()) {
    p.geometry.computeBoundingBox();
    const { min, max } = p.geometry.boundingBox;
    for (let i = 0; i < 8; i++) out.push(new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(p.node.matrixWorld));
  }
  return out;
}

/**
 * Aim so every view fits the picture, as close as possible. views: [{ points, direction }].
 * Returns a function that puts the camera, and a light over its shoulder, in one of the directions.
 */
function camera(stage, views) {
  const box = new THREE.Box3().setFromPoints(views.flatMap((v) => v.points));
  const tall = Math.tan(THREE.MathUtils.degToRad(stage.camera.fov / 2)) * 0.9, wide = tall * stage.camera.aspect;
  const axes = views.map(({ direction: d, points }) => { const right = new THREE.Vector3(0, 0, 1).cross(d).normalize(); return { d, points, right, up: d.clone().cross(right) }; });
  const o = new THREE.Vector3();
  const distance = (middle) => {
    let back = 0;
    for (const { d, points, right, up } of axes) for (const p of points) {
      o.subVectors(p, middle);
      back = Math.max(back, o.dot(d) + Math.max(Math.abs(o.dot(right)) / wide, Math.abs(o.dot(up)) / tall));
    }
    return back;
  };
  // Nudge the aim until no small move lets the camera come closer.
  let middle = box.getCenter(new THREE.Vector3()), back = distance(middle);
  const nudges = views.length === 1 ? [axes[0].right, axes[0].up] : [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  for (let step = back / 8; step > back / 500;) {
    const better = nudges.flatMap((n) => [step, -step].map((s) => middle.clone().addScaledVector(n, s))).map((m) => ({ m, back: distance(m) })).sort((a, b) => a.back - b.back)[0];
    if (better.back < back - 1e-6) { middle = better.m; back = better.back; } else step /= 2;
  }
  Object.assign(stage.camera, { near: Math.max(back / 200, 0.1), far: back * 30 });
  stage.camera.updateProjectionMatrix();
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  stage.light(sphere);
  stage.ground.position.z = box.min.z - 0.02;
  return (d) => {
    stage.camera.position.copy(middle).addScaledVector(d, back);
    stage.camera.lookAt(middle);
    const ahead = new THREE.Vector3(d.x, d.y, 0).normalize(), left = new THREE.Vector3(d.y, -d.x, 0).normalize();
    stage.sun.position.copy(sphere.center).addScaledVector(ahead.addScaledVector(left, 0.55).add(new THREE.Vector3(0, 0, 0.9)).normalize(), sphere.radius * 4.4);
  };
}

/** Draw at twice the size and shrink, which keeps thin edges smooth. */
function shot(stage, [w, h], pad) {
  stage.render();
  Object.assign(pad, { width: w, height: h });
  const g = pad.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(stage.canvas, 0, 0, w, h);
  return g;
}
function resize(stage, [w, h]) {
  stage.renderer.setSize(w * 2, h * 2, false);
  stage.camera.aspect = w / h;
  stage.camera.updateProjectionMatrix();
}

/**
 * send(name, blob) stores one picture; progress(text) says how far along it is.
 * cover is { direction, joints }: how the user has the model turned, or nothing for the standard view.
 */
export async function shoot({ model, layout, bed, cover }, send, progress) {
  const stage = new Stage(document.createElement('canvas'), { studio: true }), pad = document.createElement('canvas');
  try {
    stage.setModel(model);
    stage.grid.visible = false;
    const rest = { ...stage.joints }, moving = Object.keys(rest).filter((i) => model.joints[i].max > model.joints[i].min);
    const away = Object.fromEntries(moving.map((i) => { const { min, max } = model.joints[i]; return [i, max - rest[i] >= rest[i] - min ? max : min]; }));
    const pose = (joints = rest, explode = 0) => { Object.assign(stage, { joints: { ...joints }, explode }); stage.pose(); };
    const aim = (...v) => new THREE.Vector3(...v).normalize();
    const standard = aim(...VIEWS.iso);

    // ---------- stills ----------
    const stills = [
      ['cover', cover?.direction ? aim(...cover.direction) : standard, () => pose({ ...rest, ...cover?.joints })],
      ['front', aim(0, -1, 0.18), pose], ['side', aim(1, 0, 0.18), pose], ['back', aim(...VIEWS.back), pose], ['top', aim(...VIEWS.top), pose],
      ...moving.slice(0, 3).map((i) => [`moved-${slug(model.joints[i].name || 'part') || 'part'}`, standard, () => pose({ ...rest, [i]: away[i] })]),
      ...(model.parts.length > 1 && model.parts.some((p) => p.explode.some(Boolean)) ? [['parts', standard, () => pose(rest, 1)]] : []),
      ...layout.map((plate, n) => [layout.length > 1 ? `plate-${n + 1}` : 'plate', aim(-0.35, -1, 1.15), plate]),
    ];
    resize(stage, PICTURE);
    for (const [n, [name, direction, setUp]] of stills.entries()) {
      progress(`Making pictures (${n + 1} of ${stills.length})…`);
      let points;
      if (Array.isArray(setUp)) {
        stage.extras.clear();
        stage.extras.add(stage.makeBed(setUp, bed));
        const tallest = Math.max(...setUp.map((i) => stage.parts.get(i.id).data.print.size[2]));
        points = [0, bed[0]].flatMap((x) => [0, bed[1]].flatMap((y) => [-3, tallest].map((z) => new THREE.Vector3(x, y, z))));
      } else { setUp(); points = corners(stage); }
      stage.model.visible = !Array.isArray(setUp);
      camera(stage, [{ points, direction }])(direction);
      shot(stage, PICTURE, pad);
      const blob = await new Promise((resolve) => pad.toBlob(resolve, 'image/png'));
      await send(`${String(n + 1).padStart(2, '0')}-${name}.png`, blob);
    }
    stage.extras.clear();
    stage.model.visible = true;

    // ---------- turning around ----------
    resize(stage, GIF);
    const start = Math.atan2(standard.y, standard.x), level = Math.hypot(standard.x, standard.y);
    const directions = Array.from({ length: TURN.frames }, (_, f) => {
      const a = start + (f / TURN.frames) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(a) * level, Math.sin(a) * level, standard.z);
    });
    /** Anything that moves does so during the turn, one joint after another, and ends where it began. */
    const joints = (f) => {
      const t = (f / TURN.frames) * moving.length, i = moving[Math.floor(t)];
      if (i === undefined) return rest;
      return { ...rest, [i]: rest[i] + (away[i] - rest[i]) * (1 - Math.cos((t % 1) * Math.PI * 2)) / 2 };
    };
    const move = camera(stage, directions.map((direction, f) => { pose(joints(f)); return { points: corners(stage), direction }; }));
    const frame = (f) => { pose(joints(f)); move(directions[f]); return shot(stage, GIF, pad).getImageData(0, 0, ...GIF).data; };

    progress('Making the GIF…');
    const size = GIF[0] * GIF[1] * 4, samples = new Uint8ClampedArray(size * 6);
    for (let s = 0; s < 6; s++) samples.set(frame(Math.floor((s * TURN.frames) / 6)), s * size);
    const palette = quantize(samples, 256);   // one set of colors for every frame, so nothing flickers
    const gif = GIFEncoder();
    for (let f = 0; f < TURN.frames; f++) {
      gif.writeFrame(applyPalette(frame(f), palette), ...GIF, { palette: f ? undefined : palette, delay: TURN.delay });
      if (f % 10 === 0) progress(`Making the GIF (${Math.round((f / TURN.frames) * 100)}%)…`);
      await breathe();
    }
    gif.finish();
    await send('orbit.gif', new Blob([gif.bytes()], { type: 'image/gif' }));
  } finally {
    stage.renderer.dispose();
    stage.renderer.forceContextLoss();
  }
}

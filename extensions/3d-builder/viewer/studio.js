// Makes the pictures, turning GIF, step pictures and movie for a publish kit, off screen, so the view the user sees never moves.
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { film, pages } from './film.js';
import { aim, breathe, corners, draw, fit, place, resize, toBlob } from './lens.js';
import { Stage, THREE, VIEWS } from './stage.js';
import { SHORT } from './steps.js';

const PICTURE = [1600, 1200], GIF = [960, 720];
const TURN = { frames: 90, delay: 60 };   // about five and a half seconds per turn

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

/**
 * send(name, blob) stores one picture; progress(text) says how far along it is.
 * cover is { direction, joints }: how the user has the model turned, or nothing for the standard view.
 * sendFilm(name, blob) takes the movies in runs, if they're wanted: "film", and "film-short" if that one is long. words is { title, summary }.
 * Returns { filmErrors }, by name.
 */
export async function shoot({ model, layout, bed, cover, words }, send, sendFilm, progress) {
  const stage = new Stage(document.createElement('canvas'), { studio: true }), pad = document.createElement('canvas');
  try {
    stage.setModel(model);
    stage.grid.visible = false;
    const rest = { ...stage.joints }, moving = Object.keys(rest).filter((i) => model.joints[i].max > model.joints[i].min);
    const away = Object.fromEntries(moving.map((i) => { const { min, max } = model.joints[i]; return [i, max - rest[i] >= rest[i] - min ? max : min]; }));
    const pose = (joints = rest, explode = 0) => { Object.assign(stage, { joints: { ...joints }, explode }); stage.pose(); };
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
      place(stage, fit(stage, [{ points, direction }]), direction);
      draw(stage, PICTURE, pad);
      await send(`${String(n + 1).padStart(2, '0')}-${name}.png`, await toBlob(pad, 'image/png'));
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
    const frameFit = fit(stage, directions.map((direction, f) => { pose(joints(f)); return { points: corners(stage), direction }; }));
    const small = document.createElement('canvas');
    small.getContext('2d', { willReadFrequently: true });
    const frame = (f) => { pose(joints(f)); place(stage, frameFit, directions[f]); return draw(stage, GIF, small).getImageData(0, 0, ...GIF).data; };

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

    // ---------- putting it together ----------
    if (!model.steps.length) return {};
    pose();
    const set = { model, pose, rest, moving, away, standard: { turn: start, lift: Math.asin(standard.z) } };
    await pages(stage, set, send, progress);
    if (!sendFilm) return {};
    // The rest of the kit is still worth having if the movie can't be made.
    const filmErrors = {}, record = async (name, short) => {
      try { return await film(stage, set, words, (run) => sendFilm(name, run), progress, short); } catch (e) { console.error(e); filmErrors[name] = e.message; return 0; }
    };
    if (await record('film', false) > SHORT) await record('film-short', true);
    return { filmErrors };
  } finally {
    stage.renderer.dispose();
    stage.renderer.forceContextLoss();
  }
}

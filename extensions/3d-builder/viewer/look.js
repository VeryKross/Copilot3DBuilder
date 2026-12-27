// Pictures for Copilot. Drawn off screen, so they don't depend on what the page shows or whether it has finished loading, and never disturb it.
import { sentence, tryGrips } from './gripping.js';
import { HandView, handOf } from './handview.js';
import { aim, breathe, corners, draw, fit, place, resize } from './lens.js';
import { Stage, THREE, VIEWS } from './stage.js';

const PICTURE = [1400, 1050], CELL = [640, 520], WORDS = 74;     // CELL is one hand in a sheet of them, with this much room for its caption

/** Draw a model from a set angle, and return it as a PNG data URL. */
export function look(model, { view = 'iso', explode = 0, section, joints = {} }) {
  const stage = new Stage(document.createElement('canvas'), { studio: true }), towards = VIEWS[view] || VIEWS.iso;
  try {
    stage.setModel(model);
    stage.grid.visible = false;
    stage.explode = explode;
    model.joints.forEach((j, i) => { if (i in stage.joints && Number.isFinite(joints[j.name])) stage.joints[i] = Math.min(Math.max(joints[j.name], j.min), j.max); });
    stage.pose();
    // Take away the half nearest the camera, so the cut always faces it.
    if (section) stage.setSection({ axis: section, t: 0.5, flip: towards['xyz'.indexOf(section)] < 0 });
    resize(stage, PICTURE);
    const direction = aim(...towards);
    place(stage, fit(stage, [{ points: corners(stage), direction }]), direction);
    return draw(stage, PICTURE, document.createElement('canvas')).canvas.toDataURL('image/png');
  } finally {
    stage.renderer.dispose();
    stage.renderer.forceContextLoss();
  }
}

/** Try the places a design is held in people's hands. picture adds a sheet showing each hand, as a PNG data URL. */
export async function handTest(model, { grips = model.grips, sizes, sides, picture }) {
  const stage = new Stage(document.createElement('canvas'), { studio: true });
  try {
    stage.setModel(model);
    const parts = [...stage.parts.values()].map((p) => ({ id: p.id, name: p.data.name, geometry: p.geometry })), tried = await tryGrips({ model, parts, handOf, grips, sizes, sides, rest: breathe });
    const image = picture && handSheet(stage, tried);
    return { tried: tried.map(({ plans, ...facts }) => facts), image };
  } finally {
    stage.renderer.dispose();
    stage.renderer.forceContextLoss();
  }
}

function handSheet(stage, tried) {
  const [w, h] = CELL, cells = tried.flatMap((t) => t.plans.map((p, i) => ({ ...p, t, facts: t.hands[i] }))).slice(0, 12), across = Math.min(3, cells.length), sheet = document.createElement('canvas'), pad = document.createElement('canvas'), floor = stage.bounds.min.z;
  Object.assign(sheet, { width: across * w, height: Math.ceil(cells.length / across) * (h + WORDS) });
  const g = sheet.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, sheet.width, sheet.height);
  stage.grid.visible = false;
  resize(stage, CELL);
  cells.forEach(({ hand, plan, t, facts }, i) => {
    const x = (i % across) * w, y = Math.floor(i / across) * (h + WORDS), all = corners(stage);
    let view, points = all, direction = aim(...VIEWS.iso);
    if (!plan.problem) {
      const at = plan.matrix.clone().premultiply(new THREE.Matrix4().makeTranslation(0, 0, floor)), centre = plan.centre.clone().add(new THREE.Vector3(0, 0, floor)), near = (p) => p.distanceTo(centre) < 150;
      view = new HandView(hand);
      view.pose(plan.angles);
      view.tint(plan.fingers);
      view.place(at);
      stage.root.add(view.group);
      points = [...all.filter(near), ...hand.rods(plan.angles).flatMap((r) => [r.from, r.to].map((p) => p.clone().applyMatrix4(at))).filter(near)];
      // Look back at the fingertips, a little from outside and above, where nothing hides how they sit.
      const middle = new THREE.Vector3().setFromMatrixPosition(at), out = middle.clone().sub(stage.bounds.getCenter(new THREE.Vector3())).setZ(0).normalize();
      direction = new THREE.Vector3(0, 1, 0).transformDirection(at).setZ(0).normalize().addScaledVector(out, 0.55).add(new THREE.Vector3(0, 0, 0.4)).normalize();
    }
    place(stage, fit(stage, [{ points, direction }]), direction);
    draw(stage, CELL, pad);
    g.drawImage(pad, x, y);
    view?.dispose();
    g.fillStyle = '#1d2126';
    g.font = '600 20px system-ui, sans-serif';
    g.fillText(`${t.name}, ${facts.hand} hand`, x + 16, y + h + 28);
    g.font = '16px system-ui, sans-serif';
    g.fillText(sentence(facts).replace(/^.*? hand /, '').replace(/^./, (c) => c.toUpperCase()), x + 16, y + h + 54, w - 32);
  });
  return sheet.toDataURL('image/png');
}

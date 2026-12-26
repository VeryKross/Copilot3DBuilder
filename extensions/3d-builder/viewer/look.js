// Pictures for Copilot. Drawn off screen, so they don't depend on what the page shows or whether it has finished loading, and never disturb it.
import { aim, corners, draw, fit, place, resize } from './lens.js';
import { Stage, VIEWS } from './stage.js';

const PICTURE = [1400, 1050];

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

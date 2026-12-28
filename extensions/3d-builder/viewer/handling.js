// The hand in Try it: follows the pointer, takes hold where you click, and carries things about.
import { planGrip, Space } from './grip.js';
import { OPEN } from './hand.js';
import { HandView, handOf } from './handview.js';
import { breathe } from './lens.js';
import { THREE } from './stage.js';
import { ease } from './steps.js';

const REACH = 0.45, OPENING = 0.3;     // seconds to take hold, and to let go

export class Handling {
  state = 'away';                      // away, hover, reaching, holding, leaving
  grip = null;
  tip = { away: 0, side: 0 };
  changed = () => {};                  // called when it takes hold or lets go

  constructor(play, stage) { this.play = play; this.stage = stage; }

  /** Use this hand from now on. */
  async wear(side, size) {
    const hand = await handOf(side, size);
    if (this.gone) return;
    this.letGo();
    this.view?.dispose();
    this.view = new HandView(hand);
    this.stage.root.add(this.view.group);
    this.away();
  }

  away() { this.over = false; if (this.state === 'hover' || this.state === 'away') { this.state = 'away'; if (this.view) this.view.group.visible = false; } }

  // ---------- following the pointer ----------

  /** Hold the open hand just in front of what's under the pointer, fingers away from the viewer. */
  hover(x, y) {
    this.over = true;                  // the pointer is on the view, whatever the hand is busy with
    if (!this.view || !['away', 'hover'].includes(this.state)) return;
    const { stage } = this, hit = stage.pick(x, y), { ray } = stage.aim(x, y), root = stage.root;
    const point = hit?.point.clone() ?? ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1).transformDirection(root.matrixWorld), 0), new THREE.Vector3());
    if (!point || point.distanceTo(stage.controls.target) > stage.size * 3 + 300) return this.away();
    root.worldToLocal(point);
    const eye = root.worldToLocal(stage.camera.position.clone()), ahead = point.clone().sub(eye).normalize(), up = new THREE.Vector3(0, 0, 1);
    const right = ahead.clone().cross(up).normalize(), { thumbSide } = this.view.hand;
    if (!right.lengthSq()) right.set(1, 0, 0);
    // A right hand comes in from the right, palm down and turned a little inwards.
    const fingers = ahead.clone().setZ(Math.min(ahead.z, 0) * 0.6 - 0.15).normalize().addScaledVector(right, 0.35 * thumbSide).normalize();
    const back = up.clone().addScaledVector(fingers, -up.dot(fingers)).addScaledVector(right, -0.45 * thumbSide).normalize();
    const across = fingers.clone().cross(back).normalize(), matrix = new THREE.Matrix4().makeBasis(across, fingers, across.clone().cross(fingers));
    const pinch = this.view.hand.spots('index', ...OPEN.index).at, tips = new THREE.Vector3(pinch.at(-3), pinch.at(-2) + 12, pinch.at(-1) - 6).applyMatrix4(matrix);
    matrix.setPosition(point.addScaledVector(ahead, -22).sub(tips));
    const low = Math.min(...this.view.hand.rods(OPEN).flatMap((r) => [r.from, r.to].map((p) => p.clone().applyMatrix4(matrix).z - r.radius)));
    if (low < 2) matrix.premultiply(new THREE.Matrix4().makeTranslation(0, 0, 2 - low));
    this.state = 'hover';
    this.view.group.visible = true;
    this.view.ghost(true);
    this.view.place(matrix);
    this.at = matrix;
  }

  // ---------- taking hold ----------

  async take(hit) {
    const { stage, play, view } = this, { root } = stage, body = play.partBody.get(hit.part.id);
    this.state = 'reaching';
    this.view.group.visible = true;
    view.ghost(false);
    const parts = [...stage.parts.values()].filter((p) => p.node.visible).map((p) => ({ id: p.id, name: p.data.name, geometry: p.geometry, matrix: p.node.matrix.clone() }));
    const point = root.worldToLocal(hit.point.clone()), eye = root.worldToLocal(stage.camera.position.clone()), start = play.placeOf(body);
    const normal = hit.normal.clone().transformDirection(root.matrixWorld.clone().invert());
    if (normal.dot(point.clone().sub(eye)) > 0) normal.negate();
    const plan = await planGrip({ space: new Space(parts, point), hand: view.hand, hit: { point, normal }, held: new Set(body.parts), person: eye, rest: breathe });
    if (this.gone || this.view !== view) return null;
    if (plan.problem) { this.state = 'hover'; this.away(); return plan; }
    this.grip = plan;
    this.hit = hit;
    this.body = body;
    this.middle = plan.centre.clone().applyMatrix4(play.placeOf(body).invert());     // where it's held, on the design
    this.rel = start.invert().multiply(plan.matrix);
    this.move = { from: (this.at ?? plan.matrix).clone(), t: 0, for: REACH, angles: view.angles };
    view.tint(plan.fingers);
    return plan;
  }

  /** Carry it: how far the pointer has moved since it was pressed, in mm. */
  drag(shift) {
    if (this.state === 'holding') this.play.carry.goal.copy(this.from).addScaledVector(shift, 1);
    else this.early = shift;
  }
  /** Remember where a drag starts. */
  press() { this.early = null; if (this.state === 'holding') this.from = this.play.carry.goal.clone(); }

  /** Where the held thing is, for working out how a pointer movement should move it. */
  get spot() { return this.state === 'holding' ? this.play.carry.aim : this.grip?.centre ?? null; }

  holds(id) { return this.state === 'holding' && this.body.parts.includes(id); }

  /** Tip what's held: away from the hand like pouring, or over to the side like drinking. In degrees. */
  turn(which, deg) {
    this.tip[which] = deg;
    if (this.state !== 'holding') return;
    const rad = Math.PI / 180, up = new THREE.Vector3(0, 0, 1), { out } = this, q = new THREE.Quaternion();
    q.setFromAxisAngle(up.clone().cross(out), this.tip.away * rad).multiply(new THREE.Quaternion().setFromAxisAngle(out, this.tip.side * rad));
    this.play.carry.turn.copy(q.multiply(this.level));
  }

  letGo() {
    this.tip = { away: 0, side: 0 };
    if (this.state !== 'holding') return;
    this.play.drop();
    const at = this.view.group.matrix.clone(), away = new THREE.Vector3().setFromMatrixColumn(at, 2).multiplyScalar(45).add(new THREE.Vector3(0, 0, 25));
    this.move = { from: at, to: new THREE.Matrix4().makeTranslation(away).multiply(at), t: 0, for: OPENING, angles: this.view.angles };
    this.state = 'leaving';
    this.view.tint();
    this.grip = null;
    this.changed();
  }

  // ---------- each frame ----------

  frame(seconds) {
    const { view, move, play } = this;
    if (!view) return;
    if (this.state === 'reaching' && this.grip) {
      const t = (move.t += seconds / move.for), to = play.placeOf(this.body).multiply(this.rel), off = new THREE.Vector3().setFromMatrixColumn(to, 2);
      // In over the back of the hand first, then close.
      const near = new THREE.Matrix4().makeTranslation(off.multiplyScalar(30 * (1 - ease((t - 0.35) / 0.45)))).multiply(to);
      view.place(mix(move.from, near, ease(t / 0.55)));
      view.towards(move.angles, this.grip.angles, ease((t - 0.4) / 0.6));
      if (t >= 1) this.hold();
    } else if (this.state === 'holding') view.place(play.placeOf(this.body).multiply(this.rel));
    else if (this.state === 'leaving') {
      const t = (move.t += seconds / move.for);
      view.place(mix(move.from, move.to, ease(t)));
      view.towards(move.angles, OPEN, ease(t * 1.6));
      if (t >= 1) { this.state = 'hover'; this.at = move.to; if (this.over) view.ghost(true); else this.away(); }
    }
  }

  hold() {
    const { play, grip, view } = this;
    view.pose(grip.angles);
    const centre = play.placeOf(this.body).multiply(this.rel).multiply(grip.matrix.clone().invert());   // the grip may have been nudged since it was planned
    play.hold(this.body, this.rel, view.hand.rods(grip.angles), grip.centre.clone().applyMatrix4(centre));
    const load = play.middleOf(this.body), out = load.sub(play.carry.aim).setZ(0);
    this.out = out.length() > 4 ? out.normalize() : new THREE.Vector3().setFromMatrixColumn(view.group.matrix, 1).setZ(0).normalize();
    this.level = play.carry.turn.clone();
    this.state = 'holding';
    this.from = play.carry.goal.clone();
    if (this.early) this.drag(this.early);
    this.changed();
  }

  dispose() { this.gone = true; this.view?.dispose(); }
}

function mix(a, b, t) {
  const [p, q, s] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()], [u, v] = [new THREE.Vector3(), new THREE.Quaternion()];
  a.decompose(p, q, s);
  b.decompose(u, v, s);
  return new THREE.Matrix4().compose(p.lerp(u, t), q.slerp(v, t), new THREE.Vector3(1, 1, 1));
}

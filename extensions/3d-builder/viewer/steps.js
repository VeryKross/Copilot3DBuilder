// How a design goes together, step by step. Shared by the Assemble tab, the movie and the PDF.
import * as THREE from 'three';

export const ease = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };

/**
 * What each step adds, and how it gets there: [{ title, text, shown, arriving, joins }].
 * shown is the ids on screen, or null before anything is placed.
 * arriving is [{ part, from, own }]: how far off it starts, and how much of that it closes by itself to meet a part arriving with it.
 * joins says whether any do that. Those meet first, then move into place together.
 */
export function assembly(stage, model) {
  const placed = new Set(), mentioned = new Set(model.steps.flatMap((s) => s.parts)), boxes = new Map();
  const loose = model.parts.map((p) => p.id).filter((id) => !mentioned.has(id));
  const explode = (part) => new THREE.Vector3(...part.data.explode);
  const box = (part) => {
    if (!boxes.has(part)) { part.geometry.computeBoundingBox(); boxes.set(part, part.geometry.boundingBox.clone().applyMatrix4(part.assembled).expandByScalar(0.3)); }
    return boxes.get(part);
  };
  const touching = (a, b) => a !== b && box(a).intersectsBox(box(b));
  const shortest = (list) => list.reduce((a, b) => (b.length() < a.length() - 1e-6 ? b : a));

  return model.steps.map((step) => {
    const before = [...placed, ...(placed.size ? loose : [])].map((id) => stage.parts.get(id));
    const arriving = [...new Set(step.parts)].filter((id) => !placed.has(id)).map((id) => {
      const part = stage.parts.get(id), own = new THREE.Vector3();
      if (step.come_from) return { part, own, from: new THREE.Vector3(...step.come_from) };
      // Offsets are given for the whole design pulled apart. What matters here is the way it comes apart from what it joins:
      // a pin pulled up and out along with a panel still slides straight into that panel.
      const whole = explode(part), from = shortest([whole, ...before.filter((b) => touching(part, b)).map((b) => whole.clone().sub(explode(b))).filter((v) => v.length() > 1)]);
      if (from !== whole) from.setLength(Math.max(from.length(), stage.size * 0.18));
      if (!from.length() && before.length) from.set(0, 0, stage.size * 0.5);   // nothing says where it comes from, so lower it in
      return { part, from, own };
    });
    if (!step.come_from) {
      const settled = [];
      for (const a of [...arriving].sort((x, y) => x.from.length() - y.from.length())) {
        const apart = (b) => explode(a.part).sub(explode(b.part));
        const [lead] = settled.filter((b) => b.from.length() && touching(a.part, b.part)).map((b) => b.lead || b)
          .filter((b) => apart(b).length() < a.from.length() - 1e-6).sort((x, y) => apart(x).length() - apart(y).length());
        if (lead) { a.lead = lead; a.own.copy(apart(lead)); a.from.addVectors(lead.from, a.own); }
        settled.push(a);
      }
    }
    for (const id of step.parts) placed.add(id);
    return { title: step.title, text: step.text, arriving, joins: arriving.some((a) => a.own.length() > 1), shown: placed.size ? new Set([...placed, ...loose]) : null };
  });
}

/** How far a part is from its place, with out going from 1 (where it starts) to 0 (home). */
export function offset({ from, own }, { joins }, out) {
  if (!joins) return from.clone().multiplyScalar(ease(out));
  return from.clone().sub(own).multiplyScalar(ease(out * 2)).addScaledVector(own, ease(out * 2 - 1));
}

/** Room for the whole design and everywhere its parts start from, so the camera can stay put while it goes together. */
export function reach(stage, model) {
  const box = stage.bounds.clone();
  for (const { arriving } of assembly(stage, model)) for (const { part, from } of arriving) {
    part.geometry.computeBoundingBox();
    box.union(part.geometry.boundingBox.clone().applyMatrix4(part.assembled).translate(from));
  }
  return box;
}

/** Move a step's arriving parts to where they are at that moment. */
export function moveParts(stage, step, out) {
  for (const a of step.arriving) a.part.node.matrix.makeTranslation(offset(a, step, out)).multiply(a.part.assembled);
  stage.model.updateMatrixWorld(true);
}

/** Some sites limit how long a video can be. MakerWorld refused a 77-second one in December 2026, and doesn't publish its limit. */
export const SHORT = 29;
/** Share out the short movie's time: more for steps with more to see. With very many steps, those where nothing moves are left out. */
export function shorten(scenes, seconds) {
  const moves = (s) => s.arriving.some((a) => a.from.length()), weight = (s) => (s.joins ? 1.5 : moves(s) ? 1 : 0.6);
  const unit = (list) => Math.min(3.6, seconds / list.reduce((n, s) => n + weight(s), 0));
  const kept = unit(scenes) < 2 && scenes.some(moves) ? scenes.filter(moves) : scenes;
  return kept.map((s) => ({ ...s, text: '', number: scenes.indexOf(s) + 1, seconds: weight(s) * unit(kept) }));
}

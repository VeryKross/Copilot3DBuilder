// Makes a FreeCAD file whose variables are a design's sizes. Nothing is handed over until every size has been tried in it.
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const LIMIT = 20 * 60_000;       // for all of it
const EACH = 2e9;                // bytes a FreeCAD may need for a detailed design
/** How many settings to try at once. */
const teamSize = () => Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 4), Math.floor(os.freemem() / EACH)));

const list = (names) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
const once = (many) => [...new Set(many)];

/** Say why there's no file: a sentence for the user, and in detail, enough for Copilot to do something about it. */
export function refusal(problems, file = 'design.py') {
  const kinds = new Set(problems.map((p) => p.kind)), parts = once(problems.map((p) => p.part).filter(Boolean)), named = list(parts) || 'This design';
  const off = once(problems.filter((p) => p.switch).map((p) => p.switch)), only = problems.every((p) => p.switch);
  const at = (p) => (p.function ? `, in ${p.function}${p.line ? `() at line ${p.line} of ${file}` : ''}` : p.line ? `, at line ${p.line} of ${file}` : '');
  let message, advice;
  if (kinds.has('mesh')) {
    message = 'This design is sculpted rather than drawn from sizes, so it isn\'t suited to FreeCAD variables. STEP and STL still work.';
    advice = 'It works out its own mesh. That\'s expected for organic and artistic designs, so stop here. Don\'t rework the design for this.';
  } else if (kinds.has('none')) {
    message = 'This design has no sizes that could be changed in FreeCAD, so STEP gives you just as much.';
    advice = 'Every size is a count or an on/off switch, or there are none.';
  } else if (kinds.has('slow')) {
    message = `Making this file took more than ${LIMIT / 60_000} minutes, so it was stopped.`;
    advice = 'The design is too detailed to try at every size. Fewer or simpler features would help.';
  } else if (kinds.has('mismatch')) {
    const settings = once(problems.map((p) => p.setting));
    message = `The FreeCAD version didn't match this design with ${settings[0]}${settings.length > 1 ? `, and in ${settings.length - 1} other setting${settings.length > 2 ? 's' : ''}` : ''}, so it wasn't saved. Ask Copilot to look into it.`;
    advice = 'The file was built, but it isn\'t the same shape when its variables change. A choice that depends on a size can\'t be followed: min() and max() can, and a fillet or chamfer may shrink to nothing.';
  } else if (only) {
    message = `${named} can't be changed by size. Turn off "${list(off)}" on the Design tab, then try again.`;
    advice = 'Only what the switch adds is in the way.';
  } else if ([...kinds].every((k) => k === 'file')) {
    message = `${named} ${parts.length > 1 ? 'come' : 'comes'} from an imported file, so there are no sizes for FreeCAD to change. STEP still works.`;
    advice = 'An imported shape has no sizes behind it.';
  } else {
    message = `${named} ${parts.length > 1 ? 'are' : 'is'} made in a way that 3D Builder can't write as adjustable FreeCAD features yet, so no file was saved. Ask Copilot to look into it.`;
    advice = 'For an engineering design, this is a gap worth closing: draw it another way with what kit.md lists under "FreeCAD with variables", or tell the user that 3D Builder has to learn this operation.';
  }
  const lines = problems.map((p) => `- ${p.part ?? 'The whole design'}: ${p.kind === 'mismatch' ? `${p.off}, with ${p.setting}` : p.what}${at(p)}${p.switch ? `. It's only there because "${p.switch}" is on` : ''}${p.why?.length ? `. Likely why: ${once(p.why).slice(0, 4).join('; ')}` : ''}`);
  return Object.assign(new Error(message), { status: 422, detail: `No FreeCAD file was saved.\n${once(lines).slice(0, 25).join('\n')}\n${advice}` });
}

/**
 * worker() starts a FreeCAD process. It's converted in one of its own, as that swaps modules while it works, and tried in others that never load the converter.
 * said(done, of) is called as sizes are tried. Returns what was left fixed, and how many settings were tried.
 */
export async function makeVariables({ worker, src, out, said = () => {} }) {
  const until = Date.now() + LIMIT, tmp = await fsp.mkdtemp(path.join(os.tmpdir(), '3db-fcstd-')), file = path.join(tmp, 'model.FCStd');
  const ask = async (who, op, args) => {
    try { return await who.call(op, args, Math.max(until - Date.now(), 1000)); } catch (e) {
      if (Date.now() >= until - 1000) throw Object.assign(refusal([{ kind: 'slow', what: 'the time limit' }]), { final: true });
      throw e;
    }
  };
  const attempt = async (how) => {
    const maker = worker();
    let made;
    try { made = await ask(maker, 'variables', { ...src, out: file, ...how }); } finally { maker.stop(); }
    if (made.problems) throw refusal(made.problems);
    const { parts, sizes, choices, reads } = made, cases = made.cases, problems = [], skipped = [], of = cases.length;
    let done = 0, flips = null, broke = false, hopeless = false;
    said(0, of);
    const team = Array.from({ length: Math.min(teamSize(), of) }, worker);
    try {
      // Which comes after which is always the same, as a sketch can depend on where it came from.
      await Promise.all(team.map(async (one, n) => {
        for (let i = n; i < of && !hopeless; i += team.length) {
          const next = cases[i];
          const r = await ask(one, 'try_sizes', { file, source: src.source, values: src.values, edits: src.edits, parts, sizes, case: next, choices, reads });
          problems.push(...r.problems);
          if (r.flips) flips ??= next.values;
          broke ||= !!r.broke;
          if (r.skipped) skipped.push(r.skipped);
          // Wrong from the start, or sure to be made again another way, so the rest won't tell more.
          if ((!i && (r.problems.length || r.skipped)) || (r.broke && how.tidy !== false)) hopeless = true;
          said(++done, of);
        }
      }));
    } finally { for (const one of team) one.stop(); }
    if (skipped.some((s) => s.startsWith(`${cases[0].name}:`))) throw Object.assign(new Error('This design has a part that isn\'t a sound solid, so there\'s nothing to compare a FreeCAD file with. See the checks on the Design tab.'), { status: 422, detail: skipped[0] });
    return { fixed: made.fixed, tried: of - skipped.length, skipped, problems, flips, broke, off: hopeless ? Infinity : problems.length };
  };
  try {
    const how = {};
    let made = await attempt(how), last = made;
    // Something that's switched off by its size now, such as a corner radius of zero, was never drawn. Drawing it at a size where it's there may cover both.
    // And merging faces after a join can break a good shape.
    while (made.problems.length) {
      if (last.broke && how.tidy !== false) how.tidy = false;
      else if (last.flips && Object.keys(last.flips).length && !how.shape) how.shape = last.flips;
      else break;
      try { last = await attempt(how); } catch (e) { if (e.final || e.status !== 422) throw e; break; }       // out of time or memory is what the user should hear
      if (last.off < made.off || !last.problems.length) made = last;
    }
    if (made.problems.length) throw refusal(made.problems);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.copyFile(file, out);
    return { fixed: made.fixed, tried: made.tried, skipped: made.skipped };
  } finally { await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
}

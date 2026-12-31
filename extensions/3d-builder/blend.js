// Makes a Blender file of a design, for someone who wants to carry on there. It's reopened and measured before it's handed over.
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const HERE = path.join(import.meta.dirname, 'blender'), LIMIT = 10 * 60_000;
const fail = (status, message, detail) => Object.assign(new Error(message), { status, detail });
export const GET_BLENDER = 'This needs Blender 5.2 or later. It\'s free from blender.org. Install it, then try again.';

/** Run a script in a Blender without a window or the user's own settings. It leaves its answer in a file, as Blender prints all sorts. */
function run(exe, args, answer) {
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, ['-b', '--factory-startup', '--python-exit-code', '1', ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let log = '', late = false;
    for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => { log = (log + d).slice(-6000); });
    const timer = setTimeout(() => { late = true; proc.kill(); }, LIMIT);
    proc.on('error', (e) => { clearTimeout(timer); reject(fail(500, `Blender couldn't start: ${e.message}`)); });
    proc.on('exit', async (code) => {
      clearTimeout(timer);
      try { if (!code) return resolve(JSON.parse(await fsp.readFile(answer, 'utf8'))); } catch { /* it's reported below */ }
      if (/MemoryError|not enough memory|bad_alloc/i.test(log)) return reject(fail(507, 'This PC ran out of memory. Close what you don\'t need, then try again.', log.slice(-800)));
      reject(late ? fail(422, `Blender took more than ${LIMIT / 60_000} minutes, so it was stopped.`) : fail(500, 'Blender couldn\'t make the file, so nothing was saved.', `Blender ended with code ${code}.\n${log.slice(-1500)}`));
    });
  });
}

/** cad is a FreeCAD worker, and src the design. Returns the finer sculpts that were used, or that didn't match. */
export async function makeBlend({ cad, blender, src, out }) {
  if (!blender) throw fail(424, GET_BLENDER);
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), '3db-blend-')), file = path.join(tmp, 'model.blend');
  try {
    await cad.call('hand_over', { ...src, out_dir: tmp }, 300_000);
    const made = await run(blender, ['-P', path.join(HERE, 'make.py'), '--', tmp, file], path.join(tmp, 'made.json'));
    if (made.tooOld) throw fail(424, `${GET_BLENDER} You have ${made.tooOld}.`);
    const { problems, parts, faces } = await run(blender, [file, '-P', path.join(HERE, 'check.py'), '--', tmp], path.join(tmp, 'checked.json'));
    if (problems.length) throw fail(422, 'The Blender file didn\'t match this design, so it wasn\'t saved. Ask Copilot to look into it.', `No Blender file was saved.\n${problems.map((p) => `- ${p}`).join('\n')}`);
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.copyFile(file, out);
    return { parts, faces, finer: made.finer };
  } finally { await fsp.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
}

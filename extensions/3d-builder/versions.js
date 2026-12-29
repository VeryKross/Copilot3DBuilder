// The files a design reads from its source folder, and the copy that each saved version keeps of them.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';

const FOLDER = 'source';
const known = new Map();      // file -> { stamp, hash }, as they can be large and are asked about often

async function hashOf(file) {
  const { size, mtimeMs, ctimeMs } = await fsp.stat(file), stamp = [size, mtimeMs, ctimeMs].join();
  if (known.get(file)?.stamp === stamp) return known.get(file).hash;
  const sum = createHash('sha256');
  for await (const chunk of createReadStream(file)) sum.update(chunk);
  const hash = sum.digest('hex');
  known.set(file, { stamp, hash });
  return hash;
}

async function listing(dir) {
  const root = path.join(dir, FOLDER), all = await fsp.readdir(root, { recursive: true, withFileTypes: true }).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
  return all.map((e) => ({ folder: e.isDirectory(), file: e.isFile(), name: path.relative(root, path.join(e.parentPath, e.name)).replaceAll(path.sep, '/') }))
    .filter(({ name }) => !name.split('/').some((part) => part.startsWith('.') || part === '__pycache__'));
}
const at = (dir, name) => path.join(dir, FOLDER, ...name.split('/'));

/** Every file in a design's source folder, or in a version's, as { name: hash }. */
export async function filesIn(dir) {
  const names = (await listing(dir)).filter((e) => e.file).map((e) => e.name).sort();
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, await hashOf(at(dir, name))])));
}
export const sameFiles = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** Does this design read anything from its source folder? */
export const readsFiles = (text) => /\bsource\s*[/\\'"]/.test(text);

/** When anything in a design's source folder last changed, in ms: also files that were replaced by older ones, added or removed. */
export async function lastChange(dir) {
  const all = await listing(dir);
  if (!all.length) return Infinity;
  const stats = await Promise.all([path.join(dir, FOLDER), ...all.map((e) => at(dir, e.name))].map((p) => fsp.stat(p)));
  return Math.max(...stats.map((s) => Math.max(s.mtimeMs, s.isFile() ? s.ctimeMs : 0)));
}

/** Give a version its own copy. Files that an earlier version already has are shared with it, so they take no more room. */
export async function keepFiles(dir, vdir, earlier) {
  await fsp.rm(path.join(vdir, FOLDER), { recursive: true, force: true });      // left over from a save that didn't finish
  for (const [name, hash] of Object.entries(await filesIn(dir))) {
    const to = at(vdir, name), had = earlier.find((v) => v.files[name] === hash);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await (had ? fsp.link(at(had.dir, name), to) : Promise.reject()).catch(() => fsp.copyFile(at(dir, name), to));      // not every disk can share
  }
  return filesIn(vdir);
}

/** Does a version still have every file it was saved with? */
export const hasFiles = async (vdir, files) => (await Promise.all(Object.keys(files).map((name) => fsp.access(at(vdir, name)).then(() => true, () => false)))).every(Boolean);

/** Put a design's source folder back as it was in a version. Always copies, so later changes can't reach what the version keeps. */
export async function putBack(vdir, dir, files) {
  const now = await filesIn(dir), changed = Object.keys(files).filter((name) => now[name] !== files[name]), beside = (name) => path.join(path.dirname(at(dir, name)), `.${path.basename(name)}.restoring`);
  for (const name of changed) { await fsp.mkdir(path.dirname(at(dir, name)), { recursive: true }); await fsp.copyFile(at(vdir, name), beside(name)); }
  for (const name of Object.keys(now)) if (!(name in files)) await fsp.rm(at(dir, name));      // first, as some disks see A.stl and a.stl as one file
  for (const name of changed) await fsp.rename(beside(name), at(dir, name));
}

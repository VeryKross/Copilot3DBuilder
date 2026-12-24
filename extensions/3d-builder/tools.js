// Finds the desktop programs this plugin drives.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const env = process.env;
const mac = process.platform === 'darwin';
const list = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const first = (files) => files.find((f) => f && fs.existsSync(f)) || null;
const version = (name) => (name.match(/\d+(\.\d+)*/)?.[0] || '0').split('.').map(Number);
const newest = (a, b) => {
  const [x, y] = [version(a), version(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
  return 0;
};

function freecad() {
  if (env.FREECAD_PYTHON) return first([env.FREECAD_PYTHON]);
  if (mac) return first(['/Applications/FreeCAD.app/Contents/Resources/bin/python']);
  const roots = [env.ProgramFiles, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.LOCALAPPDATA].filter(Boolean);
  return first(roots.flatMap((root) => list(root).filter((n) => /^FreeCAD/i.test(n)).sort(newest)
    .map((n) => path.join(root, n, 'bin', 'python.exe'))));
}

function bambu() {
  const exe = first(mac ? ['/Applications/BambuStudio.app/Contents/MacOS/BambuStudio']
    : [env.BAMBU_STUDIO, env.ProgramFiles && path.join(env.ProgramFiles, 'Bambu Studio', 'bambu-studio.exe')]);
  if (!exe) return null;
  const resources = mac ? path.resolve(exe, '..', '..', 'Resources') : path.join(path.dirname(exe), 'resources');
  const data = mac ? path.join(home, 'Library', 'Application Support', 'BambuStudio') : path.join(env.APPDATA || home, 'BambuStudio');
  return { exe, profiles: path.join(resources, 'profiles', 'BBL'), data };
}

const orca = () => first(mac ? ['/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer']
  : [env.ProgramFiles && path.join(env.ProgramFiles, 'OrcaSlicer', 'orca-slicer.exe')]);

/** Looked up each time so installing something doesn't need a restart. */
export const findTools = () => ({ freecad: freecad(), bambu: bambu(), orca: orca() });

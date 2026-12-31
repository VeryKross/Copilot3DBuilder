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

/** A slicer's program, its built-in profiles, and the folder with the user's own settings. */
function slicer(kind, name, exe, folder, data) {
  if (!exe) return null;
  const appData = mac ? path.join(home, 'Library', 'Application Support') : env.APPDATA || home;
  const portable = kind === 'orca' && first([path.join(path.dirname(exe), 'data_dir')]);   // OrcaSlicer's portable copy keeps its settings here
  return {
    kind, name, exe, data: data || portable || path.join(appData, folder),
    resources: path.join(mac ? path.resolve(exe, '..', '..', 'Resources') : path.join(path.dirname(exe), 'resources'), 'profiles'),
  };
}

const bambu = () => slicer('bambu', 'Bambu Studio', first(env.BAMBU_STUDIO ? [env.BAMBU_STUDIO] : mac ? ['/Applications/BambuStudio.app/Contents/MacOS/BambuStudio']
  : [env.ProgramFiles && path.join(env.ProgramFiles, 'Bambu Studio', 'bambu-studio.exe')]), 'BambuStudio', env.BAMBU_STUDIO_DATA);
const orca = () => slicer('orca', 'OrcaSlicer', first(env.ORCA_SLICER ? [env.ORCA_SLICER] : mac ? ['/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer']
  : [env.ProgramFiles && path.join(env.ProgramFiles, 'OrcaSlicer', 'orca-slicer.exe')]), 'OrcaSlicer', env.ORCA_SLICER_DATA);

/** Optional: only the assembly movie needs it. */
function ffmpeg() {
  if (env.FFMPEG) return first([env.FFMPEG]);
  const exe = mac ? 'ffmpeg' : 'ffmpeg.exe';
  // The app can still have the PATH from before it was installed, so look in the usual places too.
  const winget = path.join(env.LOCALAPPDATA || '', 'Microsoft', 'WinGet'), inside = (dir) => { try { return fs.readdirSync(dir).map((d) => path.join(dir, d)); } catch { return []; } };
  const usual = mac ? ['/opt/homebrew/bin', '/usr/local/bin'] : [path.join(winget, 'Links'), 'C:\\ffmpeg\\bin',
    ...inside(path.join(winget, 'Packages')).filter((d) => /ffmpeg/i.test(path.basename(d))).flatMap(inside).map((d) => path.join(d, 'bin'))];
  return first([...(env.PATH || env.Path || '').split(path.delimiter), ...usual].filter(Boolean).map((dir) => path.join(dir.replace(/^"|"$/g, ''), exe)));
}

/** Optional: only a Blender file needs it, and that takes 5.2 or later. A copy whose folder doesn't tell is asked when it's used. */
function blender() {
  if (env.BLENDER) return first([env.BLENDER]);
  if (mac) return first(['/Applications/Blender.app/Contents/MacOS/Blender']);
  const recent = (n) => { const [a, b = 0] = version(n); return a > 5 || (a === 5 && b >= 2); };
  return first([env.ProgramFiles, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean).map((root) => path.join(root, 'Blender Foundation'))
    .flatMap((dir) => list(dir).filter((n) => /^Blender/i.test(n) && recent(n)).sort(newest).map((n) => path.join(dir, n, 'blender.exe')))
    .concat([env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Steam', 'steamapps', 'common', 'Blender', 'blender.exe')]));
}

/** Draws pictures when the canvas isn't on screen. Edge comes with Windows. */
function browser() {
  if (env.BUILDER_BROWSER) return first([env.BUILDER_BROWSER]);
  return first(mac ? ['Microsoft Edge', 'Google Chrome'].map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`)
    : [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean).flatMap((dir) => [path.join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe')]));
}

/** Looked up each time so installing something doesn't need a restart. */
export const findTools = () => ({ freecad: freecad(), bambu: bambu(), orca: orca(), blender: blender(), ffmpeg: ffmpeg(), browser: browser() });

/** Choices that apply to every design, kept outside the plugin so updates don't reset them. */
export const settingsFile = () => path.join(env.COPILOT_HOME || path.join(home, '.copilot'), 'extensions', '3d-builder', 'artifacts', 'settings.json');

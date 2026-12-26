// A browser page with no window, for drawing pictures when the canvas isn't on screen.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const PREFIX = '3db-view-', IDLE = 90_000;

export class HiddenPage {
  /** Open it, or keep it open a while longer. browser is the program to use. */
  async open(browser, url) {
    this.keep();
    if (this.proc) return;
    const proc = this.proc = {};   // taken, so a second call doesn't start another
    await sweep();
    const profile = await fs.mkdtemp(path.join(os.tmpdir(), PREFIX));
    if (this.proc !== proc) return void fs.rm(profile, { recursive: true, force: true });   // closed meanwhile
    // With a pipe instead of a port, nothing else can control it, and it quits when this process does.
    this.proc = spawn(browser, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--disable-sync', '--disable-background-networking', '--enable-unsafe-swiftshader', '--window-size=1200,900', url], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const mine = this.proc, gone = () => {
      if (this.proc === mine) this.proc = null;
      fs.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
    };
    mine.on('error', gone);
    mine.on('exit', gone);
    for (const s of mine.stdio) s?.on('error', () => {});
  }

  keep() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(), IDLE);
    this.timer.unref();
  }

  close() {
    clearTimeout(this.timer);
    this.proc?.kill?.();
    this.proc = null;
  }
}

/** Clear away profiles left by a sudden stop. */
async function sweep() {
  for (const name of (await fs.readdir(os.tmpdir()).catch(() => [])).filter((n) => n.startsWith(PREFIX))) {
    const dir = path.join(os.tmpdir(), name), { mtimeMs } = await fs.stat(dir).catch(() => ({}));
    if (Date.now() - mtimeMs > 3600_000) await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

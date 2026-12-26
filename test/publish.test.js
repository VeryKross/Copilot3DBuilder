// The publish kit. A stand-in for the viewer sends the pictures; the text, files and bookkeeping are real.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { cleanWords, listing, summaryOf, supportsLine } from '../extensions/3d-builder/publish.js';
import { startMovie } from '../extensions/3d-builder/movie.js';
import { startServer } from '../extensions/3d-builder/server.js';
import { findTools } from '../extensions/3d-builder/tools.js';

const { freecad, ffmpeg } = findTools();
const cad = { skip: freecad ? false : 'FreeCAD is not installed' };
// A real 16 x 16 JPEG, for the pictures that get read back.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACBAQExATFhYWFhYWGhgaGxsbGhoaGhsbGx0dHSIiIh0dHRsbHR0gICIiJSYlIyMiIyYmKCgoMDAuLjg4OkVFU//EAEwAAQEAAAAAAAAAAAAAAAAAAAAEAQEBAAAAAAAAAAAAAAAAAAAFBhABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIABAAEAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AIAFGDf/2Q==', 'base64');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), '3db-publish-'));
const kit = (...bits) => path.join(folder, 'stand', 'publish', ...bits);
const read = (name) => fs.readFileSync(kit(name), 'utf8');
const design = (width) => `from kit import *
META = {"title": "Desk stand", "description": "Holds a tablet upright. Made for small desks."}
PARAMS = []
def build(p):
    return Design(parts=[Part("base", "Base", box(0, 0, 0, ${width}, 40, 5), notes="Prints flat."), Part("prop", "Prop", box(0, 50, 0, 60, 55, 30))],
                  steps=[Step("Slot the prop in", "It clicks.", ["prop"])], supplies=[Supply("Rubber feet", "4", "optional")])
`;
let app, close, asked, short = false;

/** Listens like an open canvas, and answers a request for pictures. */
async function openViewer(answer) {
  const stop = new AbortController();
  const { body } = await fetch(`${app.url}/api/events?viewer=test`, { signal: stop.signal });
  (async () => {
    for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
      for (const line of chunk.split('\n').filter((l) => l.startsWith('data: '))) { const e = JSON.parse(line.slice(6)); if (e.type === 'render') await answer(e); }
    }
  })().catch(() => {});
  return () => stop.abort();
}
const post = (url, body) => fetch(app.url + url, { method: 'POST', body });
const PAGES = ['page-finished.jpg', 'page-parts.jpg', 'page-step-1.jpg', 'page-done.jpg'];
/** Sends these pictures, the ones for the PDF, and a second of movie if it's asked for. */
const sends = (...names) => async (e) => {
  asked = e;
  for (const n of names) await post(`/api/renders/${e.job}/${n}`, 'picture');
  for (const n of PAGES) await post(`/api/renders/${e.job}/${n}`, JPEG);
  if (e.film) for (const n of ['film', 'film', 'film', ...(short ? ['film-short'] : [])]) await post(`/api/renders/${e.job}/${n}`, Buffer.concat(Array(10).fill(JPEG)));
  await post(`/api/renders/${e.job}`, '{}');
};

before(async () => {
  Object.assign(process.env, { COPILOT_HOME: path.join(folder, '.home'), BAMBU_STUDIO: 'missing', ORCA_SLICER: 'missing', FFMPEG: 'missing' });
  app = await startServer({ designs: folder, patience: 300 });
  fs.mkdirSync(path.join(folder, 'stand'));
  fs.writeFileSync(path.join(folder, 'stand', 'design.py'), design(80));
});
after(() => {
  close?.();
  app.close();
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const make = (body = {}) => app.call('POST /api/designs/:id/publish', 'stand', body);
const open = (state) => state.todo.filter((t) => !t.done).map((t) => t.text).join(' | ');

test('a kit needs an open viewer, then gathers text, pictures and files', cad, async () => {
  await assert.rejects(make(), /canvas isn't connected/);
  assert.ok(!fs.existsSync(kit()));
  close = await openViewer(sends('01-cover.png', '02-plate.png', 'orbit.gif'));
  const state = await make({ words: { tags: ['#Desk', 'tablet', 'tablet'], tips: ['Use a brim'] } });
  assert.deepEqual(state.made.files.sort(), ['assembly.pdf', 'checklist.txt', 'files/stand-base.stl', 'files/stand-prop.stl', 'files/stand.3mf', 'files/stand.step',
    'images/01-cover.png', 'images/02-plate.png', 'listing.txt', 'orbit.gif']);
  for (const text of ['Desk stand', 'Holds a tablet upright.\n', '- Base: 80 x 40 x 5 mm. Prints flat.', '- Rubber feet: 4 (optional)', '1. Slot the prop in. It clicks.', 'Desk, tablet\n', '- Use a brim', 'GitHub Copilot']) assert.ok(read('listing.txt').includes(text), text);
  assert.ok(!/Time and filament|I have printed/.test(read('listing.txt')), 'nothing is claimed that nobody checked');
  assert.match(open(state), /Install Bambu Studio or OrcaSlicer.*0 of 3.*license/);
  assert.match(fs.readFileSync(kit('assembly.pdf'), 'latin1'), /^%PDF[^]*Desk stand: assembly guide/);
  assert.equal(state.movie, 'no-ffmpeg');
  assert.deepEqual(state.added.map(([name]) => name), ['Parts to print', 'Print settings', 'You also need', 'Assembly']);
  assert.ok(state.added.every(([name, text]) => read('listing.txt').includes(`${name.toUpperCase()}\n${text}`)), 'the panel shows what the file says');
  assert.ok(!JSON.stringify(state.added).includes('Use a brim'), 'tips have their own box');
  assert.ok(!asked.film && !read('checklist.txt').includes('assembly.mp4'), 'no movie is asked for or mentioned without FFmpeg');
});

test('words saved later reach the listing, but never over the user\'s own edits', cad, async () => {
  const save = (words) => app.call('PUT /api/designs/:id/publish', 'stand', words);
  assert.match(open(await save({ title: 'Tablet stand' })), /title or summary has changed since the movie and PDF/);
  assert.match(read('listing.txt'), /^TITLE\nTablet stand\n/);
  fs.appendFileSync(kit('listing.txt'), 'My own line\n');
  fs.writeFileSync(kit('photos', 'front.JPG'), 'photo');
  const { made } = await save({ printed: true });
  assert.deepEqual(made.kept, ['listing.txt']);
  assert.ok(read('listing.txt').endsWith('My own line\n') && read('listing-new.txt').includes('I have printed this'));
  assert.match(read('checklist.txt'), /\[x\] Print it[^]*1 of 3/);
  fs.rmSync(kit('listing.txt'));
  await save({ printed: false });
  assert.ok(fs.existsSync(kit('listing.txt')) && !fs.existsSync(kit('listing-new.txt')));
});

test('a changed design is flagged, and updating replaces old files but not photos or edited ones', cad, async () => {
  fs.writeFileSync(kit('files', 'stand.3mf'), 'arranged by hand');
  fs.writeFileSync(path.join(folder, 'stand', 'design.py'), design(90));
  assert.match(open(await app.call('GET /api/designs/:id/publish', 'stand')), /has changed since/);
  close();
  close = await openViewer((e) => post(`/api/renders/${e.job}`, JSON.stringify({ error: 'No graphics' })));
  await assert.rejects(make({ viewer: 'test' }), /No graphics/);
  assert.ok(read('listing.txt').includes('80 x 40') && fs.existsSync(kit('images', '02-plate.png')), 'a failed update leaves the old kit alone');
  close();
  close = await openViewer(sends('01-cover.png', 'orbit.gif'));
  const state = await make({ viewer: 'test' });
  assert.doesNotMatch(open(state), /has changed since/);
  assert.deepEqual(state.made.kept, ['files/stand.3mf']);
  assert.ok(read('files/stand.3mf') === 'arranged by hand' && fs.statSync(kit('files', 'stand-new.3mf')).size > 1000);
  assert.deepEqual((await app.call('PUT /api/designs/:id/publish', 'stand', { tips: 'Go slow' })).made.kept, ['files/stand.3mf'], 'still listed after a change of words');
  assert.ok(read('listing.txt').includes('90 x 40') && !fs.existsSync(kit('images', '02-plate.png')) && fs.existsSync(kit('photos', 'front.JPG')));
});

test('with FFmpeg the kit gets a movie, and without a working one it still gets the rest', { skip: cad.skip || (ffmpeg ? false : 'FFmpeg is not installed') }, async () => {
  close();
  close = await openViewer(sends('01-cover.png', 'orbit.gif'));
  process.env.FFMPEG = ffmpeg;
  const state = await make({ viewer: 'test' });
  assert.ok(state.movie === 'yes' && state.made.files.includes('assembly.mp4') && read('checklist.txt').includes('assembly.mp4'));
  assert.ok(!state.made.files.includes('assembly-short.mp4') && !/movie couldn't/.test(open(state)), 'no short one is needed when the movie is short already');
  assert.match(spawnSync(ffmpeg, ['-hide_banner', '-i', kit('assembly.mp4')], { encoding: 'utf8' }).stderr, /Duration: 00:00:01\.0[^]*h264.*yuv420p\(tv, bt709.*30 fps/);
  const part = await fetch(`${app.url}/published/stand/assembly.mp4`, { headers: { range: 'bytes=4-7' } });
  assert.deepEqual([part.status, await part.text()], [206, 'ftyp']);

  short = true;
  const both = await make({ viewer: 'test' });
  assert.ok(both.made.files.includes('assembly.mp4') && both.made.files.includes('assembly-short.mp4') && read('checklist.txt').includes('assembly-short.mp4'));
  assert.equal((await fetch(`${app.url}/published/stand/assembly-short.mp4`)).status, 200);
  short = false;

  // Full-size frames, so FFmpeg is still busy when the canvas closes.
  const frames = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=2', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'], { maxBuffer: 1e9 }).stdout;
  close();
  close = await openViewer(async (e) => {
    for (const n of PAGES) await post(`/api/renders/${e.job}/${n}`, JPEG);
    await post(`/api/renders/${e.job}/film`, frames);
    post(`/api/renders/${e.job}`, '{}').catch(() => {});
    setTimeout(close, 60);
  });
  const left = await make({ viewer: 'test' });
  assert.ok(left.made.files.includes('assembly.mp4') && !fs.existsSync(kit('assembly-short.mp4')), `closing the canvas once everything is sent is fine: ${open(left)}`);
  close = await openViewer(sends('01-cover.png', 'orbit.gif'));

  process.env.FFMPEG = process.execPath;   // something that isn't FFmpeg, so it fails as soon as it starts
  const failed = await make({ viewer: 'test' });
  assert.match(open(failed), /The assembly movie couldn't be made/);
  assert.ok(!fs.existsSync(kit('assembly.mp4')) && fs.existsSync(kit('assembly.pdf')) && failed.made.files.includes('orbit.gif'));
  assert.ok((await make({ viewer: 'test', words: { movie: false } })) && !asked.film, 'turned off');
});

test('a movie can also be made from video the graphics card recorded, in full-range color', { skip: ffmpeg ? false : 'FFmpeg is not installed' }, async () => {
  const { stdout } = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0x4a78b0:s=64x64:r=30:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuvj420p', '-f', 'h264', '-']);
  const file = path.join(folder, 'card.mp4'), movie = startMovie(ffmpeg, file);
  await movie.write(stdout.subarray(0, 100));
  await movie.write(stdout.subarray(100));
  assert.equal(await movie.finish(), null);
  assert.match(spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr, /Duration: 00:00:01\.0[^]*yuv420p\(tv, bt709.*30 fps/);
  assert.equal(await startMovie(ffmpeg, file).finish(), 'No frames arrived');
});

test('a listing only says no supports are needed when the check and the slicer both agree', () => {
  const parts = [{ name: 'Cat' }, { name: 'Base' }], fine = { level: 'pass', detail: '' }, plate = (warning) => ({ name: 'Cat, Base', warning });
  const floating = plate('It seems object Cat has floating regions. Please re-orient the object or enable support generation.');
  assert.equal(supportsLine(fine, [plate(null)], parts), 'none needed');
  assert.equal(supportsLine(fine, [floating], parts), 'turn them on for Cat');
  assert.equal(supportsLine({ level: 'warn', detail: 'Base has about 90 mm² of steep overhang; Cat has 1 place where printing starts in mid-air, at (1, 2, 3)' }, [floating], parts), 'turn them on for Base, Cat');
  assert.equal(supportsLine(fine, [plate('Some regions need support')], parts), 'turn them on for Cat, Base', 'names the plate if it can\'t tell which part');
  assert.equal(supportsLine(fine, [plate('The bed temperature is high')], parts), 'none needed');
});

test('the listing gives the slicer\'s numbers, and words are kept within what sites take', () => {
  const plate = (name, seconds, grams) => ({ name, seconds, grams, used: [{ filament: 'Generic PLA @X1' }], settings: { layer: '0.2', walls: '2', infill: '15%' } });
  const text = listing({ words: { title: 'T', summary: '', description: '', tips: '', tags: [], ai: '' }, steps: [], supplies: [], supports: 'none needed',
    parts: [{ name: 'Rod', make: 'buy', material: 'Steel', size: [5, 5, 200] }],
    print: { slicer: 'OrcaSlicer', printer: 'K1', nozzle: '0.4', process: 'Standard', plates: [plate('Lid', 3900, 20.4), plate('Pin', 240, 0.3)] } });
  assert.equal(text, `TITLE
T

PRINT SETTINGS
- Printer: K1, 0.4 mm nozzle
- Profile: Standard (0.2 mm layers, 2 walls, 15% infill)
- Filament: Generic PLA
- Supports: none needed
- Time and filament: about 1 h 9 min and 21 g, as estimated by OrcaSlicer
  - Plate 1, Lid: 1 h 5 min, 20 g
  - Plate 2, Pin: 4 min, under 1 g

YOU ALSO NEED
- Rod: 5 x 5 x 200 mm, Steel
`);
  assert.equal(cleanWords({ summary: 'x'.repeat(500) }).summary.length, 120);
  assert.equal(summaryOf(`${'word '.repeat(40)}. Short.`), '');
});

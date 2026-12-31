// The words in a design's "publish" folder: what goes in the listing, and what each site still needs.

/** When the notes below were last compared with the sites' own pages. */
const CHECKED = 'December 2026';
export const PHOTOS_WANTED = 3;
export const SITES = [
  { name: 'MakerWorld', url: 'https://makerworld.com', needs: [
    'At least 3 photos of the finished print, from different angles.',
    'A print profile: upload a 3MF project saved by Bambu Studio.',
    'The cover can be a render if it closely matches the model.',
    'A video is optional. Keep it under 30 seconds: it refuses long ones.',
    'Tag models made mostly with AI as AIGC.'] },
  { name: 'Printables', url: 'https://www.printables.com', needs: [
    'The AI tag, unless AI played only a minor part.',
    'A summary of up to 120 characters.',
    'Pictures that match the model exactly.'] },
  { name: 'Thingiverse', url: 'https://www.thingiverse.com', needs: [
    'A label on AI-generated files. Its AI rules changed in 2026, so check that it still accepts them.',
    'STL files.'] },
  { name: 'Cults', url: 'https://cults3d.com', needs: [
    'The "Made with AI" box ticked if AI was used. Those models are hidden from search by default.',
    'STL, 3MF or STEP files. It takes PDF instructions too.'] },
  { name: 'Thangs', url: 'https://thangs.com', needs: [
    'STL files if there are several parts. It takes 3MF for single parts only.',
    'Pictures or GIFs.'] },
  { name: 'Creality Cloud', url: 'https://www.crealitycloud.com', needs: [
    'A 3MF project saved by Creality Print. Open the STL files there to make one.',
    'Up to 9 pictures.',
    'The PDF goes on afterwards, with "Add files" on the model\'s page.'] },
];

export const WORDS = { title: 120, summary: 120, description: 10_000, tips: 4000, ai: 1500 };   // longest each may be
/** How AI was used, by the program a design is made in. */
export const AI_NOTES = {
  freecad: 'The CAD model was written with AI: GitHub Copilot, using FreeCAD through the 3D Builder plugin. The pictures are renders of the actual model.',
  blender: 'The model was sculpted with AI: GitHub Copilot, using Blender through the 3D Builder plugin. The pictures are renders of the actual model.',
};

/** Tidy what came from the panel or from Copilot. Only the fields given are returned. */
export function cleanWords(from = {}) {
  const out = {};
  for (const [key, most] of Object.entries(WORDS)) {
    const value = Array.isArray(from[key]) ? from[key].join('\n') : from[key];
    if (typeof value === 'string') out[key] = value.replaceAll('\r\n', '\n').trim().slice(0, most);
  }
  if (from.tags !== undefined) {
    const tags = (Array.isArray(from.tags) ? from.tags : String(from.tags).split(',')).map((t) => String(t).replace(/^#/, '').trim().slice(0, 40)).filter(Boolean);
    out.tags = [...new Set(tags)].slice(0, 30);
  }
  for (const key of ['printed', 'movie']) if (typeof from[key] === 'boolean') out[key] = from[key];
  return out;
}

const round = (v) => Number(v.toFixed(1)).toString();
const size = (s) => `${s.map(round).join(' x ')} mm`;
const lines = (text) => (text || '').split('\n').map((l) => l.replace(/^\s*[-•*]\s*/, '').trim()).filter(Boolean);
const grams = (g) => (g < 1 ? 'under 1 g' : `${Math.round(g)} g`);
const sentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);
function duration(seconds) {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** The first sentence, if it fits where sites want a one-line summary. */
export function summaryOf(description = '') {
  const first = description.match(/^.*?[.!?](?=\s|$)/s)?.[0] || description;
  return first.length <= WORDS.summary ? first : '';
}

function printLines({ words, print, supports, parts }) {
  const out = [];
  if (print) {
    const { layer, walls, infill } = print.plates[0].settings;
    const detail = [layer && `${layer} mm layers`, walls && `${walls} walls`, infill && `${infill} infill`].filter(Boolean).join(', ');
    const names = [...new Set(print.plates.flatMap((p) => p.used.map((u) => u.filament.split(' @')[0])))];
    const sum = (key) => print.plates.reduce((n, p) => n + p[key], 0);
    out.push(`- Printer: ${print.printer}, ${print.nozzle} mm nozzle`, `- Profile: ${print.process}${detail ? ` (${detail})` : ''}`, `- Filament: ${names.join(', ')}`);
    if (supports) out.push(`- Supports: ${supports}`);
    out.push(`- Time and filament: about ${duration(sum('seconds'))} and ${grams(sum('grams'))}, as estimated by ${print.slicer}`);
    if (print.plates.length > 1) print.plates.forEach((p, i) => out.push(`  - Plate ${i + 1}, ${p.name}: ${duration(p.seconds)}, ${grams(p.grams)}`));
  } else {
    out.push(`- Filament: ${[...new Set(parts.filter((p) => p.make === 'print').map((p) => p.material))].join(', ')}`);
    if (supports) out.push(`- Supports: ${supports}`);
  }
  if (words.printed) out.push('- Tested: I have printed this and it works.');
  return [...out, ...lines(words.tips).map((l) => `- ${l}`)];
}

/**
 * The listing's line about supports. It only says none are needed when neither the overhang check nor the slicer objects:
 * each catches things the other misses. hang is that check's result, and plates come from the slicer, if there is one.
 */
export function supportsLine(hang, plates = [], parts = []) {
  const doubted = plates.filter((p) => /float|support/i.test(p.warning || ''));
  const names = [
    ...(hang && hang.level !== 'pass' ? hang.detail.split('; ').map((d) => d.split(' has ')[0]) : []),
    ...doubted.flatMap((p) => { const named = parts.filter((q) => p.warning.includes(`object ${q.name} `)).map((q) => q.name); return named.length ? named : [p.name]; }),
  ];
  return names.length ? `turn them on for ${[...new Set(names)].join(', ')}` : hang && 'none needed';
}

/** The parts of the listing that come from the design and the slicer, as [name, text]. */
function facts(kit) {
  const { parts, supplies, steps } = kit;
  const printed = parts.filter((p) => p.make === 'print'), others = parts.filter((p) => p.make !== 'print');
  const extra = [
    ...others.map((p) => `- ${p.name}: ${size(p.size)}, ${p.material}${p.notes ? `. ${p.notes}` : ''}`),
    ...supplies.map((s) => `- ${[s.name, s.quantity].filter(Boolean).join(': ')}${s.note ? ` (${s.note})` : ''}`),
  ];
  return [
    ['Parts to print', printed.map((p) => `- ${p.name}: ${size(p.size)}${p.notes ? `. ${p.notes}` : ''}`).join('\n')],
    ['Print settings', printLines(kit).join('\n')],
    ['You also need', extra.join('\n')],
    ['Assembly', steps.map((s, i) => `${i + 1}. ${sentence(s.title)}${s.text ? ` ${s.text}` : ''}`).join('\n')],
  ].filter(([, text]) => text);
}
/** The same without what the user wrote, to show beside the boxes they write in. */
export const added = (kit) => facts({ ...kit, words: { ...kit.words, tips: '', printed: false } });

/** listing.txt: plain text, so it pastes into any site's form. */
export function listing(kit) {
  const { words } = kit;
  const sections = [['Title', words.title], ['Summary', words.summary], ['Description', words.description], ...facts(kit), ['Tags', words.tags.join(', ')], ['How AI was used', words.ai]];
  return `${sections.filter(([, text]) => text).map(([name, text]) => `${name.toUpperCase()}\n${text}`).join('\n\n')}\n`;
}

/** What's left before this can go online, as [done, text]. */
export function todo({ words, parts, steps, photos, imported, stale, made, files, title, summary, notes = [] }) {
  const renamed = made && files?.['assembly.pdf'] && (words.title !== title || words.summary !== summary);
  return [
    [!!made && !stale, stale ? 'The design has changed since this kit was made. Update it.' : 'Listing text, pictures, GIF and print files'],
    renamed && !stale && [false, 'The title or summary has changed since the movie and PDF were made. Update the kit.'],
    ...(made ? notes : []).map((note) => [false, note]),
    [words.description.length > words.summary.length, 'Describe it in more than one line: what it is, and who it\'s for'],
    [words.tags.length > 0, 'Add a few tags so people can find it'],
    parts.length > 1 && [steps.length > 0, steps.length ? 'Assembly steps' : 'No assembly steps yet. Ask Copilot to write them.'],
    [!!words.printed, 'Print it, and check that it fits and works'],
    [photos >= PHOTOS_WANTED, `Photos of the finished print in the photos folder: ${photos}${photos < PHOTOS_WANTED ? ` of ${PHOTOS_WANTED}` : ''}`],
    [!!words.ai, 'Say how AI was used'],
    imported && [false, 'This started from an imported file. If someone else made it, check that its license allows sharing changes, and credit them.'],
    [false, 'Pick a license on each site as you upload'],
  ].filter(Boolean).map(([done, text]) => ({ done, text }));
}

/** checklist.txt */
export function checklist(kit, files) {
  const has = (name) => files.includes(name);
  return `BEFORE YOU PUBLISH "${kit.words.title}"

${todo(kit).map((t) => `[${t.done ? 'x' : ' '}] ${t.text}`).join('\n')}

WHAT'S IN THIS FOLDER

listing.txt   Copy each part into the site's form.
images        Renders of the model and its print plates. 01-cover.png is the cover.
orbit.gif     The model turning around once.${has('assembly.mp4') ? '\nassembly.mp4  A movie of how it goes together. It has no sound, so add music if you like.' : ''}${has('assembly-short.mp4') ? '\nassembly-short.mp4\n              The same in under 30 seconds, for sites that refuse longer videos, such as MakerWorld.' : ''}${has('assembly.pdf') ? '\nassembly.pdf  The same steps with pictures, for people who want to print them.' : ''}
files         The slicer project, an STL for each part, and a STEP file for other CAD programs.
photos        Put your own photos of the finished print here.

WHAT EACH SITE NEEDS (checked ${CHECKED}. Rules change, so look before you upload.)

${SITES.map((s) => `${s.name}: ${s.url}\n${s.needs.map((n) => `- ${n}`).join('\n')}`).join('\n\n')}
`;
}

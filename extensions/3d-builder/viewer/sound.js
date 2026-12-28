// What knocks sound like in Try it: recordings of plastic, wood and marbles, chosen and shaped by what hit what, how fast and how heavy it was.
export const CLIPS = { chip: 3, thud: 3, clack: 3, marble: 3, tick: 3, click: 1 };     // recordings of each kind, picked at random, so they have to sound alike
const clamp = (v, low, high) => Math.min(Math.max(v, low), high);

/** How to play a knock from the simulation: a list of { clip, gain, rate, cutoff }. Faster is louder and brighter, and heavier is deeper. */
export function voices({ between, speed, mass }) {
  const has = (what) => between.includes(what), heavy = clamp(Math.log(mass / 15) / Math.log(200 / 15), 0, 1);
  const gain = clamp(speed / 1.6, 0, 1) ** 0.9 * clamp((mass / 60) ** 0.3, 0.55, 1.8), rate = clamp((60 / mass) ** 0.1, 0.72, 1.35), cutoff = 700 + 15000 * clamp(speed / 1.2, 0, 1) ** 1.2;
  if (has('rubber')) return [{ clip: 'thud', gain: gain * 0.5, rate: rate * 0.85, cutoff: Math.min(cutoff, 600) }];
  if (has('marble')) {
    const clip = !between.some((b) => b !== 'marble') ? 'click' : has('bench') ? 'marble' : 'tick';
    return [{ clip, gain, rate: has('solid') ? 0.85 : 1, cutoff }];
  }
  if (!has('bench')) return [{ clip: 'clack', gain: gain * 0.8, rate, cutoff }];
  const body = has('solid') ? 1 : heavy;
  return [{ clip: 'chip', gain: gain * Math.max(Math.sqrt(1 - body), 0.25), rate, cutoff }, { clip: 'thud', gain: gain * Math.sqrt(body), rate, cutoff }].filter((v) => v.gain > 0);
}

const QUIET = 0.004, CROWD = 14;       // too soft to hear, and as many at once as anyone can tell apart

export class Speaker {
  playing = 0;

  /** Get ready to play. Browsers only allow sound after a click or key press, so call this from one. */
  async wake() {
    if (!this.audio) {
      this.audio = new AudioContext({ latencyHint: 'interactive' });
      this.out = new GainNode(this.audio, { gain: 0.8 });
      this.out.connect(new DynamicsCompressorNode(this.audio, { threshold: -3, knee: 0, ratio: 20, attack: 0.001, release: 0.08 })).connect(this.audio.destination);   // so a pile of knocks can't distort
    }
    this.audio.resume().catch(() => {});
    this.clips ??= Promise.all(Object.entries(CLIPS).map(async ([name, count]) => [name, await Promise.all(Array.from({ length: count }, async (_, i) => {
      const res = await fetch(`/sounds/${name}-${i + 1}.wav`);
      if (!res.ok) throw new Error('The sounds couldn\'t be loaded');
      return this.audio.decodeAudioData(await res.arrayBuffer());
    }))])).then((all) => { this.ready = Object.fromEntries(all); }).catch((e) => { this.clips = null; throw e; });
    return this.clips;
  }

  sleep() { this.audio?.suspend().catch(() => {}); }

  /** pan goes from -1 at the left to 1. slow plays it lower and longer, to go with slow motion. */
  play(knock, { pan = 0, slow = false } = {}) {
    if (!this.ready || this.audio.state !== 'running') return;
    for (const { clip, gain, rate, cutoff } of voices(knock)) {
      if (gain < QUIET || this.playing >= CROWD) continue;
      const { audio } = this, takes = this.ready[clip], source = new AudioBufferSourceNode(audio, { buffer: takes[Math.floor(Math.random() * takes.length)], playbackRate: rate * (0.94 + Math.random() * 0.12) * (slow ? 0.5 : 1) });
      source.connect(new BiquadFilterNode(audio, { type: 'lowpass', frequency: cutoff, Q: 0.5 })).connect(new GainNode(audio, { gain })).connect(new StereoPannerNode(audio, { pan })).connect(this.out);
      this.playing++;
      source.onended = () => { this.playing--; };
      source.start();
    }
  }
}

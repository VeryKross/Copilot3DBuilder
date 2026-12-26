// Turns the frames the viewer draws into an MP4, using FFmpeg.
import { spawn } from 'node:child_process';

/** Start a movie. Feed it JPEGs or raw H.264 in order with write(), then finish() to get null, or what went wrong. */
export function startMovie(ffmpeg, file, fps = 30) {
  let p, ended, log = '';
  const start = (first) => {
    const jpegs = first[0] === 0xff;
    // JPEG and video store colors differently. Without the conversion, some players show them washed out.
    const colors = `scale=${jpegs ? 'in_range=pc:in_color_matrix=bt601:' : ''}out_range=tv:out_color_matrix=bt709,format=yuv420p`;
    p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...(jpegs ? ['-f', 'image2pipe', '-c:v', 'mjpeg'] : ['-f', 'h264']), '-framerate', `${fps}`, '-i', '-', '-vf', colors, '-r', `${fps}`,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', '-an', file],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    p.stderr.on('data', (d) => { log = (log + d).slice(-2000); });
    p.stdin.on('error', () => {});   // it stopped early; finish() says why
    ended = new Promise((resolve) => {
      p.on('error', (e) => resolve(e.message));
      p.on('close', (code) => resolve(code === 0 ? null : log.trim().split(/\r?\n/).pop() || `FFmpeg stopped with code ${code}`));
    });
  };
  return {
    get started() { return !!p; },
    write: (data) => new Promise((resolve) => { if (!p) start(data); p.stdin.write(data, () => resolve()); }),
    finish: async () => { if (!p) return 'No frames arrived'; p.stdin.end(); return ended; },
    stop: async () => { p?.kill(); return ended; },
  };
}

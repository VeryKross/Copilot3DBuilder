// Answers the server's requests for pictures. Used by the canvas, and by the hidden page that stands in when the canvas isn't on screen.
import { api } from './api.js';
import { handTest, look } from './look.js';
import { shoot } from './studio.js';

let drawing = Promise.resolve();
/** Do something the server asked for, one at a time. Whatever happens, answer: it's waiting. */
function answer({ id, shot, options }, work) {
  drawing = drawing.then(async () => {
    let reply;
    try { reply = await work(await api('GET', `/designs/${id}/model${options.v ? `?v=${options.v}` : ''}`), options); } catch (e) { console.error(e); reply = { error: e.message }; }
    await api('POST', `/pictures/${shot}`, reply);
  }).catch(console.error);
}
/** Take a picture for Copilot. */
export const takePicture = (asked) => answer(asked, (model, options) => ({ image: look(model, options) }));
/** See how a design sits in people's hands. */
export const tryHands = (asked) => answer(asked, handTest);

/** Make everything a publish kit needs. */
export async function makePictures({ design, v, job, layout, bed, cover, words, film }, progress = () => {}) {
  const send = async (name, blob) => {
    const res = await fetch(`/api/renders/${job}/${name}`, { method: 'POST', body: blob });
    if (!res.ok) throw new Error((await res.json()).error);
  };
  let error, filmErrors;
  try {
    const model = await api('GET', `/designs/${design}/model${v ? `?v=${v}` : ''}`);
    ({ filmErrors } = await shoot({ model, layout, bed, cover, words }, send, film && send, progress));
    progress('Finishing the files and text…');
  } catch (e) { console.error(e); error = e.message; }
  await api('POST', `/renders/${job}`, { error, filmErrors });
}

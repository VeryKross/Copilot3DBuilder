// Answers the server's requests for pictures. Used by the canvas, and by the hidden page that stands in when the canvas isn't on screen.
import { api } from './api.js';
import { look } from './look.js';
import { shoot } from './studio.js';

let drawing = Promise.resolve();
/** Take a picture for Copilot, one at a time. Whatever happens, answer: it's waiting. */
export function takePicture({ id, shot, options }) {
  drawing = drawing.then(async () => {
    const answer = {};
    try { answer.image = look(await api('GET', `/designs/${id}/model`), options); } catch (e) { console.error(e); answer.error = e.message; }
    await api('POST', `/pictures/${shot}`, answer);
  }).catch(console.error);
}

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

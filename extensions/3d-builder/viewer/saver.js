// Saves pictures in the background. A page only gets to save them when it's idle, and it never is while filming.
let canvas;
onmessage = async ({ data: { id, bitmap, type, quality } }) => {
  try {
    if (canvas?.width !== bitmap.width || canvas.height !== bitmap.height) canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d', { alpha: false }).drawImage(bitmap, 0, 0);
    bitmap.close();
    postMessage({ id, blob: await canvas.convertToBlob({ type, quality }) });
  } catch (e) { postMessage({ id, error: e.message }); }
};

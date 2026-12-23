/* eslint-env worker */
importScripts('tiff.js?v=11', 'track.js?v=11', 'traffic.js?v=11', 'single.js?v=11', 'organelle.js?v=11', 'vision.js?v=11', 'membrane.js?v=11', 'stats.js?v=11', 'illum.js?v=11', 'brightfield.js?v=11', 'volume.js?v=11', 'rl-wasm.js?v=11', 'deconv.js?v=11', 'measure.js?v=11'); // the number keeps browsers from mixing old and new files
self.onmessage = async (e) => {
  const { id, job } = e.data;
  try {
    const result = await self.HCI.measure.handle(job), move = [];
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (ArrayBuffer.isView(o)) { if (!move.includes(o.buffer)) move.push(o.buffer); } else for (const k in o) walk(o[k]); };
    walk(result);
    self.postMessage({ id, result }, move);
  } catch (err) { self.postMessage({ id, error: err.message || String(err) }); }
};

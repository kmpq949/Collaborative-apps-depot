/* eslint-env worker */
importScripts('tiff.js?v=13', 'track.js?v=13', 'traffic.js?v=13', 'single.js?v=13', 'organelle.js?v=13', 'vision.js?v=13', 'membrane.js?v=13', 'stats.js?v=13', 'illum.js?v=13', 'brightfield.js?v=13', 'volume.js?v=13', 'rl-wasm.js?v=13', 'deconv.js?v=13', 'measure.js?v=13'); // the number keeps browsers from mixing old and new files
self.onmessage = async (e) => {
  const { id, job } = e.data;
  try {
    const result = await self.HCI.measure.handle(job), move = [];
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (ArrayBuffer.isView(o)) { if (!move.includes(o.buffer)) move.push(o.buffer); } else for (const k in o) walk(o[k]); };
    walk(result);
    self.postMessage({ id, result }, move);
  } catch (err) { self.postMessage({ id, error: err.message || String(err) }); }
};

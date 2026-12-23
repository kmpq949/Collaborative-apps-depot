/* eslint-env worker */
importScripts('tiff.js?v=8', 'track.js?v=8', 'traffic.js?v=8', 'single.js?v=8', 'organelle.js?v=8', 'vision.js?v=8', 'membrane.js?v=8', 'stats.js?v=8', 'illum.js?v=8', 'brightfield.js?v=8', 'volume.js?v=8', 'measure.js?v=8'); // the number keeps browsers from mixing old and new files
self.onmessage = async (e) => {
  const { id, job } = e.data;
  try {
    const result = await self.HCI.measure.handle(job), move = [];
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (ArrayBuffer.isView(o)) { if (!move.includes(o.buffer)) move.push(o.buffer); } else for (const k in o) walk(o[k]); };
    walk(result);
    self.postMessage({ id, result }, move);
  } catch (err) { self.postMessage({ id, error: err.message || String(err) }); }
};

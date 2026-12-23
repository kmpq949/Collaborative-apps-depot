/* eslint-env worker */
importScripts('tiff.js?v=6', 'track.js?v=6', 'traffic.js?v=6', 'single.js?v=6', 'organelle.js?v=6', 'vision.js?v=6', 'membrane.js?v=6', 'stats.js?v=6', 'illum.js?v=6', 'brightfield.js?v=6', 'volume.js?v=6', 'measure.js?v=6'); // the number keeps browsers from mixing old and new files
self.onmessage = async (e) => {
  const { id, job } = e.data;
  try {
    const result = await self.HCI.measure.handle(job), move = [];
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (ArrayBuffer.isView(o)) { if (!move.includes(o.buffer)) move.push(o.buffer); } else for (const k in o) walk(o[k]); };
    walk(result);
    self.postMessage({ id, result }, move);
  } catch (err) { self.postMessage({ id, error: err.message || String(err) }); }
};

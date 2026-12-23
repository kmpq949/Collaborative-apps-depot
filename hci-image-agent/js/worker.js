/* eslint-env worker */
importScripts('tiff.js?v=7', 'track.js?v=7', 'traffic.js?v=7', 'single.js?v=7', 'organelle.js?v=7', 'vision.js?v=7', 'membrane.js?v=7', 'stats.js?v=7', 'illum.js?v=7', 'brightfield.js?v=7', 'volume.js?v=7', 'measure.js?v=7'); // the number keeps browsers from mixing old and new files
self.onmessage = async (e) => {
  const { id, job } = e.data;
  try {
    const result = await self.HCI.measure.handle(job), move = [];
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (ArrayBuffer.isView(o)) { if (!move.includes(o.buffer)) move.push(o.buffer); } else for (const k in o) walk(o[k]); };
    walk(result);
    self.postMessage({ id, result }, move);
  } catch (err) { self.postMessage({ id, error: err.message || String(err) }); }
};

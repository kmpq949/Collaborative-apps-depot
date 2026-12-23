/* eslint-env worker */
importScripts('tiff.js?v=9', 'track.js?v=9', 'traffic.js?v=9', 'single.js?v=9', 'organelle.js?v=9', 'vision.js?v=9', 'membrane.js?v=9', 'stats.js?v=9', 'illum.js?v=9', 'brightfield.js?v=9', 'volume.js?v=9', 'measure.js?v=9'); // the number keeps browsers from mixing old and new files
self.onmessage = async (e) => {
  const { id, job } = e.data;
  try {
    const result = await self.HCI.measure.handle(job), move = [];
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (ArrayBuffer.isView(o)) { if (!move.includes(o.buffer)) move.push(o.buffer); } else for (const k in o) walk(o[k]); };
    walk(result);
    self.postMessage({ id, result }, move);
  } catch (err) { self.postMessage({ id, error: err.message || String(err) }); }
};

/* eslint-env worker */
importScripts('tiff.js', 'vision.js', 'measure.js');
self.onmessage = async (e) => {
  const { id, job } = e.data;
  try {
    const result = await self.HCI.measure.handle(job), move = [];
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (ArrayBuffer.isView(o)) { if (!move.includes(o.buffer)) move.push(o.buffer); } else for (const k in o) walk(o[k]); };
    walk(result);
    self.postMessage({ id, result }, move);
  } catch (err) { self.postMessage({ id, error: err.message || String(err) }); }
};

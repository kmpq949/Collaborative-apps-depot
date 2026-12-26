/* PhenoPilot HCI v5.0 — Classic Web Worker for parallel plate processing */
importScripts('tiff.js', 'imgio.js', 'zarr.js', 'vision.js', 'stats.js', 'optics.js', 'membrane.js', 'classifier.js', 'advanced.js', 'spatial3d.js', 'microscopy5.js', 'phenoai.js', 'measure.js');
self.onmessage = async (ev) => {
  const { id, job } = ev.data;
  try {
    const res = await self.PP.measure.handle(job);
    self.postMessage({ id, ok: true, res });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};

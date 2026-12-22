/* PhenoPilot HCI — Classic Web Worker for parallel plate processing */
importScripts('tiff.js', 'vision.js', 'measure.js');
self.onmessage = async (ev) => {
  const { id, job } = ev.data;
  try {
    const res = await self.PP.measure.handle(job);
    self.postMessage({ id, ok: true, res });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};

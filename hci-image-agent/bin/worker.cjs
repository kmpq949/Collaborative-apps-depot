/* One measurement worker for the workstation version: the same engine files the browser loads. */
const { parentPort } = require('node:worker_threads'), path = require('node:path'), fs = require('node:fs/promises');
const dir = path.join(__dirname, '..', 'js');
for (const f of ['tiff', 'track', 'traffic', 'single', 'organelle', 'vision', 'membrane', 'stats', 'illum', 'brightfield', 'volume', 'rl-wasm', 'deconv', 'measure']) require(path.join(dir, f + '.js'));
const HCI = globalThis.HCI;
// The engine reads bytes through src.file.arrayBuffer(); on a workstation that is a file on disk.
const attach = (o) => { if (!o || typeof o !== 'object') return; if (o.path && o.local && !o.file) o.file = { arrayBuffer: async () => { const b = await fs.readFile(o.local); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } }; for (const k in o) if (typeof o[k] === 'object') attach(o[k]); };
parentPort.on('message', async ({ id, job }) => {
  try { attach(job); const result = await HCI.measure.handle(job); parentPort.postMessage({ id, result }); }
  catch (err) { parentPort.postMessage({ id, error: (err && err.message) || String(err) }); }
});

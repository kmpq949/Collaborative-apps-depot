/* PhenoPilot HCI — Universal Dataset Location Resolver
 * Accepts local folders/files, drag-and-drop directories, CORS-enabled HTTPS directory listings,
 * direct image URLs, public S3 buckets, and local/network/private S3 paths via optional bridge.py.
 */
(function (root) {
  'use strict';
  const PP = (root.PP = root.PP || {});
  const IMG = /\.(tiff?|png|jpe?g)$/i;
  const SIDE = /(index(\.idx)?\.xml|(plate.?map|layout|metadata).*\.(csv|tsv|txt))$/i;
  let companion = null;

  async function detectCompanion() {
    if (typeof location === 'undefined' || !/^https?:$/.test(location.protocol)) return null;
    if (/\.github\.io$/i.test(location.hostname)) return null;
    try {
      const r = await fetch('api/status', { headers: { 'X-PP': '1' } });
      if (r.ok && /json/.test(r.headers.get('content-type') || '')) companion = await r.json();
    } catch (_) { companion = null; }
    return companion;
  }

  const kind = (s) => {
    const t = String(s || '').trim();
    if (/^s3:\/\//i.test(t)) return 's3';
    if (/^https?:\/\//i.test(t)) return 'web';
    if (/^(\\\\|\/|~|[A-Za-z]:[\\/]|smb:|file:)/.test(t)) return 'path';
    return 'unknown';
  };

  async function finish(entries, side) {
    const out = { entries, xml: null, plateMapText: null };
    const x = side.find((s) => /\.xml$/i.test(s.path));
    const p = side.find((s) => /(plate.?map|layout)/i.test(s.path));
    if (x) out.xml = await x.text();
    if (p) out.plateMapText = await p.text();
    if (!entries.length) throw new Error('No TIFF, PNG, or JPEG images were found at that location.');
    return out;
  }

  async function fromFiles(files) {
    const arr = [...files];
    // Detect OME-Zarr v0.4 directory dropped or chosen from disk
    const zattrsFile = arr.find((f) => /(^|\/)\.zattrs$/i.test(f.fullPath || f.webkitRelativePath || f.name));
    if (zattrsFile && PP.zarr) {
      const rootPrefix = (zattrsFile.fullPath || zattrsFile.webkitRelativePath || '').replace(/\.zattrs$/i, '').replace(/^\//, '');
      const map = new Map();
      for (const f of arr) {
        const rel = (f.fullPath || f.webkitRelativePath || f.name).replace(/^\//, '');
        if (rel.startsWith(rootPrefix)) map.set(rel.slice(rootPrefix.length), f);
      }
      const store = {
        async getJSON(k) { const f = map.get(k); return f ? JSON.parse(await f.text()) : null; },
        async getBytes(k) { const f = map.get(k); return f ? new Uint8Array(await f.arrayBuffer()) : null; }
      };
      const z = await PP.zarr.openZarr(store);
      return { entries: z.entries, xml: null, plateMapText: null, channelNames: z.channelNames, pixelSize: z.pixelSize, zStep: z.zStep, zarrMeta: z };
    }
    const entries = [], side = [];
    for (const f of arr) {
      const path = (f.fullPath || f.webkitRelativePath || f.name).replace(/^\//, '');
      if (IMG.test(path)) entries.push({ path, file: f });
      else if (SIDE.test(path)) side.push({ path, text: () => f.text() });
    }
    return finish(entries, side);
  }

  async function fromDrop(items) {
    const roots = [...items].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    const files = [];
    const walk = async (e) => {
      if (e.isFile) {
        const f = await new Promise((ok, no) => e.file(ok, no));
        f.fullPath = e.fullPath;
        files.push(f);
        return;
      }
      const rd = e.createReader();
      for (;;) {
        const batch = await new Promise((ok, no) => rd.readEntries(ok, no));
        if (!batch.length) break;
        for (const child of batch) await walk(child);
      }
    };
    for (const r of roots) await walk(r);
    return fromFiles(files);
  }

  const needCompanion = (msg) => Object.assign(new Error(msg), { needsCompanion: true });

  async function viaCompanion(loc, note) {
    const r = await fetch('api/list?location=' + encodeURIComponent(loc), { headers: { 'X-PP': '1' } });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Companion could not list that location.');
    const mkUrl = (p) => new URL('api/file?location=' + encodeURIComponent(loc) + '&path=' + encodeURIComponent(p), location.href).href;
    if (j.truncated && note) note(`Listing capped at first ${j.files.length.toLocaleString('en-US')} files.`);
    const filt = (re) => j.files.filter((p) => re.test(p));
    return finish(
      filt(IMG).map((p) => ({ path: p, url: mkUrl(p) })),
      filt(SIDE).map((p) => ({ path: p, text: async () => (await fetch(mkUrl(p))).text() }))
    );
  }

  function s3Parts(loc) {
    let m = /^s3:\/\/([^/]+)\/?(.*)$/i.exec(loc);
    if (m) return { base: `https://${m[1]}.s3.amazonaws.com/`, prefix: m[2] };
    m = /^https:\/\/([^/]+\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com)\/(.*)$/i.exec(loc);
    return m ? { base: `https://${m[1]}/`, prefix: decodeURIComponent(m[2].split('?')[0]) } : null;
  }

  async function listS3(p, note) {
    const keys = []; let token = '';
    do {
      let r;
      try {
        r = await fetch(`${p.base}?list-type=2&max-keys=1000&prefix=${encodeURIComponent(p.prefix)}${token ? '&continuation-token=' + encodeURIComponent(token) : ''}`);
      } catch (_) {
        throw needCompanion('Browser cannot access this S3 bucket directly (private or CORS restricted). Start bridge.py with --s3 to read it securely with your AWS credentials.');
      }
      if (!r.ok) throw needCompanion(r.status === 403 ? 'That S3 bucket requires authentication.' : `S3 returned HTTP ${r.status}.`);
      const doc = new DOMParser().parseFromString(await r.text(), 'text/xml');
      doc.querySelectorAll('Contents > Key').forEach((k) => keys.push(k.textContent));
      const nt = doc.querySelector('NextContinuationToken');
      token = nt ? nt.textContent : '';
    } while (token && keys.length < 50000);
    if (token && note) note('Listing capped at first 50,000 objects.');
    const mkUrl = (k) => p.base + k.split('/').map(encodeURIComponent).join('/');
    const filt = (re) => keys.filter((k) => re.test(k));
    return finish(
      filt(IMG).map((k) => ({ path: k, url: mkUrl(k) })),
      filt(SIDE).map((k) => ({ path: k, text: async () => (await fetch(mkUrl(k))).text() }))
    );
  }

  async function listWeb(loc) {
    let u;
    try { u = new URL(loc); } catch (_) { throw new Error('That web address is not a valid URL.'); }
    if (/\.zarr\/?$/i.test(u.pathname) && PP.zarr) {
      const z = await PP.zarr.openZarr(PP.zarr.httpStore(u.href));
      return { entries: z.entries, xml: null, plateMapText: null, channelNames: z.channelNames, pixelSize: z.pixelSize, zStep: z.zStep, zarrMeta: z };
    }
    if (IMG.test(u.pathname)) {
      return { entries: [{ path: decodeURIComponent(u.pathname.split('/').pop()), url: u.href }], xml: null, plateMapText: null };
    }
    let r;
    try { r = await fetch(u.href); } catch (_) {
      throw needCompanion('Browser was blocked by CORS when reading that address. Use Choose Folder, a CORS-enabled URL, or start bridge.py locally.');
    }
    if (!r.ok) throw new Error(`Remote server returned HTTP ${r.status}.`);
    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    const base = u.href.endsWith('/') ? u.href : u.href + '/';
    const files = [], side = [];
    doc.querySelectorAll('a[href]').forEach((a) => {
      try {
        const f = new URL(a.getAttribute('href'), base);
        if (f.origin !== u.origin) return;
        const name = decodeURIComponent(f.pathname.split('/').pop());
        if (IMG.test(name)) files.push({ path: name, url: f.href });
        else if (SIDE.test(name)) side.push({ path: name, text: async () => (await fetch(f.href)).text() });
      } catch (_) {}
    });
    if (!files.length) throw new Error('No TIFF, PNG, or JPEG links were found at that page. Provide a directory listing or direct image URL.');
    return finish(files, side);
  }

  async function resolve(text, note) {
    const loc = String(text || '').trim().replace(/^["']|["']$/g, '');
    const k = kind(loc);
    if (k === 'unknown') throw new Error('Unrecognized location format. Enter a local/network path, https:// URL, or s3://bucket/prefix — or use Choose Folder / Load Demo.');
    if (companion && (k === 'path' || k === 's3')) return viaCompanion(loc, note);
    if (k === 'path') throw needCompanion('Browsers cannot directly read filesystem paths for security. Click "Choose Folder" / drag it in, OR launch the local read-only companion (python3 bridge.py --root <dir>).');
    const s3 = s3Parts(loc);
    if (s3 && !IMG.test(s3.prefix)) return listS3(s3, note);
    if (k === 's3') return { entries: [{ path: s3.prefix.split('/').pop(), url: s3.base + s3.prefix.split('/').map(encodeURIComponent).join('/') }], xml: null, plateMapText: null };
    return listWeb(loc);
  }

  PP.sources = { detectCompanion, fromFiles, fromDrop, resolve, kind, s3Parts, get companion() { return companion; } };
  if (typeof module !== 'undefined' && module.exports) module.exports = PP;
})(typeof self !== 'undefined' ? self : globalThis);

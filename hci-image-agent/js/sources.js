/* Resolves "a location" into a list of readable images: folder, files, web address, S3, or a path through the companion. */
(function (root) {
  'use strict';
  const HCI = (root.HCI = root.HCI || {});
  const IMG = /\.(tiff?|png|jpe?g)$/i, SIDE = /(index(\.idx)?\.xml|plate.?map.*\.(csv|tsv|txt))$/i;
  let companion = null;

  async function detectCompanion() {
    if (!/^https?:$/.test(location.protocol)) return null;
    try { const r = await fetch('api/status', { headers: { 'X-HCI': '1' } }); if (r.ok && /json/.test(r.headers.get('content-type') || '')) companion = await r.json(); } catch (e) { companion = null; }
    return companion;
  }
  const kind = (s) => (/^s3:\/\//i.test(s) ? 's3' : /^https?:\/\//i.test(s) ? 'web' : /^(\\\\|\/|~|[A-Za-z]:[\\/]|smb:|file:)/.test(s) ? 'path' : 'unknown');

  async function fromFiles(files) {
    const entries = [], side = [];
    for (const f of files) { const path = (f.fullPath || f.webkitRelativePath || f.name).replace(/^\//, ''); if (IMG.test(path)) entries.push({ path, file: f }); else if (SIDE.test(path)) side.push({ path, text: () => f.text() }); }
    return finish(entries, side);
  }
  async function finish(entries, side) {
    const out = { entries, xml: null, plateMapText: null };
    const x = side.find((s) => /\.xml$/i.test(s.path)), p = side.find((s) => /plate.?map/i.test(s.path));
    if (x) out.xml = await x.text();
    if (p) out.plateMapText = await p.text();
    if (!entries.length) throw new Error('No TIFF, PNG or JPEG images were found there.');
    return out;
  }
  async function fromDrop(items) {
    const roots = [...items].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean), files = [];
    const walk = async (e) => {
      if (e.isFile) { const f = await new Promise((ok, no) => e.file(ok, no)); f.fullPath = e.fullPath; files.push(f); return; }
      const rd = e.createReader();
      for (;;) { const b = await new Promise((ok, no) => rd.readEntries(ok, no)); if (!b.length) break; for (const k of b) await walk(k); }
    };
    for (const e of roots) await walk(e);
    return fromFiles(files);
  }

  const needCompanion = (what) => Object.assign(new Error(what), { needsCompanion: true });

  async function viaCompanion(loc, note) {
    const r = await fetch('api/list?location=' + encodeURIComponent(loc), { headers: { 'X-HCI': '1' } }), j = await r.json();
    if (!r.ok) throw new Error(j.error || 'The companion could not list that location.');
    const url = (p) => new URL('api/file?location=' + encodeURIComponent(loc) + '&path=' + encodeURIComponent(p), location.href).href;
    if (j.truncated && note) note(`Only the first ${j.files.length.toLocaleString('en-US')} files were listed.`);
    const g = (re) => j.files.filter((p) => re.test(p));
    return finish(g(IMG).map((p) => ({ path: p, url: url(p) })), g(SIDE).map((p) => ({ path: p, text: async () => (await fetch(url(p))).text() })));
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
      let r; try { r = await fetch(`${p.base}?list-type=2&max-keys=1000&prefix=${encodeURIComponent(p.prefix)}${token ? '&continuation-token=' + encodeURIComponent(token) : ''}`); }
      catch (e) { throw needCompanion('The browser was not allowed to read that bucket. Private buckets, and buckets without browser access (CORS), need the companion.'); }
      if (!r.ok) throw needCompanion(r.status === 403 ? 'That bucket is private.' : `S3 answered with HTTP ${r.status}.`);
      const d = new DOMParser().parseFromString(await r.text(), 'text/xml');
      d.querySelectorAll('Contents > Key').forEach((k) => keys.push(k.textContent));
      const n = d.querySelector('NextContinuationToken'); token = n ? n.textContent : '';
    } while (token && keys.length < 50000);
    if (token && note) note('Only the first 50,000 objects were listed.');
    const url = (k) => p.base + k.split('/').map(encodeURIComponent).join('/'), g = (re) => keys.filter((k) => re.test(k));
    return finish(g(IMG).map((k) => ({ path: k, url: url(k) })), g(SIDE).map((k) => ({ path: k, text: async () => (await fetch(url(k))).text() })));
  }
  async function listWeb(loc) {
    let u; try { u = new URL(loc); } catch (e) { throw new Error('That web address is not valid.'); }
    if (/\.zarr\/?$/i.test(u.pathname)) throw new Error('OME-Zarr is not supported yet. Export the plate as TIFF.');
    if (IMG.test(u.pathname)) return { entries: [{ path: decodeURIComponent(u.pathname.split('/').pop()), url: u.href }] };
    let r; try { r = await fetch(u.href); } catch (e) { throw needCompanion('The browser was not allowed to read that address. The site must permit it (CORS).'); }
    if (!r.ok) throw new Error(`That address answered with HTTP ${r.status}.`);
    const d = new DOMParser().parseFromString(await r.text(), 'text/html'), base = u.href.endsWith('/') ? u.href : u.href + '/', files = [], side = [];
    d.querySelectorAll('a[href]').forEach((a) => {
      const f = new URL(a.getAttribute('href'), base); if (f.origin !== u.origin) return;
      const n = decodeURIComponent(f.pathname.split('/').pop());
      if (IMG.test(n)) files.push({ path: n, url: f.href }); else if (SIDE.test(n)) side.push({ path: n, text: async () => (await fetch(f.href)).text() });
    });
    if (!files.length) throw new Error('That page does not list any images. Give a folder listing or a direct image address.');
    return finish(files, side);
  }

  async function resolve(text, note) {
    const loc = text.trim().replace(/^"|"$/g, ''), k = kind(loc);
    if (k === 'unknown') throw new Error('I do not recognise that location. Use a folder path, a web address, or s3://bucket/folder.');
    if (companion && (k === 'path' || k === 's3')) return viaCompanion(loc, note);
    if (k === 'path') throw needCompanion('A web page cannot open a folder path by itself.');
    if (root.HCI_EMBEDDED) throw new Error('This copy inside Claude cannot fetch web or S3 addresses. Use Choose folder, or the GitHub version.');
    const s3 = s3Parts(loc);
    return s3 && !IMG.test(s3.prefix) ? listS3(s3, note) : k === 's3' ? { entries: [{ path: s3.prefix.split('/').pop(), url: s3.base + s3.prefix.split('/').map(encodeURIComponent).join('/') }] } : listWeb(loc);
  }

  HCI.sources = { detectCompanion, fromFiles, fromDrop, resolve, kind, s3Parts, get companion() { return companion; } };
  if (typeof module !== 'undefined' && module.exports) module.exports = HCI;
})(typeof self !== 'undefined' ? self : globalThis);

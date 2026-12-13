// XML Prikaz: parses the file off the page's thread (bundled by scripts/bundle.js into ../build/parse-worker.js).
// In: { bytes: ArrayBuffer }. Out: { ok: true, model, decodeMs, parseMs } with the model's typed arrays transferred,
// or { ok: false, error: { reason, line, column } } for a file that is not well-formed XML.
const xml = require('../../shared/xml.js');

self.onmessage = (e) => {
  const t0 = performance.now();
  try {
    const text = xml.decode(new Uint8Array(e.data.bytes));
    const t1 = performance.now();
    const model = xml.parse(text);
    const t2 = performance.now();
    self.postMessage({ ok: true, model, decodeMs: t1 - t0, parseMs: t2 - t1 }, xml.transferables(model));
  } catch (err) {
    const known = err && err.name === 'XmlError';
    self.postMessage({ ok: false, error: known ? { reason: err.reason, line: err.line, column: err.column } : { reason: String(err && err.message || err), line: 0, column: 0 } });
  }
};

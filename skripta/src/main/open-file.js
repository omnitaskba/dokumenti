'use strict';
// The one place a script file is read and checked before it is opened (pure apart from the injected fs; tested by
// npm test). Every open route in main.js (File ▸ Open, command-line files, a second launch, macOS open-file / Dock
// drop, drag and drop onto a window, Open Recent) goes through main.js openPath(), which calls readScript() and
// nothing else to read a script.
//
// readScript(file) -> { text (LF, no BOM), format: 'fountain'|'fdx', canSaveInPlace, style: { format, eol, bom, frame },
//                       importedEmpty }  or throws an Error with
//   skriptaUnsupported: not a type Skripta opens (or a Final Draft file that is not a script)
//   skriptaUnreadable:  a damaged / binary / non-Final-Draft file
//   code:               the fs error (ENOENT, EACCES …)
// Fountain: 0 bytes is a valid empty script; NUL bytes or invalid UTF-8 are refused. Final Draft: fdx.checkFile
// (well-formed to the end, <FinalDraft> root, <Content>, DocumentType "Script"); 0 bytes is refused.
const fs = require('fs');
const path = require('path');
const textfile = require('../shared/textfile');
const fountain = require('../shared/fountain');
const fdx = require('../shared/fdx');
const model = require('../shared/model');

const FOUNTAIN = ['fountain', 'spmd', 'txt'];
const FDX = ['fdx'];
const OPENABLE = [...FOUNTAIN, ...FDX];
const ext = f => path.extname(String(f)).slice(1).toLowerCase();
const isTempFile = f => /\.skripta-\d+\.tmp$/i.test(String(f || ''));

const fail = (flag, message) => Object.assign(new Error(message), { [flag]: true });

function decodeUtf8(buf) {
  if (buf.includes(0)) throw fail('skriptaUnreadable', 'binary content (NUL bytes)');
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch (e) { throw fail('skriptaUnreadable', 'not UTF-8 text'); }
}

// A Final Draft import with no scene and no text at all: never saved back over its source without Save As
function isEmptyImport(doc) {
  const tp = doc.titlePage || {};
  const tpText = Object.entries(tp).some(([k, v]) => (k === 'extra' ? (v || []).length : String(v || '').trim()));
  return !tpText && !(doc.blocks || []).some(b => b.type === 'scene' || model.blockText(b).trim());
}

// a failure carries diagStage (read / decode / fdx.check / fdx.parse / fountain.frame) for the opt-in diagnostics
function readScript(file, opts = {}) {
  const at = { stage: 'type' };
  try { return readScriptAt(file, opts, at); } catch (err) {
    if (err && typeof err === 'object' && !err.diagStage) { try { err.diagStage = at.stage; } catch (x) { /* frozen */ } }
    throw err;
  }
}
function readScriptAt(file, { fsImpl = fs } = {}, at) {
  const e = ext(file);
  if (!OPENABLE.includes(e) || isTempFile(file)) throw fail('skriptaUnsupported', 'unsupported type .' + e);
  at.stage = 'read';
  const buf = fsImpl.readFileSync(file);
  at.stage = 'decode';
  const format = FDX.includes(e) ? 'fdx' : 'fountain';
  if (format === 'fdx' && buf.length === 0) throw fail('skriptaUnreadable', 'empty Final Draft file');
  // CRLF and a UTF-8 BOM are read as plain LF text and written back as they were (src/shared/textfile.js)
  const { text, eol, bom } = textfile.decode(decodeUtf8(buf));
  let importedEmpty = false;
  if (format === 'fdx') {
    at.stage = 'fdx.check';
    const c = fdx.checkFile(text);
    if (!c.ok) throw fail(c.kind === 'unsupported' ? 'skriptaUnsupported' : 'skriptaUnreadable', 'not a Final Draft script: ' + c.reason);
    at.stage = 'fdx.parse';
    importedEmpty = isEmptyImport(fdx.parse(text));
  }
  // Fountain files are saved in place; a Final Draft file only once the user chooses to keep .fdx. A Fountain file
  // also keeps the blank lines before, after and around its title page (fountain.frame)
  at.stage = 'fountain.frame';
  const frame = format === 'fountain' ? fountain.frame(text) : null;
  return { text, format, canSaveInPlace: format === 'fountain', style: { format, eol, bom, frame }, importedEmpty };
}

module.exports = { readScript, isEmptyImport, OPENABLE, FOUNTAIN, FDX, isTempFile };

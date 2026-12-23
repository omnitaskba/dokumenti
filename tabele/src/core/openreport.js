'use strict';
// What a failed (or only partly successful) open or save sends through the opt-in error report (the shared
// diagnostics client's error event, the same channel as uncaught errors): the error's class, message and stack.
// The file event alone carries only the class ("TypeError"), which says nothing about the cause.
//
// Workbook content is taken out here (ExcelJS puts sheet names into some messages, a parser may quote a value);
// paths, file names, the user name and e-mail addresses are removed afterwards by the shared scrubber
// (diagnostics-core scrub()), which every error event passes through. Nothing is sent unless the user opted in.

const MAX_FRAMES = 15;

/** true for errors of the file system (no permission, missing, busy, full disk): not a fault of Tabele. */
function isFileSystemError(err) {
  return !!err && typeof err.code === 'string' && /^E[A-Z]+$/.test(err.code);
}

function contentFree(message) {
  return String(message == null ? '' : message)
    // "Worksheet name Q1 'x' exceeds 31 chars", "Worksheet name X cannot include any of …"
    .replace(/\b(worksheet name)\s+[\s\S]*?\s+(exceeds|cannot include)\b/gi, '$1 [name] $2')
    // "Worksheet name already exists: X", "… cannot be a single quotation mark: X", "The name "History" is protected"
    .replace(/\b(already exists|quotation mark|is protected|name|value|text|formula|string)\s*:\s*[^\n]*/gi, '$1: [text]')
    .replace(/"[^"\n]{0,200}"/g, '"[text]"')
    .replace(/[“„][^”“\n]{0,200}[”“]/g, '“[text]”')
    .slice(0, 400);
}

/**
 * err -> { name, message, stack } for support.error('main', …). context ('open xlsx', 'save xlsx',
 * 'open xlsx, recovered without tables') leads the message, so these reports group apart from other errors.
 */
function reportableError(err, context) {
  const e = err && typeof err === 'object' ? err : { message: String(err) };
  const name = typeof e.name === 'string' && /^[\w.$-]{1,60}$/.test(e.name) ? e.name : 'Error';
  const message = (context ? `[${context}] ` : '') + contentFree(e.message);
  // stack frames that point into code only (a .js file, node: internals, native): never a document's path
  const frames = String(e.stack || '').split('\n')
    .filter(l => /^\s+at\s/.test(l) && (/\.(?:js|mjs|cjs)(?::\d+){1,2}\)?\s*$/.test(l) || /\((?:node:[^)]*|native|<anonymous>)\)\s*$|\sat\s(?:node:\S+|<anonymous>)\s*$/.test(l)))
    .slice(0, MAX_FRAMES);
  return { name, message, stack: [`${name}: ${message}`, ...frames].join('\n') };
}

module.exports = { reportableError, isFileSystemError, contentFree };

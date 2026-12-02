'use strict';
// Pure decisions for closing windows and reusing the empty untitled window (unit-tested in test/run.js).
//
// A window closes only when it has no unsaved changes, after a successful save, or after an explicit "Don't Save".
// Cancel, a cancelled Save dialog and a failed save keep it open and dirty, and cancel a pending quit.

const SAVE = 0;
const DONT_SAVE = 1;
const CANCEL = 2; // also Esc / closing the message box

// On a window's 'close' event: 'close' (let it close now), 'prompt' (prevent, ask Save / Don't Save / Cancel) or
// 'wait' (prevent: a prompt for this window is already open, e.g. a second click on the close button).
function onClose({ forceClose = false, dirty = false, prompting = false, smokeSkip = false } = {}) {
  if (forceClose) return 'close';
  if (prompting) return 'wait';
  if (!dirty || smokeSkip) return 'close';
  return 'prompt';
}

// After the prompt: response is the button index; saved is the result of the save (true only when the file was
// written). Returns 'close' or 'stay'. Anything unexpected stays.
function afterPrompt({ response, saved = false } = {}) {
  if (response === DONT_SAVE) return 'close';
  if (response === SAVE && saved === true) return 'close';
  return 'stay';
}

// The empty untitled window is replaced by a file opened next to it only when it is untitled and has never been
// edited: no file, never marked dirty (even if undone since), and the page says its undo history and title page are
// empty. pristine is the page's answer (null when the page did not answer: then it is kept).
function canReuseUntitled({ filePath = null, dirty = false, touched = false, pristine = null } = {}) {
  return !filePath && !dirty && !touched && pristine === true;
}

// Quitting is all or nothing. Every dirty window is resolved first, one at a time (ask: Save / Don't Save / Cancel;
// save: true only when the file was written). Only when all are resolved may any window close; a Cancel, a cancelled
// or failed Save As stops at once and nothing closes: clean windows stay open, windows saved in this pass stay open
// (saved), windows answered "Don't Save" stay open and dirty.
// Returns { quit, saved: [docs], discarded: [docs], stoppedAt: doc | null }.
async function resolveQuit(docs, { isDirty, ask, save }) {
  const saved = [];
  const discarded = [];
  for (const doc of docs) {
    if (!isDirty(doc)) continue;
    let response;
    try { response = await ask(doc); } catch (e) { response = CANCEL; }
    let ok = false;
    if (response === SAVE) { try { ok = (await save(doc)) === true; } catch (e) { ok = false; } }
    const step = afterPrompt({ response, saved: ok });
    if (step !== 'close') return { quit: false, saved, discarded, stoppedAt: doc };
    (response === DONT_SAVE ? discarded : saved).push(doc);
  }
  return { quit: true, saved, discarded, stoppedAt: null };
}

// Any document with unsaved changes right now? Each page is asked directly (its "differs from the saved state" answer,
// which also covers edits whose message to main is still on its way); main's cached flag is only the fallback for a
// page that does not answer. Used by the updater right before it restarts (saveForRestart).
async function anyDirty(docs, { askPage, cached }) {
  for (const doc of docs) {
    let answer = null;
    try { answer = await askPage(doc); } catch (e) { answer = null; }
    if (answer === true) return true;
    if (answer !== false && cached(doc)) return true;
  }
  return false;
}

// A Final Draft file whose import gave no scene and no text (doc.emptyImportOf = its path): saving must not
// overwrite it unless the user picked the file in the Save dialog (callers only ask this for targets they did not
// get from the dialog).
function blocksEmptyImportOverwrite(doc, target, pathImpl = require('path')) {
  if (!doc || !doc.emptyImportOf || !target) return false;
  const a = pathImpl.resolve(doc.emptyImportOf), b = pathImpl.resolve(target);
  return pathImpl === require('path').win32 ? a.toLowerCase() === b.toLowerCase() : a === b;
}

module.exports = { blocksEmptyImportOverwrite, onClose, afterPrompt, canReuseUntitled, resolveQuit, anyDirty, SAVE, DONT_SAVE, CANCEL };

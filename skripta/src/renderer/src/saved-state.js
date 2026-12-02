'use strict';
// The last opened or saved state of a script, for the unsaved marker: a script is dirty only while it differs from
// it (undo back to the saved text clears the marker, redo sets it again). The ProseMirror doc is compared with
// doc.eq: unchanged blocks are the same objects, so only changed ones are walked (cheap, also in a 120-page script).
// The title page is compared as normalised JSON.
const model = require('../../shared/model');

const titlePageKey = (tp) => JSON.stringify(model.normalizeDoc({ titlePage: tp || {}, blocks: [] }).titlePage);

function createSavedState() {
  let saved = { doc: null, titlePage: '' };
  return {
    mark(doc, titlePage) { saved = { doc, titlePage: typeof titlePage === 'string' ? titlePage : titlePageKey(titlePage) }; },
    differs(doc, titlePage) { return !doc || !saved.doc || !doc.eq(saved.doc) || titlePageKey(titlePage) !== saved.titlePage; },
  };
}

module.exports = { createSavedState, titlePageKey };

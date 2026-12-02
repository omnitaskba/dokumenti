'use strict';
// The detail line of the "could not be saved" dialog (pure; tested by npm test; same as Tekst's src/main/save-error.js):
// a short, localised explanation chosen by the error's code instead of the raw system message ("EPERM: operation not permitted, rename …"),
// which shows full temp-file paths. Only the target's file name is shown; the raw error goes to the console.
const KEYS = {
  EACCES: 'dialog.saveError.permission',
  EPERM: 'dialog.saveError.permission',
  EROFS: 'dialog.saveError.permission',
  EBUSY: 'dialog.saveError.busy',
  ETXTBSY: 'dialog.saveError.busy',
  ENOSPC: 'dialog.saveError.full',
  EDQUOT: 'dialog.saveError.full',
  ENOENT: 'dialog.saveError.missing',
};
const GENERIC = 'dialog.saveError.generic';

function saveErrorKey(err) {
  const code = err && typeof err.code === 'string' ? err.code.toUpperCase() : '';
  return KEYS[code] || GENERIC;
}

/** `name` is the target's file name (no folder); `t` is i18n.t. */
function saveErrorDetail(err, name, t) {
  return t(saveErrorKey(err), { name: String(name || '') });
}

module.exports = { saveErrorKey, saveErrorDetail, SAVE_ERROR_KEYS: [...new Set([...Object.values(KEYS), GENERIC])] };

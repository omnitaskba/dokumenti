'use strict';
// The detail line of the "could not be saved" / "could not be opened" dialogs (pure; tested by npm test): a short,
// localised explanation chosen by the error's code instead of the raw system message ("EPERM: operation not
// permitted, rename '<full path>'"). Only the file name is shown, never a folder; the raw error goes to the console.
// Same mapping as Tekst (src/main/save-error.js there).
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

const code = err => (err && typeof err.code === 'string' ? err.code.toUpperCase() : '');

function saveErrorKey(err) {
  return KEYS[code(err)] || GENERIC;
}

/** `name` is the target's file name (no folder); `t` is i18n.t. */
function saveErrorDetail(err, name, t) {
  return t(saveErrorKey(err), { name: String(name || '') });
}

// Opening: the file is gone, not readable for this user, or not a script Skripta can read (unsupported type,
// broken Final Draft XML). err.skriptaUnsupported / err.skriptaUnreadable are set by main.js loadFile.
const OPEN_KEYS = {
  ENOENT: 'dialog.openError.missing',
  ENOTDIR: 'dialog.openError.missing',
  EACCES: 'dialog.openError.permission',
  EPERM: 'dialog.openError.permission',
  EISDIR: 'dialog.openError.unreadable',
  EBUSY: 'dialog.saveError.busy',
};
function openErrorKey(err) {
  if (err && err.skriptaUnsupported) return 'dialog.openError.unsupported';
  if (err && err.skriptaUnreadable) return 'dialog.openError.unreadable';
  return OPEN_KEYS[code(err)] || 'dialog.openError.generic';
}
function openErrorDetail(err, name, t) {
  return t(openErrorKey(err), { name: String(name || '') });
}

module.exports = {
  saveErrorKey, saveErrorDetail, openErrorKey, openErrorDetail,
  SAVE_ERROR_KEYS: [...new Set([...Object.values(KEYS), GENERIC])],
  OPEN_ERROR_KEYS: [...new Set([...Object.values(OPEN_KEYS), 'dialog.openError.unsupported', 'dialog.openError.unreadable', 'dialog.openError.generic'])],
};

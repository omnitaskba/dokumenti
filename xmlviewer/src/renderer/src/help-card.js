'use strict';
// The Help tab of the primary menu (last tab), as in Tabele and Tekst (../dokumenti-ui/README.md): labelled buttons
// (icon + text, shared class .dk-labelbtn; icons report, idea, update, info) in two clusters (the end of a cluster draws the separator):
//   Report a problem | Request a feature  ||  Check for updates… | About Skripta
// The report form opens with its kind preselected: invoke('support:open-feedback', type), type 'problem' or 'request'
// (feedback-core.js TYPES). The other two run the same actions as the native menu items (the updater's own
// 'update:check-now', which opens its window over this one; 'help:about' in main.js). command: the renderer's
// USAGE key (usage ids app.report / app.request-feature / app.check-updates / app.about, as in Tabele's Help tab).
const HELP_CLUSTERS = [
  [
    { id: 'btn-help-report', icon: 'report', label: 'help.report', command: 'report', action: { kind: 'feedback', type: 'problem' } },
    { id: 'btn-help-feature', icon: 'idea', label: 'help.feature', command: 'requestFeature', action: { kind: 'feedback', type: 'request' } },
  ],
  [
    { id: 'btn-help-updates', icon: 'update', label: 'help.checkUpdates', command: 'checkUpdates', action: { kind: 'ipc', channel: 'update:check-now' } },
    { id: 'btn-help-about', icon: 'info', label: 'help.about', command: 'about', action: { kind: 'ipc', channel: 'help:about' } },
  ],
];

// The clusters to show: without "Check for updates…" in a Microsoft Store copy (the Store updates it;
// updatesInApp = the preload's updatesInApp, false only there), as in Tabele's and Tekst's Help tab.
function helpClusters({ updatesInApp = true } = {}) {
  return HELP_CLUSTERS.map(items => items.filter(i => updatesInApp || i.command !== 'checkUpdates'));
}

// the IPC call for an action: [channel, ...args]
function helpInvoke(action) {
  if (action.kind === 'feedback') return ['support:open-feedback', action.type];
  return [action.channel];
}

module.exports = { HELP_CLUSTERS, helpClusters, helpInvoke };

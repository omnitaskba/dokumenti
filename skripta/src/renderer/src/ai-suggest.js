'use strict';
// AI "Suggest summary" in a window: which scenes are asked for, the queue (at most 2 requests in flight, shared by a
// single suggestion and "all empty scenes"; it waits out the service's burst limit by itself and goes on), the card
// statuses and writing the answers into the document. The request itself is made by the main process ('ai:summary',
// src/main/ai.js); the scene text, the answer's sanitising and the queue are src/shared/ai-summary.js. An answer becomes
// the scene's summary in one transaction of its own (one undo step per scene, marks the script Edited) and only while
// that scene still has no summary: one typed meanwhile wins. A scene is followed through every later transaction by
// its heading's position; a scene deleted (or moved) while its request is on its way gets nothing.
const { closeHistory } = require('prosemirror-history');
const { sceneSummaries, setSummaryTr } = require('./summaries');
const { fromPM } = require('./convert');
const shared = require('../../shared/ai-summary');

// opts: { getView, invoke(channel, ...args), enabled() -> bool, askConsent() -> Promise<bool>, alert(message, detail),
//         t, onChange() (statuses or progress changed) }
function createAiSuggest(opts) {
  const { t } = opts;
  let seq = 0;
  let entries = []; // { id, pos (before the scene heading), status: 'pending' | 'empty' | 'long' | 'failed' }
  let quota = { remaining: null, limit: null };
  let lastStop = null;
  const view = () => opts.getView();

  const queue = shared.createQueue({
    request: job => opts.invoke('ai:summary', job.scriptSample ? { id: job.id, heading: job.heading, text: job.text, scriptSample: job.scriptSample } : { id: job.id, heading: job.heading, text: job.text }),
    onResult: (job, a) => result(job, a),
    onChange: (st) => { if (!st.busy) entries = entries.filter(e => e.status !== 'pending'); opts.onChange(); },
  });

  const entry = id => entries.find(e => e.id === id);
  const setStatus = (pos, status, id = 'x' + (++seq)) => {
    entries = entries.filter(e => e.pos !== pos);
    if (status) entries.push({ id, pos, status });
  };

  // every document change: the tracked scenes follow their headings; a deleted heading drops its entry
  function mapThrough(tr) {
    if (!tr.docChanged || !entries.length) return;
    entries = entries.filter((e) => {
      const r = tr.mapping.mapResult(e.pos, 1);
      if (r.deleted) return false;
      e.pos = r.pos;
      return true;
    });
  }

  // The status of the scene whose heading starts at `pos` (null: none)
  function statusAt(pos) {
    const e = entries.find(x => x.pos === pos);
    return e ? e.status : null;
  }

  // Asks for the summaries of the scenes k (scene order) that have none. Returns the number of requests queued.
  async function suggest(ks) {
    if (!opts.enabled() && !(await opts.askConsent())) return 0;
    lastStop = null;
    const doc = view().state.doc;
    const sums = sceneSummaries(doc);
    const blocks = fromPM(doc);
    const scriptSample = shared.scriptSample(blocks); // one sample of the whole script for every scene of this call
    const jobs = [];
    for (const k of ks) {
      const s = sums[k];
      if (!s || s.paragraphs.some(p => p.trim())) continue; // never over an existing summary
      if (entries.some(e => e.pos === s.pos && e.status === 'pending')) continue;
      const { heading, text } = shared.sceneText(blocks, s.index);
      const check = shared.textCheck(text);
      if (check !== 'ok') { setStatus(s.pos, check); continue; }
      const id = 's' + (++seq);
      setStatus(s.pos, 'pending', id);
      jobs.push(scriptSample ? { id, heading, text, scriptSample } : { id, heading, text });
    }
    opts.onChange();
    queue.add(jobs);
    return jobs.length;
  }

  function result(job, a) {
    if (a.limit != null) quota = { remaining: a.remaining, limit: a.limit };
    const e = entry(job.id);
    const step = shared.nextStep(a.kind);
    if (e) {
      if (step === 'apply') { entries = entries.filter(x => x !== e); write(e.pos, a.paragraphs); }
      else if (step === 'skip') e.status = 'failed';
      else if (a.again || step === 'stop') entries = entries.filter(x => x !== e);
    }
    if ((a.again || step === 'stop') && !lastStop) {
      lastStop = a.kind;
      const m = stopMessage(a);
      if (m) opts.alert(m.message, m.detail);
    }
  }

  // The answer becomes the scene's summary: only when the heading is still a scene heading without a summary
  function write(pos, paragraphs) {
    const v = view();
    const s = sceneSummaries(v.state.doc).find(x => x.pos === pos);
    if (!s || s.paragraphs.length) return false;
    v.dispatch(closeHistory(setSummaryTr(v.state.tr, s.index, paragraphs.join('\n'))));
    return true;
  }

  function stopMessage(a) {
    if (a.kind === 'quota') return { message: t('ai.stop.quota'), detail: t('ai.stop.quotaDetail') };
    if (a.kind === 'budget') return { message: t('ai.stop.budget'), detail: t('ai.stop.budgetDetail') };
    if (a.kind === 'rate_limited') return { message: t('ai.stop.busy'), detail: t('ai.stop.busyDetail') };
    if (a.kind === 'unavailable') return { message: t('ai.stop.unavailable'), detail: t('ai.stop.unavailableDetail') };
    return null; // 'disabled': turned off in Settings meanwhile
  }

  function cancel() {
    queue.cancel();
    entries = entries.filter(e => e.status !== 'pending');
    opts.invoke('ai:cancel');
    opts.onChange();
  }

  // the line for the Treatment view's bar: progress while busy, else nothing; paused: waiting for the service's burst
  // limit before going on by itself; and the daily allowance
  function progress() {
    const st = queue.state();
    return { busy: st.busy, paused: st.busy && st.paused, done: st.done, total: st.total, remaining: quota.remaining, limit: quota.limit };
  }

  return { suggest, cancel, mapThrough, statusAt, progress, state: () => queue.state(), entries: () => entries.map(e => ({ ...e })) };
}

module.exports = { createAiSuggest };

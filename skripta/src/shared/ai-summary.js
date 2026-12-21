'use strict';
// AI "Suggest summary": the pure parts, shared by the main process (request, answer) and the renderer (scene text,
// batch). The Dokumenti AI service (POST /summary) writes a scene's summary from its text; the main process makes the
// request (src/main/ai.js). Nothing here touches the network or the DOM.
const { blockText } = require('./model');

const MIN_TEXT = 20; // shorter (after trimming): nothing to summarise, no request
const MAX_TEXT = 24000; // longer: "scene too long", no request (never truncated silently)
const MAX_HEADING = 200;
const MAX_SUMMARY = 600; // characters of the answer kept
const MAX_PARAGRAPHS = 3;
// The service's burst limit (about 20 requests a minute per IP) answers 429 rate_limited: the queue pauses every new
// request, then asks for the same scene again, for as long as answers keep getting through in between.
const RATE_LIMIT_WAIT_MS = 20000; // a pause without Retry-After: 20 s, the next one in a row 40 s, then 60 s, ...
const MAX_WAIT_MS = 65000; // ... never longer than this (Retry-After included)
const MIN_WAIT_MS = 1000;
const PACE_MS = 3500; // after the first burst answer: at most one request start per 3.5 s (~17 a minute)
const MAX_PAUSES = 6; // this many pauses in a row with no answer in between: the run stops ("busy", about 5 min)
const SAMPLE_CHARS = 1200; // scriptSample: the first characters (code points) of the script's action and dialogue
const MAX_SAMPLE = 1500; // the service's limit for scriptSample (code points), checked in the main process

// The scene whose heading is block `sceneIndex`, as plain text: its blocks up to the next scene heading. Action,
// CHARACTER names, (parentheticals), dialogue, lyrics, shots and transitions; never its summary, sections, stray
// synopses or notes. One blank line between elements, none inside a speech. -> { heading, text }
const SPOKEN = new Set(['parenthetical', 'dialogue', 'lyrics']);
const LEFT_OUT = new Set(['synopsis', 'section', 'note', 'page_break']);
function sceneText(blocks, sceneIndex) {
  const b = blocks[sceneIndex];
  if (!b || b.type !== 'scene') return { heading: '', text: '' };
  const heading = blockText(b).trim().toUpperCase().slice(0, MAX_HEADING);
  const parts = [];
  let speech = false;
  for (let i = sceneIndex + 1; i < blocks.length && blocks[i].type !== 'scene'; i++) {
    const x = blocks[i];
    if (LEFT_OUT.has(x.type)) continue;
    let s = blockText(x).replace(/\r\n?/g, '\n').trim();
    if (!s) continue;
    if (x.type === 'character' || x.type === 'transition' || x.type === 'shot') s = s.toUpperCase();
    if (x.type === 'parenthetical' && !/^\(.*\)$/s.test(s)) s = '(' + s.replace(/^\(|\)$/g, '') + ')';
    const inSpeech = SPOKEN.has(x.type) && speech;
    if (parts.length) parts.push(inSpeech ? '\n' : '\n\n');
    parts.push(s);
    speech = x.type === 'character' || inSpeech;
  }
  return { heading, text: parts.join('') };
}

// A sample of the whole script for the service to write the summary in the script's language: the action and
// dialogue text of every scene in order (plain text, blocks joined with newlines), never scene headings, character
// names, parentheticals, transitions, shots, lyrics, sections, notes, hidden summaries or the title page. Trimmed, at
// most `max` characters (code points), cut after the last whole word. '' when the script has no such text (the
// request then has no scriptSample).
const SAMPLE_TYPES = new Set(['action', 'dialogue']);
function scriptSample(blocks, max = SAMPLE_CHARS) {
  const text = (blocks || []).filter(b => b && SAMPLE_TYPES.has(b.type))
    .map(b => blockText(b).replace(/\r\n?/g, '\n').trim()).filter(Boolean).join('\n').trim();
  const cps = Array.from(text);
  if (cps.length <= max) return text;
  let cut = cps.slice(0, max).join('');
  if (!/\s/.test(cps[max])) { const m = /^[\s\S]*\s/.exec(cut); if (m) cut = m[0]; } // one word longer than max: cut hard
  return cut.trim();
}

// 'empty' (under MIN_TEXT characters after trimming), 'long' (over MAX_TEXT) or 'ok'
function textCheck(text) {
  const n = String(text || '').trim().length;
  if (n < MIN_TEXT) return 'empty';
  if (n > MAX_TEXT) return 'long';
  return 'ok';
}

// The service's summary is untrusted text: control and bidi-override characters removed, at most MAX_SUMMARY
// characters, split into paragraphs on blank lines (line breaks inside a paragraph become spaces), at most
// MAX_PARAGRAPHS (the rest joins the last one). -> [paragraph] (empty when nothing is left). Plain text only: the
// caller puts it into synopsis blocks as text nodes, never as markup.
function sanitizeSummary(value) {
  if (typeof value !== 'string') return [];
  let s = value.replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
  s = s.replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿￹-￻]/g, '');
  s = s.trim();
  if (s.length > MAX_SUMMARY) s = Array.from(s).slice(0, MAX_SUMMARY).join('').trim();
  const paras = s.split(/\n[  ]*\n+/).map(p => p.replace(/\s*\n\s*/g, ' ').replace(/ {2,}/g, ' ').trim()).filter(Boolean);
  if (paras.length > MAX_PARAGRAPHS) paras.splice(MAX_PARAGRAPHS - 1, paras.length, paras.slice(MAX_PARAGRAPHS - 1).join(' '));
  return paras;
}

const count = v => (Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

// A 429 is the daily cap (per install, per IP) only when its error code says so ('quota', or one starting with quota or
// daily); any other 429 is the burst limit: wait and ask again.
const DAILY = /^(quota|daily)/i;

// Retry-After (header: seconds or an HTTP date; or a retryAfter number of seconds in the body) -> ms, or null
function retryAfterMs(header, body, now = Date.now()) {
  let ms = null;
  const h = typeof header === 'string' ? header.trim() : '';
  if (/^\d+(\.\d+)?$/.test(h)) ms = Number(h) * 1000;
  else if (h && Number.isFinite(Date.parse(h))) ms = Date.parse(h) - now;
  else if (Number.isFinite(body) && body >= 0) ms = body * 1000;
  return ms === null || !Number.isFinite(ms) ? null : Math.max(0, Math.round(ms));
}

// One answer of POST /summary -> { kind, paragraphs?, remaining, limit, resetAt?, retryAfterMs? }. kind: 'ok',
// 'declined', 'invalid', 'too_large' (this scene only: the batch goes on), 'rate_limited' (the burst limit: pause,
// then ask again), 'quota', 'budget', 'unavailable' (the batch stops), 'cancelled'.
// r: { status, json, retryAfter (the Retry-After header), networkError, cancelled }.
function mapResponse(r) {
  const j = r && r.json && typeof r.json === 'object' ? r.json : {};
  const meta = { remaining: count(j.remaining), limit: count(j.limit) };
  if (r && r.cancelled) return { kind: 'cancelled', ...meta };
  const status = r ? r.status : 0;
  if (status === 200 && j.ok === true) {
    const paragraphs = sanitizeSummary(j.summary);
    return paragraphs.length ? { kind: 'ok', paragraphs, ...meta } : { kind: 'declined', ...meta };
  }
  if (status === 422) return { kind: 'declined', ...meta };
  if (status === 400) return { kind: 'invalid', ...meta };
  if (status === 413) return { kind: 'too_large', ...meta };
  if (status === 429 && typeof j.error === 'string' && DAILY.test(j.error)) return { kind: 'quota', ...meta, resetAt: typeof j.resetAt === 'string' ? j.resetAt.slice(0, 40) : null };
  if (status === 429) {
    const wait = retryAfterMs(r.retryAfter, j.retryAfter);
    return wait === null ? { kind: 'rate_limited', ...meta } : { kind: 'rate_limited', ...meta, retryAfterMs: wait };
  }
  if (status === 503 && j.error === 'budget') return { kind: 'budget', ...meta };
  return { kind: 'unavailable', ...meta }; // 502, other 5xx, network error, timeout, an unreadable answer
}

const STOPS = new Set(['quota', 'budget', 'unavailable', 'disabled']);
// What a batch does after an answer: 'apply', 'skip' (go on with the next scene), 'retry', 'stop'
function nextStep(kind) {
  if (kind === 'ok') return 'apply';
  if (kind === 'rate_limited') return 'retry';
  if (STOPS.has(kind)) return 'stop';
  return 'skip';
}

// The suggestion queue of one window: jobs (one scene each) run in order with at most `concurrency` requests in
// flight; a single suggestion and "all empty scenes" share it. request(job) -> mapped answer (never throws; a throw
// counts as 'unavailable'); onResult(job, answer) for every final answer; onChange(state()) whenever the counts change.
// A 'rate_limited' answer (the service's burst limit) pauses the queue: no request starts until the pause is over
// (Retry-After when the answer has one, else waitMs, 2 x waitMs, ... for pauses in a row; between minWaitMs and
// maxWaitMs), then that job is asked again. From the first such answer on, request starts are spaced paceMs apart.
// After maxPauses pauses in a row without any other answer in between the queue stops (kind 'rate_limited',
// answer.again). state().paused: a pause is on. A stop drops the waiting jobs (answers already on their way still
// arrive) and ends a pause at once. cancel() drops everything, a pause included: answers of the jobs in flight are
// discarded. Counts restart when jobs are added to an idle queue. sleep(ms) and now() can be replaced in tests.
function createQueue({ request, onResult = () => {}, onChange = () => {}, concurrency = 2, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now,
  waitMs = RATE_LIMIT_WAIT_MS, minWaitMs = MIN_WAIT_MS, maxWaitMs = MAX_WAIT_MS, paceMs = PACE_MS, maxPauses = MAX_PAUSES } = {}) {
  const waiting = [];
  let active = 0, live = 0, total = 0, done = 0, stopped = null, generation = 0; // live: in flight and not cancelled
  let pause = null; // { started, until, promise } while new requests wait for the burst limit
  let pausesInRow = 0, lastPauseStart = -Infinity, paced = false, nextStart = 0;
  // every wait ends early on cancel() or a stop
  let release, released;
  const arm = () => { released = new Promise((r) => { release = r; }); };
  arm();
  const wakeAll = () => { const r = release; arm(); r(); };
  const wait = ms => Promise.race([sleep(ms), released]);
  const state = () => ({ total, done, active, waiting: waiting.length, stopped, busy: live > 0 || waiting.length > 0, paused: !!pause && live > 0 });
  const ask = async job => { try { return (await request(job)) || { kind: 'unavailable' }; } catch (e) { return { kind: 'unavailable' }; } };
  function startPause(ms) {
    const p = { started: now(), until: now() + ms };
    p.promise = wait(ms).then(() => {
      if (pause !== p) return;
      pause = null;
      onChange(state());
    });
    pause = p;
    lastPauseStart = p.started;
    onChange(state());
  }
  const gone = gen => gen !== generation || !!stopped;
  async function run(job, gen) {
    active++;
    live++;
    try {
      let a;
      for (;;) {
        while (pause && !gone(gen)) await pause.promise;
        if (gone(gen)) return;
        if (paced) { // keep under the burst limit: one start per paceMs
          const t = now();
          const at = Math.max(t, nextStart);
          nextStart = at + paceMs;
          if (at > t) {
            await wait(at - t);
            if (gone(gen)) return;
            if (pause) continue;
          }
        }
        const sentAt = now();
        a = await ask(job);
        if (gen !== generation) return;
        if (a.kind !== 'rate_limited') { pausesInRow = 0; break; }
        if (stopped) return; // the run stopped meanwhile: this scene is dropped like the waiting ones
        paced = true;
        if (pause || sentAt < lastPauseStart) continue; // a pause is on, or this was sent before the latest one began
        if (++pausesInRow > maxPauses) { a = { ...a, again: true }; break; }
        const ms = a.retryAfterMs != null ? a.retryAfterMs : waitMs * pausesInRow;
        startPause(Math.min(maxWaitMs, Math.max(minWaitMs, ms)));
      }
      done++;
      if (nextStep(a.kind) === 'stop' || a.again) {
        stopped = stopped || a.kind;
        waiting.length = 0;
        pause = null;
        wakeAll();
      }
      onResult(job, a);
    } finally {
      active--;
      if (gen === generation) live--;
      pump();
      onChange(state());
    }
  }
  function pump() {
    while (!stopped && active < concurrency && waiting.length) run(waiting.shift(), generation);
  }
  function add(jobs) {
    if (!jobs.length) return state();
    if (!live && !waiting.length) { total = 0; done = 0; stopped = null; pausesInRow = 0; }
    if (stopped) return state();
    waiting.push(...jobs);
    total += jobs.length;
    pump();
    onChange(state());
    return state();
  }
  function cancel() {
    generation++;
    waiting.length = 0;
    live = 0; total = 0; done = 0; stopped = null;
    pause = null; pausesInRow = 0;
    wakeAll();
    onChange(state());
  }
  return { add, cancel, state };
}

module.exports = { MIN_TEXT, MAX_TEXT, MAX_HEADING, MAX_SUMMARY, MAX_PARAGRAPHS, RATE_LIMIT_WAIT_MS, MAX_WAIT_MS, PACE_MS, MAX_PAUSES, SAMPLE_CHARS, retryAfterMs, MAX_SAMPLE, sceneText, scriptSample, textCheck, sanitizeSummary, mapResponse, nextStep, createQueue };

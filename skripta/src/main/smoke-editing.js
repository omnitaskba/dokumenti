'use strict';
// "editing" group of the hidden --smoke-test mode (see smoke.js): caret, selection, deletion, Enter, paste and
// IME composition in the real editor. Input goes to the test window's web contents only (sendInputEvent; the
// composition through the page's own DevTools protocol, Input.imeSetComposition / Input.insertText); never
// OS-level input, never the system clipboard (pastes are synthetic paste events with their own DataTransfer).
// One check per defect fixed (flow.js, summaries.js guardKeys), plus a few baseline checks of native editing.
// Every check undoes its edit. Run alone: SKRIPTA_SMOKE_ONLY=editing (see test/smoke.js). Returns { ok, failures, notes }.
// (⌘←/→/↑/↓ and ⌘⌫ are Cocoa commands that sendInputEvent cannot produce; they are left to the native editor.)

const wait = ms => new Promise(r => setTimeout(r, ms));

const HELPERS = `(() => {
  const V = () => window.__skripta.view;
  window.__ed = {
    sel: () => { const s = V().state.selection; return { anchor: s.anchor, head: s.head }; },
    find: (needle, off = 0) => { let r = -1; V().state.doc.descendants((n, pos) => { if (r >= 0) return false; if (n.isText) { const i = n.text.indexOf(needle); if (i >= 0) r = pos + i + off; } }); return r; },
    set: (anchor, head = anchor) => { const st = V().state; const TS = st.selection.constructor.findFrom(st.doc.resolve(0), 1, true).constructor; V().dispatch(st.tr.setSelection(TS.create(st.doc, anchor, head))); V().focus(); },
    // the caret's element as "type:text before‸text after" (plus the selection length)
    around: () => { const s = V().state.selection; const $h = s.$head; if ($h.depth < 1) return '@' + s.head; const t = $h.parent.textContent; const o = s.head - $h.start();
      return $h.parent.type.name + ':' + t.slice(0, o) + '‸' + t.slice(o) + (s.anchor !== s.head ? ' [sel ' + (s.anchor - s.head) + ']' : ''); },
    blocks: (from, n) => { const out = []; V().state.doc.forEach(x => out.push(x.type.name + ':' + x.textContent)); return out.slice(from, from + n); },
    index: (pos) => V().state.doc.resolve(pos).index(0),
    attrsAt: (pos) => V().state.doc.resolve(pos).parent.attrs,
    // the DOM selection as document positions (one selection: it must be the editor's)
    dom: () => { const s = getSelection(); if (!s.rangeCount) return null; return { anchor: V().posAtDOM(s.anchorNode, s.anchorOffset), head: V().posAtDOM(s.focusNode, s.focusOffset) }; },
    paste: (text, html) => { const dt = new DataTransfer(); if (html) dt.setData('text/html', html); dt.setData('text/plain', text || ''); const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); V().dom.dispatchEvent(ev); return ev.defaultPrevented; },
    dualCues: () => { const out = []; V().state.doc.forEach((n, off) => { if (n.type.name === 'character' && n.attrs.dual) out.push(off + 1); }); return out; },
    columns: () => ({ left: [...document.querySelectorAll('#sheet .dual-l')].map(e => e.textContent), right: [...document.querySelectorAll('#sheet .dual-r')].map(e => e.textContent) }),
    point: (pos) => { const v = V(); const d = v.domAtPos(pos); (d.node.nodeType === 1 ? d.node : d.node.parentElement).scrollIntoView({ block: 'center' }); const c = v.coordsAtPos(pos); return { x: Math.round(c.left + 1), y: Math.round((c.top + c.bottom) / 2) }; },
  };
  return true;
})()`;

async function editingChecks({ wc, js, fence, platform = process.platform }) {
  const failures = [];
  const notes = {};
  const check = (name, ok, detail) => { notes[name] = ok ? 'ok' : 'FAIL'; if (!ok) failures.push(name + ': ' + JSON.stringify(detail)); };
  const ed = expr => js(`window.__ed.${expr}`);
  const mod = platform === 'darwin' ? 'meta' : 'control';
  const settle = () => wait(150); // ProseMirror reads native caret moves on selectionchange
  const key = async (keyCode, modifiers = []) => {
    wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
    if (keyCode === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
    else if (keyCode.length === 1 && !modifiers.includes('meta') && !modifiers.includes('control')) wc.sendInputEvent({ type: 'char', keyCode, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    await fence(wc, keyCode);
    await settle();
  };
  const typeKeys = async (s) => { for (const ch of s) await key(ch, /[A-Z]/.test(ch) ? ['shift'] : []); };
  const undo = () => key('Z', [mod]);
  const at = async (needle, off = 0, len = 0) => { const p = await ed(`find(${JSON.stringify(needle)}, ${off})`); if (p < 0) throw new Error('not in the script: ' + needle); await ed(`set(${p}, ${p + len})`); await settle(); return p; };
  const around = () => ed('around()');

  await js(HELPERS);
  const original = await js('window.__skripta.serialize().fountain');
  await js('window.__skripta.view.focus(); true');

  // 1. Word, line and Emacs deletion next to a hidden scene summary never joins into it
  const sceneOne = ['scene:EXT. BAŠČARŠIJA - NOĆ', 'synopsis:Amra trči za zadnjim tramvajem kroz snijeg i ostaje bez njega.'];
  const back = platform === 'darwin' ? [['Backspace', ['alt']], ['Backspace', ['meta']], ['Backspace', ['shift']], ['H', ['control']]] : [['Backspace', ['control']], ['Backspace', ['shift']]];
  for (const [k, m] of back) {
    await at('Snijeg pada', 0);
    await key(k, m);
    const b = await ed('blocks(1, 3)');
    check(`${m.join('+')}+${k} at the start of the element after a summary does not join it into the hidden summary`, b[0] === sceneOne[0] && b[1] === sceneOne[1] && b[2].startsWith('action:Snijeg pada'), b);
    if (b[2] && !b[2].startsWith('action:Snijeg pada')) await undo();
  }
  const fwd = platform === 'darwin' ? [['Delete', ['alt']], ['Delete', ['meta']], ['D', ['control']], ['D', ['alt']]] : [['Delete', ['control']]];
  for (const [k, m] of fwd) {
    await at('EXT. BAŠČARŠIJA - NOĆ', 21);
    await key(k, m);
    const b = await ed('blocks(1, 2)');
    check(`${m.join('+')}+${k} at the end of a heading does not pull its hidden summary into it`, b[0] === sceneOne[0] && b[1] === sceneOne[1], b);
    if (b[0] !== sceneOne[0]) await undo();
  }
  if (platform === 'darwin') {
    await at('Sebilju', 0);
    await key('Backspace', ['alt']);
    check('⌥⌫ elsewhere still deletes the word before the caret', (await around()).includes('spavaju ‸Sebilju'), await around());
    await undo();
  }

  // 2. typing over a selection in a scene heading / character cue (upper-case elements)
  await at('KAFANA', 0, 6);
  await typeKeys('bar');
  check('typing over a selected word in a scene heading replaces it with all typed letters', (await around()) === 'scene:INT. BAR‸ "KOD MUJE" - NOĆ', await around());
  await undo(); await undo(); await undo();
  check('… and undo brings the word back', (await around()).startsWith('scene:INT. KAFANA'), await around());
  const cue = await ed("find('Zatvaramo')") - 6;
  await ed(`set(${cue}, ${cue + 4})`); await settle();
  await typeKeys('ana');
  check('typing over a selected character cue gives ANA, caret after it', (await around()) === 'character:ANA‸', await around());
  await undo(); await undo(); await undo();

  // 3. a dead-key composition (´ then e) in a scene heading gives one capital É
  const dbg = wc.debugger;
  let attached = false;
  try { dbg.attach('1.3'); attached = true; } catch (e) { check('DevTools protocol for the composition', false, e.message); }
  if (attached) {
    await at('KAFANA', 0);
    await dbg.sendCommand('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 }); await settle();
    await dbg.sendCommand('Input.imeSetComposition', { text: 'é', selectionStart: 1, selectionEnd: 1 }); await settle();
    await dbg.sendCommand('Input.insertText', { text: 'é' }); await wait(300);
    check('dead-key composition ´ e in a scene heading: one É, caret after it', (await around()) === 'scene:INT. É‸KAFANA "KOD MUJE" - NOĆ', await around());
    await undo();
    check('… and one undo removes it', (await around()).startsWith('scene:INT. ‸KAFANA'), await around());
    await at('Snijeg', 0);
    await dbg.sendCommand('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 }); await settle();
    await dbg.sendCommand('Input.insertText', { text: 'é' }); await wait(300);
    check('dead-key composition in an action: a lower-case é', (await around()).startsWith('action:é‸Snijeg'), await around());
    await undo();
    try { dbg.detach(); } catch (e) { /* ignore */ }
  }

  // 4. changing the element (⌘3 / ⌘1) keeps the caret and the selection where they were
  await at('Golubovi', 3);
  await key('3', [mod]);
  check('⌘3 in the middle of an action: character, caret still after "GOL"', (await around()).startsWith('character:SNIJEG PADA NA PRAZNE ULICE. GOL‸UBOVI'), await around());
  await undo();
  await at('Golubovi', 0, 8);
  await key('1', [mod]);
  const s4 = await ed('sel()');
  check('⌘1 with a selection: scene heading, the same word still selected (also on the page)', (await around()).startsWith('scene:') && s4.head - s4.anchor === 8 && JSON.stringify(await ed('dom()')) === JSON.stringify(s4), { around: await around(), s4 });
  await undo();

  // 5. paste into a scene heading is upper case like typing (the PDF and the file use the stored text)
  await at('KAFANA', 0);
  await ed("paste('mala ')"); await settle();
  check('pasting lower-case text into a scene heading stores it in capitals, caret after it', (await around()) === 'scene:INT. MALA ‸KAFANA "KOD MUJE" - NOĆ', await around());
  await undo();
  check('… and one undo removes the paste', (await around()).startsWith('scene:INT. ‸KAFANA'), await around());
  await at('Zatvaramo', 0);
  await ed("paste('jedan red ')"); await settle();
  check('pasting into dialogue keeps the case, caret after it', (await around()) === 'dialogue:jedan red ‸Zatvaramo, sestro.', await around());
  await undo();

  // 6. Enter in a heading with a locked scene number (7A): the number stays on one heading
  const p7 = await at('LATINSKA', 0);
  await key('Enter');
  const after7 = { first: await ed(`attrsAt(${p7 - 1})`), second: await ed(`attrsAt(${(await ed('sel()')).head})`) };
  check('Enter in the middle of heading 7A: the number stays with the first half only', after7.first.sceneNumber === '7A' && after7.second.sceneNumber === null, after7);
  await undo();
  await at('EXT. LATINSKA', 0);
  await key('Enter');
  const head7 = (await ed('sel()')).head;
  const two = { empty: await ed(`attrsAt(${head7 - 2})`), heading: await ed(`attrsAt(${head7})`) };
  check('Enter at the start of heading 7A: the new empty heading above has no number', two.empty.sceneNumber === null && two.heading.sceneNumber === '7A', two);
  await undo();

  // 7. several elements pasted at the very start of an element keep their own types; the element keeps its own
  const startPaste = async (text, label, expect, caretExpect) => {
    await at('Amra ulazi, otresa', 0);
    await ed(`paste(${JSON.stringify(text)})`); await settle();
    const p = await ed("find('ulazi, otresa')");
    const i = await ed(`index(${p})`);
    const got = { blocks: await ed(`blocks(${i - expect.length + 1}, ${expect.length})`), caret: await around() };
    check(label, JSON.stringify(got.blocks) === JSON.stringify(expect) && got.caret === caretExpect, got);
    await undo();
    check(label + ': one undo removes the paste', (await around()).startsWith('action:‸Amra ulazi, otresa') && (await ed(`blocks(${i - expect.length + 1}, 1)`))[0] !== expect[0], await ed(`blocks(${i - expect.length}, 2)`));
  };
  const amra = 'Amra ulazi, otresa snijeg s ramena.';
  await startPaste('int. kuća - dan\n\nANA\nZdravo.\n', 'pasted elements ending with a line break at the start of an action go in before it, types kept',
    ['scene:INT. KUĆA - DAN', 'character:ANA', 'dialogue:Zdravo.', 'action:' + amra], 'action:‸' + amra);
  await startPaste('int. kuća - dan\n\nAna gleda.', 'pasted elements ending in an action line at the start of an action: the last line joins it',
    ['scene:INT. KUĆA - DAN', 'action:Ana gleda.' + amra], 'action:Ana gleda.‸' + amra);
  await startPaste('int. kuća - dan\n\nANA\nZdravo.', 'pasted elements ending in dialogue at the start of an action: the dialogue stays its own element',
    ['scene:INT. KUĆA - DAN', 'character:ANA', 'dialogue:Zdravo.', 'action:' + amra], 'dialogue:Zdravo.‸');
  await at('Amra ulazi, otresa', 0);
  await ed("paste('kratko ')"); await settle();
  check('one line pasted at the start of an element still joins it', (await around()) === 'action:kratko ‸' + amra, await around());
  await undo();
  await at(amra, amra.length);
  await ed(`paste(${JSON.stringify('Tiho.\n\nANA\nZdravo.\n')})`); await settle();
  const endIdx = await ed(`index(${await ed("find('ulazi, otresa')")})`);
  const endBlocks = await ed(`blocks(${endIdx}, 4)`);
  check('pasted elements at the end of an element: the last keeps its type, no empty element left behind', JSON.stringify(endBlocks.slice(0, 3)) === JSON.stringify(['action:' + amra + 'Tiho.', 'character:ANA', 'dialogue:Zdravo.']) && endBlocks[3] !== 'action:' && endBlocks[3] !== 'dialogue:', endBlocks);
  await undo();

  // 8. Enter inside a dual-dialogue cue: the dual flag stays on the cue that keeps the dialogue (right column)
  const cols0 = await ed('columns()');
  const [dual1] = await ed('dualCues()');
  await ed(`set(${dual1 + 2})`); await settle();
  await key('Enter');
  await js('window.__skripta.repaginate()'); await wait(400);
  const dualAfter = { cues: await ed('dualCues()'), here: await around(), cols: await ed('columns()') };
  check('Enter in the middle of a dual cue: the second half (with the dialogue) keeps the flag, the first does not; the columns follow', dualAfter.here === 'character:‸NO' && dualAfter.cues.length === 2 && dualAfter.cues[0] === dual1 + 4 && dualAfter.cols.right[0] === 'NO' && dualAfter.cols.left[0] === 'DI' && dualAfter.cols.left.length === cols0.left.length - 1, dualAfter);
  await undo();
  await js('window.__skripta.repaginate()'); await wait(400);
  const cols1 = await ed('columns()');
  check('… undo restores the dual pair and its columns', JSON.stringify(cols1) === JSON.stringify(cols0) && (await ed('dualCues()'))[0] === dual1, { cols0, cols1 });
  await ed(`set(${dual1})`); await settle();
  await key('Enter');
  const atStart = { cues: await ed('dualCues()'), here: await around() };
  check('Enter at the start of a dual cue: the new empty cue above is plain, the cue keeps the flag', atStart.here === 'character:‸DINO' && atStart.cues.length === 2 && atStart.cues[0] === dual1 + 2, atStart);
  await undo();

  // baseline (native editing, unchanged): graphemes, one selection after a triple click, Enter/Tab flow
  await at('Golubovi', 0);
  for (const ch of '👍🏽🇧🇦') wc.sendInputEvent({ type: 'char', keyCode: ch });
  await fence(wc); await settle();
  await key('Backspace');
  check('Backspace removes a flag whole', (await around()).includes('👍🏽‸Golubovi'), await around());
  await key('Backspace');
  check('Backspace removes an emoji with skin tone whole', (await around()).includes('ulice. ‸Golubovi'), await around());
  const pt = await ed(`point(${await ed("find('Golubovi', 3)")})`);
  await wait(200);
  for (let i = 1; i <= 3; i++) { wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: i }); wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: i }); }
  await fence(wc); await settle();
  const tri = { pm: await ed('sel()'), dom: await ed('dom()'), around: await around() };
  check('triple click selects the element\'s text, the page shows that one selection', Math.abs(tri.pm.head - tri.pm.anchor) === 111 && JSON.stringify(tri.pm) === JSON.stringify(tri.dom), tri);
  await at('Zatvaramo, sestro.', 18);
  const flowSeen = [];
  for (const [k, m] of [['Enter', []], ['Tab', []], ['Tab', []], ['Tab', []], ['Tab', ['shift']], ['Enter', []]]) { await key(k, m); flowSeen.push((await around()).split(':')[0]); }
  check('Enter / Tab / Shift+Tab flow from the end of a dialogue', flowSeen.join(',') === 'action,character,transition,scene,transition,action', flowSeen);
  for (let i = 0; i < 6; i++) await undo();

  const restored = await js('window.__skripta.serialize().fountain');
  check('every edit undone: the script is as it was', restored === original, { restored: restored.length, original: original.length });
  return { ok: failures.length === 0, failures, notes };
}

module.exports = { editingChecks };

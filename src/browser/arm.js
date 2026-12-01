// ARMED BUTTONS (eleventh review, 1 Dec 2026): a signing dialog's buttons that a click meant for something else cannot press.
// An app draws whatever it likes inside its box and decides when to ask for a signature. It can ask at the moment it expects a click: a "double-click
// here" game whose first click sends the request and whose second lands where the dialog's Sign button then appears (double-clickjacking, Paulos
// Yibelo, 2024), or a timed request while the person is clicking quickly, or typing (Enter or Space on a focused button). So a button that approves
// anything (Sign, Seal, Allow, the "don't ask again" step) is ARMED only when all of these hold:
//   - ARM_MS (600 ms) have passed since the dialog appeared: a click already on its way, or a double-click's second half, lands on a disabled button;
//   - ARM_MS have passed since the pointer last came into the dialog, or the window last regained focus or became visible: a pointer that arrives
//     with a click (or a window brought forward by the request) does not click through;
//   - the pointer has MOVED inside the dialog since it appeared, or a key other than Enter or Space was pressed in it (Tab, to reach the button
//     from the keyboard): a dialog that appears under a resting pointer is not approved by a click that does not move.
// Until then the buttons are disabled (a disabled button takes no click and no key) and say so. Cancel is never held back. No DOM here: the timing
// rule is `createArming`, tested in Node; `armButtons` ties it to a dialog.
export const ARM_MS = 600;

/** The rule. `now`: a clock (ms). Feed it what happened; `armed()` says whether the approving buttons may work, `why()` why not. */
export function createArming({ now = () => Date.now(), ms = ARM_MS } = {}) {
  let shownAt = null, settleFrom = 0, moved = false, lastPos = null;
  return {
    shown() { shownAt = now(); settleFrom = shownAt; moved = false; lastPos = null; },
    /** the pointer came into the dialog, or the window regained focus or was shown again: wait ARM_MS from here */
    arrived() { settleFrom = now(); },
    /** the pointer moved to (x, y) inside the dialog: the first position is where it was; a move away from it counts */
    pointer(x, y) { if (lastPos && (Math.abs(x - lastPos.x) + Math.abs(y - lastPos.y)) >= 2) moved = true; lastPos = { x, y }; },
    /** a key pressed inside the dialog: anything but Enter and Space (which would press a focused button) counts as deliberate */
    key(k) { if (k !== 'Enter' && k !== ' ' && k !== 'Spacebar') moved = true; },
    /** a touch or pen touched the dialog (no hover to move with): counts as having come onto it */
    touched() { moved = true; },
    armed() { return shownAt !== null && now() - Math.max(shownAt, settleFrom) >= ms && moved; },
    why() {
      if (shownAt === null) return 'not shown';
      if (now() - Math.max(shownAt, settleFrom) < ms) return 'wait';
      return moved ? null : 'move the pointer onto the dialog (or press Tab) first';
    },
  };
}

/**
 * Hold `buttons` (approving ones) of `root` (a dialog or section) disabled until the arming rule holds; call the returned `stop()` when the
 * dialog closes. `win`: the window (focus and visibility). Each button gets data-held while held, so a style can show it.
 */
export function armButtons(root, buttons, { win = globalThis.window, now = () => Date.now(), ms = ARM_MS, say = null } = {}) {
  const a = createArming({ now, ms });
  a.shown();
  const set = () => {
    const on = a.armed(), why = on ? null : a.why();
    for (const b of buttons) if (b) { b.disabled = !on; if (on) delete b.dataset.held; else b.dataset.held = why || ''; }
    if (say) say(on ? '' : why === 'wait' ? 'A moment...' : 'Move the pointer onto this dialog (or press Tab) first: a click that was meant for the app cannot approve it.');
  };
  // a touch or pen has no hover: a fresh contact inside the dialog stands for the pointer moving onto it (the delay still applies)
  const onDown = e => { if (e.pointerType && e.pointerType !== 'mouse') { a.touched(); set(); } };
  const onEnter = () => { a.arrived(); set(); };
  const onMove = e => { a.pointer(e.clientX, e.clientY); set(); };
  const onKey = e => { a.key(e.key); set(); };
  const onFocus = () => { a.arrived(); set(); };
  const onVis = () => { if (!win.document || win.document.visibilityState === 'visible') { a.arrived(); set(); } };
  root.addEventListener('pointerenter', onEnter); root.addEventListener('pointermove', onMove); root.addEventListener('keydown', onKey, true); root.addEventListener('pointerdown', onDown, true);
  if (win) { win.addEventListener('focus', onFocus); if (win.document) win.document.addEventListener('visibilitychange', onVis); }
  set();
  const timer = setInterval(set, 100);
  return {
    arming: a,
    stop() {
      clearInterval(timer);
      root.removeEventListener('pointerenter', onEnter); root.removeEventListener('pointermove', onMove); root.removeEventListener('keydown', onKey, true); root.removeEventListener('pointerdown', onDown, true);
      if (win) { win.removeEventListener('focus', onFocus); if (win.document) win.document.removeEventListener('visibilitychange', onVis); }
    },
  };
}

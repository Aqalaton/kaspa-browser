// NOT IN ANOTHER PAGE'S FRAME (twentieth review, 1 Dec 2026). A page that frames this one can lay its own picture over the wallet's buttons
// (clickjacking: the signing buttons are held until the pointer has moved onto them, arm.js, but a picture can lead the pointer there). The usual
// defence is a response header (Content-Security-Policy frame-ancestors, or X-Frame-Options), and this page cannot send one: its policy is a meta
// tag (index.html), which may not carry frame-ancestors, and neither GitHub Pages nor an Arweave gateway lets a page set its response headers. So
// the page checks for itself, before anything else runs: in any frame (window.top is not this window) it shows only a link that opens it directly,
// in a tab of its own, and builds no wallet, no bar and no app. The signer window does the same (signer/main.js). A page that frames it with the
// sandbox attribute and no scripts gets a page whose script never runs: no wallet there either.

/** Is `win` inside another page's frame? (true also when the check itself throws: refusing is the safe answer) */
export function framed(win) {
  try { return win.top !== win.self; } catch { return true; }
}

/**
 * In a frame, replaces the page with a link that opens it directly (a new tab, no opener) and returns true; otherwise does nothing and returns
 * false. Built with DOM calls only (no markup string), so it needs no Trusted Types policy.
 */
export function refuseFramed(win, doc) {
  if (!framed(win)) return false;
  const p = doc.createElement('p');
  p.textContent = 'The Kaspa Browser does not run inside another page: a page around it could lay its own picture over the buttons that sign. ';
  const a = doc.createElement('a');
  a.textContent = 'Open this page directly';
  a.href = String(win.location && win.location.href || '');
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  p.append(a);
  doc.body.replaceChildren(p);
  return true;
}

// NOT OPENED BY ANOTHER PAGE (twenty-third review, 1 Dec 2026). A page that opens this one with window.open() keeps a handle to its window for as
// long as both live, and may set that window's location at any moment: the person opens the genuine page, checks its address, logs in, and later
// the opener sends the same window to a lookalike that asks for the recovery phrase "again". Once the window has navigated, nothing of this page
// is left in it to warn, and a page cannot take the handle back: setting window.opener = null here only hides the opener from this page, the
// opener's handle keeps working. So the defence is at load: in a window something opened (window.opener is not null), the page nulls the opener,
// builds no wallet, no login and no app, and says to open it directly, from an address typed or bookmarked. Links in other sites do not do this:
// a link with target="_blank" opens without an opener in every current engine (rel="noopener" is implied), and so does the link this refusal
// shows. The signer window (signer/main.js) is opened by this page on purpose and must keep its opener (it answers only that window, at an
// origin on its list), so this guard is the browser page's (loader.js), never the signer's.

/** Was `win` opened by another page (window.opener set)? (true also when the check itself throws: refusing is the safe answer) */
export function opened(win) {
  try { return win.opener !== null && win.opener !== undefined; } catch { return true; }
}

/**
 * In a window another page opened, nulls the opener, replaces the page with the warning and a link that opens it again with no opener (a new
 * tab, noopener), and returns true; otherwise does nothing and returns false. DOM calls only, as refuseFramed.
 */
export function refuseOpened(win, doc) {
  if (!opened(win)) return false;
  try { win.opener = null; } catch { /* a getter-only opener: the refusal below is the defence anyway */ }
  const p = doc.createElement('p');
  p.textContent = 'This window was opened by another page, which can send it to a lookalike page at any moment, for example after you log in, so the Kaspa Browser does not run here. Open this page directly, from a link you typed or bookmarked. Never type your recovery phrase into a window another page opened. ';
  const a = doc.createElement('a');
  a.textContent = 'Open it in a new tab, away from the page that opened this one';
  a.href = String(win.location && win.location.href || '');
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  p.append(a);
  doc.body.replaceChildren(p);
  return true;
}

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
  p.textContent = 'The Kasweave Browser does not run inside another page: a page around it could lay its own picture over the buttons that sign. ';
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
// is left in it to warn, and a page cannot be sure of taking the handle back: setting window.opener = null here takes the opener's right to
// navigate this window away in Chromium and WebKit, but not in Firefox (tools/opener-probe.mjs). So the defence is at load: in a window something opened (window.opener is not null), the page nulls the opener,
// builds no wallet, no login and no app, and says to open it directly, from an address typed or bookmarked. Links in other sites do not do this:
// a link with target="_blank" opens without an opener in every current engine (rel="noopener" is implied), and so does the link this refusal
// shows. The signer window (signer/main.js) is opened by this page on purpose and must keep its opener (it answers only that window, at an
// origin on its list), so this guard is the browser page's (loader.js), never the signer's.
// WHAT IT DOES NOT STOP (twenty-fifth review, 1 Dec 2026; tools/opener-probe.mjs, in Chromium, WebKit and Firefox 161). The check is made once,
// at load, on window.opener, which the opener can cut itself: w = window.open('about:blank'); w.opener = null; w.location = <this page>.
// Chromium and WebKit then also refuse the opener's later navigation of that window (nulling the opener takes the right away there, which also
// makes the nulling above a defence of its own), but Firefox lets it through, so there the page runs and is sent to a lookalike later. And in
// every engine a page that first opens a popup and then sends its OWN tab here keeps a handle the other way round: the popup's `opener` is this
// tab, which has no opener, and the popup can send it anywhere at any time. Nothing this page can read tells these windows from a typed address
// (document.referrer can be removed with a referrer policy, window.name and history length are the opener's to set), so no check is added. The
// fix is a Cross-Origin-Opener-Policy header, which cuts every such handle when this page loads; GitHub Pages and Arweave gateways send none,
// and a meta tag cannot carry it. The guard stops a naive window.open() only; the advice that matters is the refusal's: open the page in a fresh
// tab, from an address typed or bookmarked, and never type a recovery phrase into a window another page could have opened.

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
  p.textContent = 'This window was opened by another page, which can send it to a lookalike page at any moment, for example after you log in, so the Kasweave Browser does not run here. Open this page directly, from a link you typed or bookmarked. Never type your recovery phrase into a window another page opened. ';
  const a = doc.createElement('a');
  a.textContent = 'Open it in a new tab, away from the page that opened this one';
  a.href = String(win.location && win.location.href || '');
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  p.append(a);
  doc.body.replaceChildren(p);
  return true;
}

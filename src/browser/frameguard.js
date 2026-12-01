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

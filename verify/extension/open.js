// A page load of a guarded place, in a tab the extension is not checking yet, lands here (background.js: a session redirect rule). This asks the
// extension to attach to the tab; it then loads the address again, checked. A page of another address cannot send this message (only this page,
// by its own URL, is listened to), and the address is checked to be a guarded one.
const url = location.hash.slice(1);
document.getElementById('url').textContent = url;
chrome.runtime.sendMessage({ type: 'open', url }).then(r => {
  if (!r || !r.ok) { document.getElementById('msg').textContent = 'Not opened: ' + ((r && r.problem) || 'no answer from the extension'); document.getElementById('msg').className = 'bad'; }
});

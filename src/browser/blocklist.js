// The browser's default blocklist (public/blocklist.json; README.md "Content policy"). Nothing on Kaspa or Arweave can be deleted, so moderation
// happens at the view: what this browser will open and show. A blocked NAME is not opened; code with a blocked HASH is not run, whichever name
// or address it comes under; the orders of a blocked SENDER are hidden from apps (they stay on the chain, unshown). The list is public and every
// entry carries its reason and date, so anybody can see what is hidden and why. Anybody may run their own copy of the browser with another list.
//
// { version: 1, updated, names: [{ name, reason, added }], hashes: [{ sha256, reason, added }], senders: [{ address, reason, added }] }

/** Read a blocklist; throws on anything malformed (the browser then opens nothing: it fails closed). */
export function parseBlocklist(j) {
  if (!j || j.version !== 1) throw new Error('the blocklist has no version 1');
  const list = (k, key, ok) => {
    const a = j[k] === undefined ? [] : j[k];
    if (!Array.isArray(a)) throw new Error('blocklist ' + k + ' is not a list');
    const m = new Map();
    for (const e of a) {
      if (!e || typeof e[key] !== 'string' || !ok(e[key])) throw new Error('blocklist ' + k + ': a bad entry');
      m.set(e[key].toLowerCase(), { reason: String(e.reason || 'no reason given'), added: String(e.added || '') });
    }
    return m;
  };
  return {
    names: list('names', 'name', s => /^[a-z0-9][a-z0-9-]{0,31}(\.k)?$/i.test(s)),   // "canvas" (.kaspa) or "canvas.k" (dotK): blocked separately
    hashes: list('hashes', 'sha256', s => /^[0-9a-f]{64}$/i.test(s)),
    senders: list('senders', 'address', s => /^kaspa(test)?:[a-z0-9]{40,90}$/i.test(s)),
    updated: String(j.updated || ''),
  };
}

/** The entry that blocks this name / code hash / sender, or null. */
export const nameBlock = (bl, name) => (bl && bl.names.get(String(name).toLowerCase())) || null;
export const hashBlock = (bl, sha256) => (bl && bl.hashes.get(String(sha256).toLowerCase())) || null;
export const senderBlock = (bl, address) => (bl && bl.senders.get(String(address).toLowerCase())) || null;

/** An app's events with blocked senders' orders left out: what the app is shown. */
export const visibleEvents = (bl, ev) => (bl && bl.senders.size ? ev.filter(e => !bl.senders.has(String(e.a).toLowerCase())) : ev);

/** Where to report an app: a new issue on the browser's repository, filled in with what is being reported (nothing about the reporter). */
export const REPORT_REPO = 'https://github.com/Aqalaton/kaspa-browser';
export function reportUrl({ name = '', sha256 = '', arweave = '' } = {}) {
  const shown = /\.k$/.test(name) ? name : name + '.kaspa';          // a dotK name keeps its own ending
  const body = 'App: ' + (name ? shown : '(none)') + '\nCode SHA-256: ' + (sha256 || '-') + '\nArweave item: ' + (arweave || '-') +
    '\n\nWhat is wrong (where in the app, which sender address if you know it):\n\n' +
    '(Do NOT post illegal material or links to it here. For child sexual abuse material, report it to the authorities, in the US to NCMEC: report.cybertip.org, and use this repository\'s private "Report a vulnerability" form instead of a public issue.)\n';
  return REPORT_REPO + '/issues/new?labels=report&title=' + encodeURIComponent('Report: ' + (name ? shown : 'content')) + '&body=' + encodeURIComponent(body);
}

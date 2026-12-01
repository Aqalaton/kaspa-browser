// The SITE of a host: its registrable domain ("eTLD+1": one label more than its public suffix, by the Public Suffix List). Browsers isolate pages by
// site, not by origin, so the signer window must be on another site than the browser's page (docs/signer.md "Where the signer window can be hosted").
//
// A small bundled list, not the whole PSL. Every entry below IS on the PSL (checked 1 Dec 2026); a host that matches none falls back to the PSL's
// default rule ("*": its last label is the suffix). That errs one way only: a missing entry makes a computed site SHORTER than the true one, never
// longer, so two hosts of one true site always get the same computed site, and two hosts may be called the same site when they are not (a.co.uk
// and b.co.uk: refused, though the PSL would allow them). If unsure: the same site.
// NOT public suffixes (so on purpose not here): ar.io, arweave.net, turbo-gateway.com. Every <name>.ar.io is ONE site, and so is every subdomain
// of a gateway.
export const PUBLIC_SUFFIXES = ['github.io', 'gitlab.io', 'pages.dev', 'netlify.app', 'vercel.app', 'codeberg.page'];

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The site of `host` (a URL's hostname): an IP address is its own site; else its public suffix (bundled list, else its last label) plus one label. */
export function siteOf(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h) return null;
  if (h.startsWith('[') || IPV4.test(h)) return h;
  const labels = h.split('.');
  let n = 1;                                                           // labels in the public suffix: the default rule's one
  for (const s of PUBLIC_SUFFIXES) { const m = s.split('.').length; if (m > n && (h === s || h.endsWith('.' + s))) n = m; }
  return labels.slice(-(n + 1)).join('.');
}

/** Are hosts `a` and `b` the same site? True when either is unreadable (if unsure, the same site). Schemes and ports are not looked at. */
export function sameSite(a, b) {
  const x = siteOf(a), y = siteOf(b);
  return x === null || y === null || x === y;
}

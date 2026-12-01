// Wallet extensions as outside wallets (outside.js; docs/signer.md "Wallet extensions"). The key stays in the extension; this page builds the order's
// transaction and asks the extension to sign it, and the extension shows its own approval. Read from each extension's source on 30 Nov 2026:
//   - Kastle (forbole/kastle 556f094, 2.63.2): window.kastle.connect(), getAccount() -> { address }, getNetwork(), switchNetwork('testnet-10'),
//     signTx(networkId, safeJson) -> signed safe JSON, without broadcasting. Its popup signs a version-1 transaction whose inputs are all the
//     wallet's own plain coins (its covenant check); a Ledger account refuses anything outside the native subnetwork.
//   - KasWare (kasware-wallet/extension 14fc4e66, 0.8.50.3): window.kasware.requestAccounts() -> [address], getNetwork(), switchNetwork(
//     'kaspa_testnet_10'), signPskt({ txJsonString }) -> signed safe JSON, without broadcasting. Its bundled Kaspa SDK is not in its public source,
//     so whether it keeps a version-1 lane transaction intact is unverified; this page checks what comes back either way.
//   - Kaspire (0.5.34) refuses any transaction outside the native subnetwork: not offered.
// The extension's object is used only here, in this page: it is never handed to an app, and an app's frame (a sandboxed srcdoc) does not get one of
// its own (KasWare's content script runs in all frames but without match_about_blank, Kastle's in the top frame only: tools/ext-frames.mjs).
// What this page cannot stop (docs/signer.md): Kastle's content script relays every wallet-shaped message posted to this window to the wallet as this
// page's request, without asking which window posted it, so an app's frame can post one too; Kastle then shows its own approval for it. A listener
// here cannot stop that: an extension's content script, in its own world, gets the message whatever this page's listeners do (measured, Edge 134).
// KasWare's page script talks to its content script over a BroadcastChannel with a random name, which an app's opaque-origin frame cannot join.
const NETS = { kastle: { 'testnet-10': 'testnet-10', mainnet: 'mainnet' }, kasware: { 'testnet-10': 'kaspa_testnet_10', mainnet: 'kaspa_mainnet' } };
export const EXTENSIONS = [
  { kind: 'kastle', label: 'Kastle', global: 'kastle', has: p => typeof p.signTx === 'function' && typeof p.getAccount === 'function' },
  { kind: 'kasware', label: 'KasWare', global: 'kasware', has: p => typeof p.signPskt === 'function' && typeof p.requestAccounts === 'function' },
];

/** The wallet extensions this page can use, as found on `win` (window). */
export function findExtensions(win = globalThis) {
  const out = [];
  for (const e of EXTENSIONS) { try { const p = win[e.global]; if (p && typeof p === 'object' && e.has(p)) out.push({ kind: e.kind, label: e.label, provider: p }); } catch { /* a getter that throws: none */ } }
  return out;
}
/**
 * KASTLE IS NOT OFFERED (thirteenth review, 1 Dec 2026). Its content script passes on wallet requests that any window posts to this page, an app's
 * frame included, as this page's own (above), so an app can make Kastle ask the person to sign what it likes, past this page's checks. Until the
 * ninth review it was offered last behind a warning and a second click; a reviewer judged that it should not be offered at all. The login now lists
 * only the extensions below, and Kastle only on a developer's own device that set browser storage `kb.dev.kastle` to "1" (for testing).
 */
export const KASTLE_DEV_KEY = 'kb.dev.kastle';
export function offeredExtensions(found, { dev = false } = {}) {
  return (found || []).filter(x => x && (x.kind !== 'kastle' || dev));
}
const asText = v => (typeof v === 'string' ? v : JSON.stringify(v));
const prefixOf = network => (network === 'mainnet' ? 'kaspa:' : 'kaspatest:');

/** An outside wallet (outside.js) for extension `kind` with its injected `provider`, on `network`. */
export function extensionWallet(kind, provider, network = 'testnet-10') {
  const net = NETS[kind] && NETS[kind][network];
  if (!net) throw new Error('no ' + kind + ' support for ' + network);
  let address = null;
  const onNetwork = async () => {
    let now = null; try { now = await provider.getNetwork(); } catch { /* ask to switch */ }
    if (now !== net) await provider.switchNetwork(net);
    let after = null; try { after = await provider.getNetwork(); } catch { /* checked by the address below */ }
    if (after !== null && after !== net) throw new Error('the wallet is on ' + after + ', not ' + network);
  };
  const w = {
    kind, label: kind === 'kastle' ? 'Kastle' : 'KasWare',
    get address() { return address; },
    async connect() {
      if (kind === 'kastle') {
        if (!(await provider.connect())) throw new Error('Kastle did not connect');
        await onNetwork();
        address = String((await provider.getAccount()).address);
      } else {
        const list = await provider.requestAccounts();
        await onNetwork();
        address = String((Array.isArray(list) ? list : [])[0] || (await provider.getAccounts())[0] || '');
      }
      if (!address.startsWith(prefixOf(network))) { const a = address; address = null; throw new Error('the wallet gave an address that is not on ' + network + ' (' + a.slice(0, 12) + '...)'); }
      return address;
    },
    async signTx(json) {
      if (!address) throw Object.assign(new Error('the wallet is not connected'), { code: 'closed' });
      await onNetwork();                                              // the person may have switched it since
      return asText(kind === 'kastle' ? await provider.signTx(network, json) : await provider.signPskt({ txJsonString: json }));
    },
    isOpen: () => !!address,
    close() { address = null; },
  };
  return w;
}

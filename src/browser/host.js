// The Kaspa browser's runtime, loader side (README.md): for one app, read its lane (a lane feed checked by lane proofs, or the node),
// replay it with src/lane/replay.js (every order of the lane, with the tick it landed on), and stream those verified orders to the app's sandbox.
import { createLaneSource, createLaneCheck, laneKeyOf } from '../chain/lanefeed.js';
import { createLaneReplay } from '../lane/replay.js';
import { diffEvents, KB } from './protocol.js';

/** A synced testnet node through Kaspa's public resolver (a few tries). */
export async function connectNode(kaspa, networkId) {
  const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);
  for (let i = 0; i < 6; i++) {
    const r = new kaspa.RpcClient({ resolver: new kaspa.Resolver(), encoding: kaspa.Encoding.Borsh, networkId });
    try {
      await within(r.connect(), 30000);
      const info = await within(r.getServerInfo(), 6000);
      if (!info.isSynced) throw new Error('not synced');
      return r;
    } catch { try { r.disconnect().catch(() => {}); } catch { /* gone */ } }
  }
  throw new Error('no ' + networkId + ' node answered');
}

/** A second synced node, not at `avoidUrl` (the resolver picks at random): the lane check's witness (src/chain/lanefeed.js). Null if none is found. */
export async function connectWitness(kaspa, networkId, avoidUrl) {
  for (let i = 0; i < 4; i++) {
    let r = null;
    try { r = await connectNode(kaspa, networkId); } catch { return null; }
    if (r.url && r.url !== avoidUrl) return r;
    try { r.disconnect().catch(() => {}); } catch { /* gone */ }
  }
  return null;
}

/**
 * Run an app's lane for its sandbox. `rec`: the app's record from the name registry ({ network, created, startHash, startDaa, lane: { subnetworkId,
 * start, feeds } }); `post(message)`: to the app's frame; `onStatus(s)`: for the browser's bar. Resolves to { stop, stats }.
 */
export async function hostLane({ kaspa, rpc, rec, post, onStatus = () => {}, log = () => {}, show = ev => ev, witness = null }) {   // show: what the app is shown (the blocklist's view); witness: a second node, or a function giving it once found
  const sub = rec.lane.subnetworkId;
  const feeds = (rec.lane.feeds || []).filter(u => typeof u === 'string' && /^https?:\/\/\S+$/.test(u));
  const src = feeds.length ? createLaneSource({ kaspa, node: rpc, feeds, subnetworkId: sub, network: rec.network, start: { hash: rec.startHash, daa: rec.startDaa }, log }) : rpc;
  const stats = { source: src === rpc ? 'node' : 'feed', laneCheck: null, lie: null, tick: null, events: 0 };
  const idx = createLaneReplay({ rpc: src, startHash: rec.startHash, startDaa: rec.startDaa, lane: { subnetworkId: sub, start: rec.lane.start, kaspa }, log });
  const startTick = idx.world.tick;
  onStatus({ ...stats, phase: 'replaying the lane' });
  await idx.catchUp(n => onStatus({ ...stats, phase: 'replaying the lane: ' + n + ' blocks' }));
  // every 10 s the lane tip the indexer rebuilt must match a node's lane proof, checked against a header the browser verified, and the chain's tip
  // must not show lane activity the feed has not sent; and each stretch of the lane's history is proven at its last block (src/chain/lanefeed.js)
  const lc = createLaneCheck({ kaspa, rpc, laneKey: laneKeyOf(kaspa, sub), current: () => idx.laneAt(3), latest: () => idx.world.lane, witness,
    onLie: why => { stats.lie = why; onStatus({ ...stats }); }, onHistory: h => { stats.history = h; onStatus({ ...stats }); } });
  lc.start();
  let provedStretches = -1;
  const proveHistory = () => { const n = idx.stretches.length; if (n === provedStretches) return; provedStretches = n; lc.checkStretches(idx.stretches.slice()).catch(e => log('history check failed: ' + (e.message || e))); };
  proveHistory();
  let sent = [], stopped = false;
  const sendAll = () => { const ev = show(idx.world.ev); sent = ev.slice(); post({ kb: KB, type: 'reset', events: sent, startTick, tick: idx.world.tick }); };
  sendAll();
  (async () => {
    while (!stopped) {
      try { await idx.poll(); } catch (e) { log('poll failed: ' + (e.message || e)); }
      proveHistory();                                                  // a new stretch began (the lane woke after a long quiet spell)
      const ev = show(idx.world.ev), d = diffEvents(sent, ev), tick = idx.world.tick;
      if (d.kind === 'reset') { sent = d.events; post({ kb: KB, type: 'reset', events: sent, startTick, tick }); }
      else if (d.kind === 'append') { sent = sent.concat(d.events); post({ kb: KB, type: 'events', from: d.from, events: d.events, tick }); }
      else post({ kb: KB, type: 'tick', tick });
      stats.tick = tick; stats.events = sent.length; stats.hidden = idx.world.ev.length - ev.length; stats.laneCheck = lc.stats;
      onStatus({ ...stats, phase: 'live' });
      await new Promise(r => setTimeout(r, 400));
    }
  })();
  return { stats, resend: sendAll, stop() { stopped = true; lc.stop(); } };
}

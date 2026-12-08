'use strict';
// Client side: reconcile local engine with one remote peer.
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { Readable } = require('stream');
const { Engine } = require('./engine');
const auth = require('./auth');

class PeerClient {
  constructor(engine, key, url) {
    this.engine = engine;
    this.url = url.replace(/\/+$/, '');
    this.token = auth.token(key);
  }
  headers(extra = {}) {
    return Object.assign({ 'x-dc-auth': this.token, 'x-dc-id': this.engine.deviceId, 'x-dc-name': encodeURIComponent(this.engine.name) }, extra);
  }
  async req(method, p, opts = {}) {
    const res = await fetch(this.url + p, Object.assign({ method, headers: this.headers(opts.headers), signal: AbortSignal.timeout(opts.timeout || 30000) }, opts.body ? { body: opts.body, duplex: 'half' } : {}));
    return res;
  }
  async index(sinceRev) {
    const res = await this.req('GET', '/index' + (sinceRev ? '?rev=' + sinceRev : ''));
    if (res.status === 401) throw new Error('Wrong pairing key');
    if (!res.ok) throw new Error('index failed: ' + res.status);
    return res.json();
  }
  notify() { return this.req('POST', '/notify', { timeout: 3000 }).catch(() => {}); }
}

const q = s => encodeURIComponent(s);

/**
 * One sync pass with a peer. Returns {pulled, pushed, conflicts, skipped, rev info}.
 * state.lastSync[peerKey] = {local, remote} lets us skip when nothing changed on either side.
 */
async function syncWithPeer(engine, client, memo = {}) {
  await engine.scan();
  const remote = await client.index(memo.remoteRev && memo.localRev === engine.rev ? memo.remoteRev : 0);
  if (remote.unchanged) return { unchanged: true, peerId: remote.id, peerName: remote.name, rev: remote.rev };
  const peerId = remote.id;
  if (peerId === engine.deviceId) throw new Error('Connected to myself');
  const local = engine.index();
  const stats = { pulled: 0, pushed: 0, conflicts: 0, skipped: 0, peerId, peerName: remote.name, rev: remote.rev };

  const paths = new Set([...Object.keys(local), ...Object.keys(remote.files)]);
  for (const rel of paths) {
    try { Engine.normRel(rel); } catch { continue; }
    const L = local[rel], R = remote.files[rel];
    const lh = L && !L.deleted ? L.hash : null;
    const rh = R && !R.deleted ? R.hash : null;
    const B = engine.getBase(peerId, rel);
    if (lh === rh) { if (B !== lh) engine.setBase(peerId, rel, lh); continue; }
    const lChanged = lh !== B, rChanged = rh !== B;
    let action;
    if (!rChanged) action = 'push';
    else if (!lChanged) action = 'pull';
    else if (lh === null) action = 'pull';        // I deleted, they edited -> keep their edit
    else if (rh === null) action = 'push';        // they deleted, I edited -> keep my edit
    else action = 'conflict';                     // both edited

    try {
      if (action === 'conflict') {
        const copy = await engine.makeConflictCopy(rel, lh);
        if (!copy) { stats.skipped++; continue; }
        stats.conflicts++;
        action = 'pull';
        // local is now absent at rel
        await pull(engine, client, rel, R, null, peerId, stats);
        continue;
      }
      if (action === 'pull') await pull(engine, client, rel, R, lh, peerId, stats);
      else await push(engine, client, rel, L, lh, rh, peerId, stats);
    } catch (e) {
      if (e.fatal) throw e;
      stats.skipped++;
      engine.emit('log', { kind: 'error', path: rel, source: 'sync', message: String(e.message || e) });
    }
  }
  if (!stats.skipped) { memo.remoteRev = remote.rev; memo.localRev = engine.rev; } else { memo.remoteRev = 0; }
  return stats;
}

async function pull(engine, client, rel, R, expectedLocal, peerId, stats) {
  if (!R || R.deleted) {
    if (await engine.removeLocal(rel, expectedLocal, 'peer')) { engine.setBase(peerId, rel, null); stats.pulled++; } else stats.skipped++;
    return;
  }
  const res = await client.req('GET', '/file?path=' + q(rel), { timeout: 600000 });
  if (!res.ok) throw new Error('download ' + res.status);
  const tmp = engine.tmpPath();
  const h = crypto.createHash('sha256');
  const out = fs.createWriteStream(tmp);
  try {
    for await (const chunk of res.body) { h.update(chunk); if (!out.write(chunk)) await new Promise(r => out.once('drain', r)); }
    await new Promise((r, j) => out.end(e => e ? j(e) : r()));
  } catch (e) { out.destroy(); await fsp.unlink(tmp).catch(() => {}); throw e; }
  const hash = h.digest('hex');
  if (hash !== R.hash) { await fsp.unlink(tmp).catch(() => {}); throw new Error('file changed during download; will retry'); }
  const ok = await engine.installFile(rel, tmp, { hash, mtime: R.mtime }, expectedLocal, 'peer');
  if (ok) { engine.setBase(peerId, rel, hash); stats.pulled++; } else stats.skipped++;
}

async function push(engine, client, rel, L, lh, rh, peerId, stats) {
  const baseQ = '&base=' + q(rh || '');
  if (!L || L.deleted) {
    const res = await client.req('DELETE', '/file?path=' + q(rel) + baseQ);
    if (res.ok) { engine.setBase(peerId, rel, null); stats.pushed++; } else if (res.status === 409) stats.skipped++; else throw new Error('delete ' + res.status);
    return;
  }
  // verify file still matches what we indexed before sending
  if ((await engine.currentHash(rel)) !== lh) { stats.skipped++; return; }
  const body = Readable.toWeb(fs.createReadStream(engine.abs(rel)));
  const res = await client.req('PUT', '/file?path=' + q(rel) + baseQ, {
    body, timeout: 600000,
    headers: { 'x-dc-hash': lh, 'x-dc-mtime': String(L.mtime), 'content-length': String(L.size), 'content-type': 'application/octet-stream' },
  });
  if (res.ok) { engine.setBase(peerId, rel, lh); stats.pushed++; }
  else if (res.status === 409 || res.status === 400) stats.skipped++;
  else throw new Error('upload ' + res.status);
}

module.exports = { PeerClient, syncWithPeer };

'use strict';
// SyncNode: ties together engine, peer server, LAN discovery and scheduled syncing.
const os = require('os');
const { EventEmitter } = require('events');
const { Engine } = require('./engine');
const { startPeerServer } = require('./peer-server');
const { PeerClient, syncWithPeer } = require('./sync');
const auth = require('./auth');

class SyncNode extends EventEmitter {
  /** cfg: {root, stateDir, deviceId, name, key, servers:[url], lan:boolean, port} */
  constructor(cfg) {
    super();
    this.cfg = cfg;
    this.engine = new Engine({ root: cfg.root, stateDir: cfg.stateDir, deviceId: cfg.deviceId, name: cfg.name });
    this.peers = new Map(); // id|url -> {id,name,url,kind,status,lastSync,error,memo}
    this.running = false;
    this.busy = false;
    this.pending = false;
    this.logs = [];
    this.engine.on('log', e => this.log(e));
  }

  log(e) {
    const entry = Object.assign({ at: Date.now() }, e);
    this.logs.unshift(entry);
    if (this.logs.length > 200) this.logs.length = 200;
    this.emit('log', entry);
  }

  async start() {
    const { cfg, engine } = this;
    await engine.init();
    await engine.scan();
    engine.startWatching();
    const { server, port } = await startPeerServer(engine, cfg.key, cfg.port || 0);
    this.server = server; this.port = port;
    this.running = true;

    engine.on('changed', () => { this.scheduleSync(800); });
    engine.on('peer-notify', () => this.scheduleSync(200));

    for (const url of cfg.servers || []) this.addServer(url, true);
    if (cfg.lan !== false) this.startDiscovery();
    if (cfg.wan) this.enableWan();
    this.timer = setInterval(() => this.syncAll().catch(() => {}), 10000);
    this.scheduleSync(300);
    this.emitStatus();
  }

  startDiscovery() {
    try {
      const { Bonjour } = require('bonjour-service');
      this.bonjour = new Bonjour();
      const gid = auth.groupId(this.cfg.key);
      this.service = this.bonjour.publish({ name: 'tandem-' + this.cfg.deviceId, type: 'tandem', port: this.port, txt: { gid, id: this.cfg.deviceId, name: this.cfg.name } });
      this.browser = this.bonjour.find({ type: 'tandem' });
      this.browser.on('up', svc => {
        const t = svc.txt || {};
        if (t.gid !== gid || t.id === this.cfg.deviceId) return;
        const addrs = (svc.addresses || []).filter(a => /^\d+\.\d+\.\d+\.\d+$/.test(a));
        if (!addrs.length) return;
        const url = `http://${addrs[0]}:${svc.port}`;
        const existing = this.peers.get(t.id);
        this.peers.set(t.id, Object.assign(existing || { memo: {} }, { id: t.id, name: t.name, url, lanUrl: url, kind: 'lan', status: 'found', error: null }));
        this.log({ kind: 'peer', path: t.name, message: 'found on network' });
        this.emitStatus();
        this.scheduleSync(300);
      });
      this.browser.on('down', svc => {
        const t = svc.txt || {};
        const p = this.peers.get(t.id);
        if (p) { p.status = 'offline'; this.emitStatus(); }
      });
    } catch (e) { this.log({ kind: 'error', path: 'discovery', message: String(e.message) }); }
  }

  // ---- internet (serverless, via DHT hole punching) ----
  enableWan() {
    if (this.wan) return;
    const { Wan } = require('./wan');
    this.cfg.wan = true;
    this.wanState = 'starting';
    this.wan = new Wan({ key: this.cfg.key, deviceId: this.cfg.deviceId, localPort: this.port, bootstrap: this.cfg.wanBootstrap });
    this.wan.on('state', s => { this.wanState = s; this.emitStatus(); });
    this.wan.on('error', e => { this.wanError = String(e.message || e); this.emitStatus(); });
    this.wan.on('peer', async ({ pubkey, url }) => {
      try {
        const who = await (await fetch(url + '/whoami', { headers: { 'x-dc-auth': auth.token(this.cfg.key) }, signal: AbortSignal.timeout(20000) })).json();
        if (!who.id || who.id === this.cfg.deviceId) return this.wan.forget(pubkey);
        const p = this.peers.get(who.id);
        if (p) { p.wanUrl = url; p.wanKey = pubkey; }
        else this.peers.set(who.id, { id: who.id, name: who.name, url, wanUrl: url, wanKey: pubkey, kind: 'wan', status: 'found', memo: {} });
        this.log({ kind: 'peer', path: who.name, message: 'found over internet' });
        this.emitStatus(); this.scheduleSync(300);
      } catch (e) { this.wan.forget(pubkey); } // unreachable now; discovery loop will retry
    });
    this.wan.start().catch(e => { this.wanError = String(e.message || e); this.emitStatus(); });
    this.emit('config', this.cfg); this.emitStatus();
  }
  async disableWan() {
    this.cfg.wan = false;
    if (this.wan) { const w = this.wan; this.wan = null; await w.stop(); }
    for (const [id, p] of this.peers) { if (p.kind === 'wan') this.peers.delete(id); else { delete p.wanUrl; if (p.url !== p.lanUrl && p.lanUrl) p.url = p.lanUrl; } }
    this.wanState = null; this.wanError = null;
    this.emit('config', this.cfg); this.emitStatus();
  }

  addServer(url, quiet) {
    url = url.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(url)) url = 'http://' + url;
    if (!this.peers.has(url)) this.peers.set(url, { id: url, name: url, url, kind: 'server', status: 'pending', memo: {} });
    if (!quiet) { const s = new Set(this.cfg.servers || []); s.add(url); this.cfg.servers = [...s]; this.emit('config', this.cfg); this.scheduleSync(100); }
    this.emitStatus();
  }
  removeServer(url) {
    this.peers.delete(url);
    this.cfg.servers = (this.cfg.servers || []).filter(u => u !== url);
    this.emit('config', this.cfg);
    this.emitStatus();
  }

  scheduleSync(ms = 500) {
    clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => this.syncAll().catch(() => {}), ms);
  }

  async syncAll() {
    if (!this.running) return;
    if (this.busy) { this.pending = true; return; }
    this.busy = true; this.emitStatus();
    try {
      for (const peer of [...this.peers.values()]) {
        if (peer.status === 'offline' && peer.kind === 'lan' && !peer.wanUrl) continue;
        // LAN: only the lower id initiates; the other just notifies so we avoid crossed syncs.
        const iAmInitiator = peer.kind === 'server' || this.cfg.deviceId < peer.id;
        if (peer.kind === 'lan' && peer.status === 'offline' && peer.wanUrl) peer.url = peer.wanUrl;
        const client = new PeerClient(this.engine, this.cfg.key, peer.url);
        if (!iAmInitiator) { await client.notify(); peer.status = 'idle'; continue; }
        try {
          peer.status = 'syncing'; this.emitStatus();
          let st;
          try { st = await syncWithPeer(this.engine, client, peer.memo); }
          catch (err) {
            if (!peer.wanUrl || peer.wanUrl === peer.url) throw err;
            const wc = new PeerClient(this.engine, this.cfg.key, peer.wanUrl); // LAN failed -> try internet tunnel
            st = await syncWithPeer(this.engine, wc, peer.memo);
          }
          if (peer.kind === 'server' && st.peerName) peer.name = st.peerName + ' (server)';
          peer.status = 'synced'; peer.error = null; peer.lastSync = Date.now();
          if (!st.unchanged && (st.pulled || st.pushed || st.conflicts)) {
            this.log({ kind: 'sync', path: peer.name, message: `↓${st.pulled} ↑${st.pushed}` + (st.conflicts ? ` ⚠${st.conflicts} conflict(s)` : '') });
            if (st.pushed) client.notify();
          }
          if (!st.unchanged && st.skipped) this.pending = true;
        } catch (e) {
          peer.status = 'error'; peer.error = String(e.message || e);
          if (e.cause && e.cause.code) peer.error += ' (' + e.cause.code + ')';
        }
      }
    } finally {
      this.busy = false; this.emitStatus();
      if (this.pending) { this.pending = false; this.scheduleSync(1500); }
    }
  }

  status() {
    const peers = [...this.peers.values()].map(p => ({ via: p.kind === 'server' ? 'server' : (p.url === p.wanUrl ? 'internet' : 'wifi'), id: p.id, name: p.name, url: p.url, kind: p.kind, status: p.status, error: p.error, lastSync: p.lastSync }));
    const files = Object.values(this.engine.index()).filter(f => !f.deleted);
    return {
      name: this.cfg.name, deviceId: this.cfg.deviceId, root: this.cfg.root, port: this.port,
      wan: { enabled: !!this.cfg.wan, state: this.wanState, error: this.wanError }, busy: this.busy, peers, fileCount: files.length, bytes: files.reduce((a, f) => a + f.size, 0),
      lanAddresses: Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address),
    };
  }
  emitStatus() { this.emit('status', this.status()); }

  async stop() {
    this.running = false;
    clearInterval(this.timer); clearTimeout(this.syncTimer);
    if (this.wan) await this.wan.stop().catch(() => {});
    try { this.bonjour && this.bonjour.unpublishAll(() => this.bonjour.destroy()); } catch {}
    if (this.server) this.server.close();
    await this.engine.stop();
  }
}

module.exports = { SyncNode };

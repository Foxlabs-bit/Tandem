'use strict';
// Serverless internet connectivity: HyperDHT hole-punching. No server of your own is needed.
// Each device announces itself under a topic derived from the pairing key, finds the other
// device(s), and tunnels our normal HTTP sync protocol over an encrypted, hole-punched stream.
const net = require('net');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const DHT = require('hyperdht');

const h = s => crypto.createHash('sha256').update(s).digest();

class Wan extends EventEmitter {
  /** opts: {key, deviceId, localPort, bootstrap?} */
  constructor(opts) {
    super();
    Object.assign(this, opts);
    this.proxies = new Map(); // remote pubkey hex -> {port, server}
    this.topic = h('tandem-wan-topic:' + this.key);
    this.keyPair = DHT.keyPair(h('tandem-wan-seed:' + this.key + ':' + this.deviceId));
    this.me = this.keyPair.publicKey.toString('hex');
    this.state = 'starting';
  }

  async start() {
    this.dht = new DHT(this.bootstrap ? { bootstrap: this.bootstrap } : {});
    // incoming: pipe each tunnelled connection to our local peer HTTP server
    this.server = this.dht.createServer(sock => {
      const t = net.connect(this.localPort, '127.0.0.1');
      sock.on('error', () => t.destroy()); t.on('error', () => sock.destroy());
      sock.pipe(t).pipe(sock);
    });
    await this.server.listen(this.keyPair);
    this.stopped = false;
    this.loop();
  }

  async loop() {
    while (!this.stopped) {
      try {
        this.state = this.proxies.size ? 'connected' : 'searching';
        this.emit('state', this.state);
        await this.dht.announce(this.topic, this.keyPair).finished();
        for await (const res of this.dht.lookup(this.topic)) {
          for (const p of res.peers) {
            const pk = p.publicKey.toString('hex');
            if (pk !== this.me && !this.proxies.has(pk)) await this.addPeer(p.publicKey);
          }
        }
      } catch (e) { this.emit('error', e); }
      // re-announce periodically; faster while we have nobody
      await new Promise(r => { this.wait = setTimeout(r, this.proxies.size ? 60000 : 8000); });
    }
  }

  /** Loopback TCP port that tunnels to the remote device. */
  addPeer(pubkey) {
    const hex = pubkey.toString('hex');
    return new Promise(resolve => {
      const server = net.createServer(local => {
        const remote = this.dht.connect(pubkey);
        local.on('error', () => remote.destroy()); remote.on('error', () => local.destroy());
        local.on('close', () => remote.destroy()); remote.on('close', () => local.destroy());
        local.pipe(remote).pipe(local);
      });
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        this.proxies.set(hex, { port, server });
        this.emit('peer', { pubkey: hex, url: 'http://127.0.0.1:' + port });
        resolve();
      });
    });
  }

  forget(hex) { const p = this.proxies.get(hex); if (p) { p.server.close(); this.proxies.delete(hex); } }

  async stop() {
    this.stopped = true; clearTimeout(this.wait);
    for (const hex of [...this.proxies.keys()]) this.forget(hex);
    try { await this.server.close(); } catch {}
    try { await this.dht.destroy(); } catch {}
  }
}
module.exports = { Wan };

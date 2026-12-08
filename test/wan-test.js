'use strict';
// Two nodes with LAN discovery off, syncing only through the DHT tunnel (local testnet).
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const createTestnet = require('hyperdht/testnet');
const { SyncNode } = require('../core/node');
(async () => {
  const net = await createTestnet(5);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcw-'));
  const mk = (n, id) => new SyncNode({ root: path.join(tmp, n), stateDir: path.join(tmp, n + '-s'), deviceId: id, name: n, key: 'wankey', lan: false, wan: true, wanBootstrap: net.bootstrap });
  const A = mk('A', 'aaaa1111'), B = mk('B', 'bbbb2222');
  fs.mkdirSync(A.cfg.root, { recursive: true }); fs.mkdirSync(B.cfg.root, { recursive: true });
  fs.writeFileSync(path.join(A.cfg.root, 'fromA.txt'), 'A says hi'); fs.writeFileSync(path.join(B.cfg.root, 'fromB.txt'), 'B says hi');
  await A.start(); await B.start();
  const until = async (f, ms = 40000) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return; await new Promise(r => setTimeout(r, 300)); } throw new Error('timeout'); };
  await until(() => fs.existsSync(path.join(B.cfg.root, 'fromA.txt')) && fs.existsSync(path.join(A.cfg.root, 'fromB.txt')));
  assert.equal(fs.readFileSync(path.join(B.cfg.root, 'fromA.txt'), 'utf8'), 'A says hi');
  console.log('ok sync over DHT tunnel', A.status().peers.map(p => p.via + ':' + p.status));
  // live change propagates
  fs.writeFileSync(path.join(A.cfg.root, 'later.txt'), 'later');
  await until(() => fs.existsSync(path.join(B.cfg.root, 'later.txt')));
  console.log('ok live change');
  await A.stop(); await B.stop(); await net.destroy(); console.log('WAN PASSED'); process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });

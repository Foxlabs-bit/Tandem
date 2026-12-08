#!/usr/bin/env node
'use strict';
// Headless always-on relay: node server.js --dir ./data --key <pairing key> [--port 8384] [--state ./server-state]
const path = require('path');
const fs = require('fs');
const { Engine } = require('./core/engine');
const { startPeerServer } = require('./core/peer-server');
const auth = require('./core/auth');

const a = process.argv.slice(2);
const opt = (n, d) => { const i = a.indexOf('--' + n); return i >= 0 ? a[i + 1] : (process.env['DC_' + n.toUpperCase()] || d); };
const key = opt('key');
if (!key) { console.error('Usage: node server.js --key <pairing key> [--dir ./data] [--port 8384] [--state ./server-state]'); process.exit(1); }
const dir = path.resolve(opt('dir', './data'));
const stateDir = path.resolve(opt('state', './server-state'));
const port = Number(opt('port', 8384));

(async () => {
  fs.mkdirSync(stateDir, { recursive: true });
  const idFile = path.join(stateDir, 'device-id');
  const id = fs.existsSync(idFile) ? fs.readFileSync(idFile, 'utf8').trim() : (fs.writeFileSync(idFile, auth.newId()), fs.readFileSync(idFile, 'utf8'));
  const engine = new Engine({ root: dir, stateDir, deviceId: id, name: 'server' });
  engine.on('log', e => console.log(new Date().toISOString(), e.kind, e.path, e.source || ''));
  await engine.init();
  await engine.scan();
  engine.startWatching();
  await startPeerServer(engine, key, port);
  console.log(`Tandem server on :${port}, folder ${dir}`);
  process.on('SIGINT', async () => { await engine.stop(); process.exit(0); });
})();

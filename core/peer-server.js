'use strict';
// HTTP endpoint every device (and the headless server) exposes to its peers.
const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const crypto = require('crypto');
const { Engine } = require('./engine');
const auth = require('./auth');

function startPeerServer(engine, key, port = 0, host = '0.0.0.0') {
  const token = auth.token(key);
  const server = http.createServer(async (req, res) => {
    const send = (code, body, headers = {}) => {
      res.writeHead(code, Object.assign({ 'content-type': 'application/json' }, headers));
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    try {
      if (!auth.safeEq(req.headers['x-dc-auth'] || '', token)) return send(401, { error: 'unauthorized' });
      const u = new URL(req.url, 'http://x');
      const rel = () => Engine.normRel(u.searchParams.get('path') || '');
      const base = () => u.searchParams.get('base') || null;

      if (req.method === 'GET' && u.pathname === '/whoami') return send(200, { id: engine.deviceId, name: engine.name });
      if (req.method === 'GET' && u.pathname === '/index') {
        const since = Number(u.searchParams.get('rev') || 0);
        if (since && since === engine.rev) return send(200, { id: engine.deviceId, name: engine.name, rev: engine.rev, unchanged: true });
        return send(200, { id: engine.deviceId, name: engine.name, rev: engine.rev, files: engine.index() });
      }
      if (req.method === 'GET' && u.pathname === '/file') {
        const r = rel();
        const e = engine.index()[r];
        if (!e || e.deleted) return send(404, { error: 'not found' });
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': e.size, 'x-dc-hash': e.hash, 'x-dc-mtime': String(e.mtime) });
        return fs.createReadStream(engine.abs(r)).on('error', () => res.destroy()).pipe(res);
      }
      if (req.method === 'PUT' && u.pathname === '/file') {
        const r = rel();
        const tmp = engine.tmpPath();
        const h = crypto.createHash('sha256');
        const out = fs.createWriteStream(tmp);
        await new Promise((resolve, reject) => {
          req.on('data', d => h.update(d));
          req.pipe(out);
          out.on('finish', resolve); out.on('error', reject); req.on('error', reject);
        });
        const hash = h.digest('hex');
        const claimed = req.headers['x-dc-hash'];
        if (claimed && claimed !== hash) { await fsp.unlink(tmp).catch(() => {}); return send(400, { error: 'hash mismatch' }); }
        const ok = await engine.installFile(r, tmp, { hash, mtime: Number(req.headers['x-dc-mtime']) || Date.now() }, base(), 'peer:' + decodeURIComponent(req.headers['x-dc-name'] || '?'));
        return ok ? send(200, { ok: true }) : send(409, { error: 'conflict' });
      }
      if (req.method === 'DELETE' && u.pathname === '/file') {
        const ok = await engine.removeLocal(rel(), base(), 'peer:' + decodeURIComponent(req.headers['x-dc-name'] || '?'));
        return ok ? send(200, { ok: true }) : send(409, { error: 'conflict' });
      }
      if (req.method === 'POST' && u.pathname === '/notify') {
        engine.emit('peer-notify', req.headers['x-dc-id']);
        return send(200, { ok: true });
      }
      send(404, { error: 'no such route' });
    } catch (e) {
      if (!res.headersSent) send(500, { error: String(e.message || e) });
      else res.destroy();
    }
  });
  server.requestTimeout = 0;
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => resolve({ server, port: server.address().port }));
  });
}

module.exports = { startPeerServer };

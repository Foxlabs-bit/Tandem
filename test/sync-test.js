'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const { Engine } = require('../core/engine');
const { startPeerServer } = require('../core/peer-server');
const { PeerClient, syncWithPeer } = require('../core/sync');

const key = 'testkey';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-'));
async function mk(name, id) {
  const e = new Engine({ root: path.join(tmp, name), stateDir: path.join(tmp, name + '-state'), deviceId: id, name });
  await e.init(); await e.scan(); return e;
}
const w = (e, rel, c) => { const p = path.join(e.root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
const r = (e, rel) => { try { return fs.readFileSync(path.join(e.root, rel), 'utf8'); } catch { return null; } };
const sync = async (e, url) => { const s = await syncWithPeer(e, new PeerClient(e, key, url), {}); return s; };

(async () => {
  const srv = await mk('server', 'srv'), A = await mk('A', 'aaa'), B = await mk('B', 'bbb');
  const { port, server } = await startPeerServer(srv, key, 0, '127.0.0.1');
  const url = 'http://127.0.0.1:' + port;
  const both = async () => { await A.scan(); await sync(A, url); await B.scan(); await sync(B, url); await A.scan(); await sync(A, url); };

  // 1. add + propagate (incl. subfolder, unicode)
  w(A, 'hello.txt', 'hi'); w(A, 'docs/é.md', 'unicode');
  await both();
  assert.equal(r(B, 'hello.txt'), 'hi'); assert.equal(r(B, 'docs/é.md'), 'unicode'); assert.equal(r(srv, 'hello.txt'), 'hi');
  console.log('ok add/propagate');

  // 2. edit propagates; old version trashed
  w(B, 'hello.txt', 'hi v2'); await both();
  assert.equal(r(A, 'hello.txt'), 'hi v2');
  assert((await A.listTrash()).some(t => t.path === 'hello.txt' && t.reason === 'replaced'));
  console.log('ok edit + version kept');

  // 3. delete propagates; copy in trash; restore works
  fs.unlinkSync(path.join(A.root, 'docs/é.md')); await both();
  assert.equal(r(B, 'docs/é.md'), null); assert.equal(r(srv, 'docs/é.md'), null);
  const t = (await B.listTrash()).find(x => x.path === 'docs/é.md');
  assert(t, 'deleted file in trash');
  const dest = await B.restoreFromTrash(t.id); assert.equal(r(B, dest), 'unicode');
  await both(); assert.equal(r(A, 'docs/é.md'), 'unicode');
  console.log('ok delete + restore');

  // 4. conflict -> both copies kept everywhere
  w(A, 'c.txt', 'base'); await both();
  w(A, 'c.txt', 'from A'); w(B, 'c.txt', 'from B');
  await A.scan(); await sync(A, url); await B.scan(); await sync(B, url); await both();
  const files = x => fs.readdirSync(x.root).filter(f => f.startsWith('c'));
  assert.equal(files(A).length, 2, JSON.stringify(files(A))); assert.deepEqual(files(A).sort(), files(B).sort());
  const contents = files(A).map(f => r(A, f)).sort(); assert.deepEqual(contents, ['from A', 'from B']);
  console.log('ok conflict copy');

  // 5. edit-vs-delete: edit wins
  w(A, 'd.txt', 'x'); await both();
  fs.unlinkSync(path.join(A.root, 'd.txt')); w(B, 'd.txt', 'edited'); await A.scan(); await sync(A, url); await B.scan(); await sync(B, url); await both();
  assert.equal(r(A, 'd.txt'), 'edited'); assert.equal(r(srv, 'd.txt'), 'edited');
  console.log('ok edit beats delete');

  // 6. large file + wrong key rejected
  fs.writeFileSync(path.join(A.root, 'big.bin'), Buffer.alloc(30 * 1024 * 1024, 7)); await both();
  assert.equal(fs.statSync(path.join(B.root, 'big.bin')).size, 30 * 1024 * 1024);
  await assert.rejects(syncWithPeer(A, new PeerClient(A, 'wrong', url), {}), /Wrong pairing key/);
  console.log('ok large file + auth');

  // 7. path traversal blocked
  const res = await fetch(url + '/file?path=' + encodeURIComponent('../../etc/passwd'), { headers: { 'x-dc-auth': require('../core/auth').token(key) } });
  assert.equal(res.status, 500);
  console.log('ok traversal blocked');

  server.close(); console.log('ALL PASSED'); process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });

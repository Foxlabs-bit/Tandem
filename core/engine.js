'use strict';
// Engine: tracks the state of one synced folder (hashes, tombstones, trash).
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const IGNORE_NAMES = new Set(['.DS_Store', '.dropclone', '.tandem', 'Thumbs.db', '.localized']);
const TMP_PREFIX = '.dc-tmp-';
const TRASH_RETENTION_MS = 30 * 24 * 3600 * 1000;

function isIgnored(name) {
  return IGNORE_NAMES.has(name) || name.startsWith(TMP_PREFIX) || name.startsWith('~$') || name.endsWith('.crdownload');
}

function hashFile(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

class Mutex {
  constructor() { this.p = Promise.resolve(); }
  run(fn) {
    const r = this.p.then(fn, fn);
    this.p = r.catch(() => {});
    return r;
  }
}

class Engine extends EventEmitter {
  /**
   * @param {object} o {root, stateDir, deviceId, name}
   */
  constructor({ root, stateDir, deviceId, name }) {
    super();
    this.root = path.resolve(root);
    this.stateDir = stateDir;
    this.deviceId = deviceId;
    this.name = name || deviceId.slice(0, 6);
    this.trashDir = path.join(stateDir, 'trash');
    this.stateFile = path.join(stateDir, 'state.json');
    this.lock = new Mutex();
    this.state = { rev: 1, files: {}, bases: {} };
    this.watcher = null;
    this.saveTimer = null;
  }

  async init() {
    await fsp.mkdir(this.root, { recursive: true });
    await fsp.mkdir(this.trashDir, { recursive: true });
    try {
      const s = JSON.parse(await fsp.readFile(this.stateFile, 'utf8'));
      this.state = Object.assign({ rev: 1, files: {}, bases: {} }, s);
    } catch { /* fresh */ }
    await this.purgeTrash();
  }

  // ---------- path helpers ----------
  abs(rel) {
    const p = path.resolve(this.root, rel);
    if (p !== this.root && !p.startsWith(this.root + path.sep)) throw new Error('path escapes root: ' + rel);
    return p;
  }
  static normRel(rel) {
    rel = rel.normalize('NFC').split(path.sep).join('/');
    if (!rel || rel.startsWith('/') || rel.split('/').some(s => s === '..' || s === '' || isIgnored(s))) throw new Error('bad path: ' + rel);
    return rel;
  }

  // ---------- state ----------
  bump() { this.state.rev++; this.scheduleSave(); }
  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.saveNow().catch(() => {}); }, 500);
  }
  async saveNow() {
    const tmp = this.stateFile + '.tmp';
    await fsp.writeFile(tmp, JSON.stringify(this.state));
    await fsp.rename(tmp, this.stateFile);
  }
  get rev() { return this.state.rev; }
  index() { return this.state.files; }
  liveHash(rel) { const e = this.state.files[rel]; return e && !e.deleted ? e.hash : null; }
  getBase(peerId, rel) { return (this.state.bases[peerId] || {})[rel] || null; }
  setBase(peerId, rel, hash) {
    const b = (this.state.bases[peerId] ||= {});
    if (hash) b[rel] = hash; else delete b[rel];
    this.scheduleSave();
  }

  // ---------- scanning ----------
  async walk(dir, rel, out) {
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (isIgnored(e.name)) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) await this.walk(path.join(dir, e.name), r, out);
      else if (e.isFile()) out.push(r.normalize('NFC'));
    }
  }

  async scan() {
    return this.lock.run(async () => {
      const found = [];
      await this.walk(this.root, '', found);
      const seen = new Set(found);
      let changed = false;
      for (const rel of found) {
        let st;
        try { st = await fsp.stat(this.abs(rel)); } catch { continue; }
        const cur = this.state.files[rel];
        if (cur && !cur.deleted && cur.size === st.size && cur.mtimeMs === st.mtimeMs) continue;
        let hash;
        try { hash = await hashFile(this.abs(rel)); } catch { continue; }
        if (cur && !cur.deleted && cur.hash === hash) {
          cur.mtimeMs = st.mtimeMs; cur.size = st.size; continue;
        }
        this.state.files[rel] = { hash, size: st.size, mtime: Math.round(st.mtimeMs), mtimeMs: st.mtimeMs, deleted: false };
        changed = true;
        this.emit('log', { kind: cur && !cur.deleted ? 'modified' : 'added', path: rel, source: 'local' });
      }
      for (const [rel, e] of Object.entries(this.state.files)) {
        if (!e.deleted && !seen.has(rel)) {
          this.state.files[rel] = { hash: null, size: 0, mtime: Date.now(), mtimeMs: 0, deleted: true };
          changed = true;
          this.emit('log', { kind: 'deleted', path: rel, source: 'local' });
        }
      }
      if (changed) { this.bump(); this.emit('changed'); }
      return changed;
    });
  }

  /** Real on-disk hash for one path (null if absent). Used for compare-before-write. */
  async currentHash(rel) {
    const p = this.abs(rel);
    let st;
    try { st = await fsp.stat(p); } catch { return null; }
    if (!st.isFile()) return null;
    const cur = this.state.files[rel];
    if (cur && !cur.deleted && cur.size === st.size && cur.mtimeMs === st.mtimeMs) return cur.hash;
    return hashFile(p);
  }

  // ---------- watching ----------
  startWatching(debounceMs = 700) {
    let t = null;
    try {
      this.watcher = fs.watch(this.root, { recursive: true }, (ev, fn) => {
        if (fn && fn.split(path.sep).some(isIgnored)) return;
        clearTimeout(t);
        t = setTimeout(() => this.scan().catch(() => {}), debounceMs);
      });
      this.watcher.on('error', () => {});
    } catch { /* periodic scan will cover */ }
    this.scanInterval = setInterval(() => this.scan().catch(() => {}), 30000);
  }
  stop() {
    if (this.watcher) this.watcher.close();
    clearInterval(this.scanInterval);
    return this.saveNow().catch(() => {});
  }

  // ---------- trash / versions ----------
  async toTrash(rel, why) {
    const src = this.abs(rel);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dst = path.join(this.trashDir, stamp + '__' + why, rel);
    await fsp.mkdir(path.dirname(dst), { recursive: true });
    try { await fsp.rename(src, dst); } catch (e) {
      if (e.code === 'EXDEV') { await fsp.copyFile(src, dst); await fsp.unlink(src); } else throw e;
    }
  }
  async listTrash() {
    const out = [];
    let batches = [];
    try { batches = await fsp.readdir(this.trashDir); } catch { return out; }
    for (const b of batches) {
      const m = /^(.+?)__(.+)$/.exec(b);
      if (!m) continue;
      const files = [];
      await this.walkAbs(path.join(this.trashDir, b), '', files);
      for (const rel of files) {
        const st = await fsp.stat(path.join(this.trashDir, b, rel)).catch(() => null);
        if (!st) continue;
        const iso = m[1].replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z/, 'T$1:$2:$3.$4Z');
        out.push({ id: b + '/' + rel, path: rel, reason: m[2], at: Date.parse(iso) || st.mtimeMs, size: st.size });
      }
    }
    return out.sort((a, b) => b.at - a.at);
  }
  async walkAbs(dir, rel, out) {
    for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) await this.walkAbs(path.join(dir, e.name), r, out); else out.push(r);
    }
  }
  async restoreFromTrash(id) {
    const src = path.resolve(this.trashDir, id);
    if (!src.startsWith(this.trashDir + path.sep)) throw new Error('bad id');
    const rel = id.split('/').slice(1).join('/');
    let dest = rel;
    if (this.liveHash(rel)) { // don't clobber: restore beside it
      const ext = path.extname(rel);
      dest = rel.slice(0, rel.length - ext.length) + ' (restored)' + ext;
    }
    const target = this.abs(dest);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.copyFile(src, target);
    await fsp.unlink(src);
    await this.scan();
    return dest;
  }
  async purgeTrash() {
    try {
      for (const b of await fsp.readdir(this.trashDir)) {
        const m = /^(.+?)__/.exec(b);
        const iso = m && m[1].replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z/, 'T$1:$2:$3.$4Z');
        const t = iso && Date.parse(iso);
        if (t && Date.now() - t > TRASH_RETENTION_MS) await fsp.rm(path.join(this.trashDir, b), { recursive: true, force: true });
      }
    } catch {}
  }

  // ---------- applying remote changes (all compare-before-write) ----------
  tmpPath() { return path.join(this.root, TMP_PREFIX + crypto.randomBytes(6).toString('hex')); }

  /** Install a downloaded temp file at rel. Fails (returns false) if local file changed from expectedLocal. */
  async installFile(rel, tmp, meta, expectedLocal, source = 'remote') {
    return this.lock.run(async () => {
      const target = this.abs(rel);
      const actual = await this.currentHash(rel);
      if (actual !== (expectedLocal || null)) { await fsp.unlink(tmp).catch(() => {}); return false; }
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const existed = actual !== null;
      if (existed) await this.toTrash(rel, 'replaced');
      const when = new Date(meta.mtime || Date.now());
      await fsp.utimes(tmp, when, when).catch(() => {});
      await fsp.rename(tmp, target);
      const st = await fsp.stat(target);
      this.state.files[rel] = { hash: meta.hash, size: st.size, mtime: meta.mtime || Math.round(st.mtimeMs), mtimeMs: st.mtimeMs, deleted: false };
      this.bump();
      this.emit('log', { kind: existed ? 'updated' : 'added', path: rel, source });
      this.emit('changed', { remote: true });
      return true;
    });
  }

  async removeLocal(rel, expectedLocal, source = 'remote') {
    return this.lock.run(async () => {
      const actual = await this.currentHash(rel);
      if (actual !== (expectedLocal || null)) return false;
      if (actual !== null) await this.toTrash(rel, 'deleted');
      this.state.files[rel] = { hash: null, size: 0, mtime: Date.now(), mtimeMs: 0, deleted: true };
      this.bump();
      this.emit('log', { kind: 'deleted', path: rel, source });
      this.emit('changed', { remote: true });
      return true;
    });
  }

  /** Rename the local file out of the way as a conflict copy. Returns new rel path. */
  async makeConflictCopy(rel, expectedLocal) {
    return this.lock.run(async () => {
      const actual = await this.currentHash(rel);
      if (actual !== expectedLocal) return null;
      const ext = path.extname(rel);
      const stem = rel.slice(0, rel.length - ext.length);
      const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
      let dest = `${stem} (conflict from ${this.name} ${stamp})${ext}`;
      await fsp.rename(this.abs(rel), this.abs(dest));
      const st = await fsp.stat(this.abs(dest));
      this.state.files[dest] = { hash: actual, size: st.size, mtime: Math.round(st.mtimeMs), mtimeMs: st.mtimeMs, deleted: false };
      this.state.files[rel] = { hash: null, size: 0, mtime: Date.now(), mtimeMs: 0, deleted: true };
      this.bump();
      this.emit('log', { kind: 'conflict', path: dest, source: 'local' });
      return dest;
    });
  }
}

module.exports = { Engine, hashFile, isIgnored, TMP_PREFIX };

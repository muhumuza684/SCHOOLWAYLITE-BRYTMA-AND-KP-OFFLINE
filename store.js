'use strict';
/*
  Schoolway data store, backed by SQLite (Node's built-in node:sqlite, no native modules needed).

  The page still works with one in-memory `db` object. This layer stores that object as
  separate records, so a save writes ONLY what changed, inside one transaction (all-or-nothing).

  Tables
    colls(coll, kind, order_json)      one row per top-level collection of the db object (students, payments, marks...)
    records(coll, key, json, updated_at)  one row per student / payment / mark-sheet / setting ...

  kind: rows  = array of objects that each have a unique id   -> one record per id
        map   = object whose values are objects/arrays       -> one record per key
        array / value = anything else                        -> one record holding the whole thing
*/
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_VERSION = 1;

function classify(v) {
  if (Array.isArray(v)) {
    if (v.length && v.every((r) => r && typeof r === 'object' && !Array.isArray(r) && (typeof r.id === 'string' || typeof r.id === 'number'))) {
      if (new Set(v.map((r) => String(r.id))).size === v.length) return 'rows';
    }
    return 'array';
  }
  if (v && typeof v === 'object') {
    const vals = Object.values(v);
    if (vals.length && vals.every((x) => x && typeof x === 'object')) return 'map';
  }
  return 'value';
}

function entriesOf(kind, v) {
  if (kind === 'rows') return { entries: v.map((r) => [String(r.id), JSON.stringify(r)]), order: JSON.stringify(v.map((r) => String(r.id))) };
  if (kind === 'map') { const ks = Object.keys(v); return { entries: ks.map((k) => [k, JSON.stringify(v[k])]), order: JSON.stringify(ks) }; }
  return { entries: [['_', JSON.stringify(v)]], order: null };
}

function loadFrom(db) {
  const out = {}; const cache = new Map();
  const sel = db.prepare('SELECT key, json FROM records WHERE coll = ?');
  for (const { coll, kind, order_json } of db.prepare('SELECT coll, kind, order_json FROM colls').all()) {
    const m = new Map();
    for (const r of sel.all(coll)) m.set(r.key, r.json);
    cache.set(coll, { kind, m, order: order_json });
    if (kind === 'rows' || kind === 'map') {
      const order = JSON.parse(order_json || '[]');
      if (kind === 'rows') out[coll] = order.map((k) => JSON.parse(m.get(k)));
      else { const o = {}; for (const k of order) o[k] = JSON.parse(m.get(k)); out[coll] = o; }
    } else out[coll] = JSON.parse(m.get('_'));
  }
  return { out, cache };
}

class Store {
  constructor(file) {
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');   // FULL = safest on power cuts
    this._migrate();
    this.cache = null;
  }

  _migrate() {
    const v = this.db.prepare('PRAGMA user_version').get().user_version;
    if (v < 1) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS colls (coll TEXT PRIMARY KEY, kind TEXT NOT NULL, order_json TEXT) WITHOUT ROWID;
          CREATE TABLE IF NOT EXISTS records (coll TEXT NOT NULL, key TEXT NOT NULL, json TEXT NOT NULL, updated_at INTEGER NOT NULL,
            PRIMARY KEY (coll, key)) WITHOUT ROWID;
          PRAGMA user_version = ${SCHEMA_VERSION};`);
        this.db.exec('COMMIT');
      } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    }
    // Future versions: add `if (v < 2) { ... }` blocks here. Existing data is upgraded in place.
  }

  quickCheck() { const r = this.db.prepare('PRAGMA quick_check').all(); return r.length === 1 && Object.values(r[0])[0] === 'ok' ? 'ok' : JSON.stringify(r); }
  hasData() { return this.db.prepare('SELECT COUNT(*) AS n FROM colls').get().n > 0; }

  load() {
    if (!this.hasData()) { this.cache = new Map(); return null; }
    const { out, cache } = loadFrom(this.db); this.cache = cache; return out;
  }

  /** Write only what changed, in one transaction. Returns how many records were written or removed. */
  save(snapshot) { return this._write(snapshot, false); }

  /** Replace everything (restore / migration). */
  replaceAll(snapshot) { return this._write(snapshot, true); }

  _write(snapshot, wipe) {
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new Error('snapshot must be an object');
    if (!this.cache && !wipe) this.load();
    const now = Date.now(); let changed = 0;
    const insR = this.db.prepare('INSERT INTO records (coll,key,json,updated_at) VALUES (?,?,?,?) ON CONFLICT(coll,key) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at');
    const delR = this.db.prepare('DELETE FROM records WHERE coll = ? AND key = ?');
    const delAllR = this.db.prepare('DELETE FROM records WHERE coll = ?');
    const upC = this.db.prepare('INSERT INTO colls (coll,kind,order_json) VALUES (?,?,?) ON CONFLICT(coll) DO UPDATE SET kind=excluded.kind, order_json=excluded.order_json');
    const delC = this.db.prepare('DELETE FROM colls WHERE coll = ?');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (wipe) { this.db.exec('DELETE FROM records; DELETE FROM colls;'); this.cache = new Map(); }
      for (const coll of Object.keys(snapshot)) {
        const v = snapshot[coll]; if (v === undefined) continue;
        const kind = classify(v); const { entries, order } = entriesOf(kind, v);
        let c = this.cache.get(coll);
        if (!c || c.kind !== kind) { if (c) delAllR.run(coll); c = { kind, m: new Map(), order: undefined }; this.cache.set(coll, c); }
        const seen = new Set();
        for (const [k, json] of entries) {
          seen.add(k);
          if (c.m.get(k) !== json) { insR.run(coll, k, json, now); c.m.set(k, json); changed++; }
        }
        for (const k of [...c.m.keys()]) if (!seen.has(k)) { delR.run(coll, k); c.m.delete(k); changed++; }
        if (c.order !== order || c.order === undefined) { upC.run(coll, kind, order); c.order = order; }
      }
      for (const coll of [...this.cache.keys()]) {
        if (!(coll in snapshot) || snapshot[coll] === undefined) { delAllR.run(coll); delC.run(coll); this.cache.delete(coll); changed++; }
      }
      this.db.exec('COMMIT');
    } catch (e) { try { this.db.exec('ROLLBACK'); } catch (_) {} this.cache = null; throw e; }
    return changed;
  }

  /** Consistent single-file copy of the whole database (safe while the app is running). */
  backupTo(dest) {
    const tmp = dest + '.tmp';
    fs.rmSync(tmp, { force: true });
    this.db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    fs.renameSync(tmp, dest);
  }

  close() { try { this.db.close(); } catch (_) {} }

  /** Read a backup/database file without touching the live one. */
  static readSnapshot(file) {
    const db = new DatabaseSync(file, { readOnly: true });
    try { const { out } = loadFrom(db); return out; } finally { db.close(); }
  }
}

/** Key-order-independent text form, used to prove a migration lost nothing. */
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

module.exports = { Store, canon, classify };

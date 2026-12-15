// node:sqlite (DatabaseSync) implementado sobre sql.js (SQLite em WebAssembly)
let SQL = null, initial = null;
export function configure(sqlModule, bytes) { SQL = sqlModule; initial = bytes || null; }
export class DatabaseSync {
  constructor() { this.db = new SQL.Database(initial || undefined); }
  exec(sql) { this.db.exec(sql); }
  prepare(sql) {
    const db = this.db;
    const bind = a => a.map(v => (v === undefined ? null : v));
    return {
      run(...a) { db.run(sql, bind(a)); return { changes: db.getRowsModified() }; },
      get(...a) { const st = db.prepare(sql); try { st.bind(bind(a)); return st.step() ? st.getAsObject() : undefined; } finally { st.free(); } },
      all(...a) { const st = db.prepare(sql); const out = []; try { st.bind(bind(a)); while (st.step()) out.push(st.getAsObject()); } finally { st.free(); } return out; }
    };
  }
  export() { const b = this.db.export(); this.db.exec('PRAGMA foreign_keys = ON'); return b; }
  close() {}
}

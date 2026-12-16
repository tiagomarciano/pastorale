'use strict';
/**
 * Banco SQLite via módulo nativo `node:sqlite` (Node ≥ 22.13) — sem dependências nativas.
 */
const fs = require('node:fs');
const path = require('node:path');

const usersTable = name => `CREATE TABLE IF NOT EXISTS ${name} (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('operador','admin','paroco','agente','bispo')),   -- operador: plataforma, sem diocese; bispo: painel da diocese (só leitura)
  title         TEXT NOT NULL,
  visitor_type  TEXT NOT NULL CHECK (visitor_type IN ('agente','ministro','diacono','paroco')),
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);`;

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS communities (
  id     TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  short  TEXT NOT NULL,
  hex    TEXT NOT NULL,
  rural  INTEGER NOT NULL DEFAULT 0,
  path   TEXT NOT NULL,              -- JSON [[lat,lng],...]
  sort   INTEGER NOT NULL DEFAULT 0
);

${usersTable('users')}

CREATE TABLE IF NOT EXISTS user_communities (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, community_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS assistidos (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  age          INTEGER,
  phone        TEXT NOT NULL DEFAULT '',
  address      TEXT NOT NULL,
  community_id TEXT NOT NULL REFERENCES communities(id),
  conditions   TEXT NOT NULL DEFAULT '[]',   -- JSON
  notes        TEXT NOT NULL DEFAULT '',
  lat          REAL,
  lng          REAL,
  created_at   TEXT NOT NULL,                -- AAAA-MM-DD
  active       INTEGER NOT NULL DEFAULT 1,
  created_by   TEXT REFERENCES users(id),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_assistidos_comm ON assistidos(community_id, active);

CREATE TABLE IF NOT EXISTS visits (
  id           TEXT PRIMARY KEY,
  assistido_id TEXT NOT NULL REFERENCES assistidos(id) ON DELETE CASCADE,
  date         TEXT NOT NULL,
  visitor_type TEXT NOT NULL CHECK (visitor_type IN ('agente','ministro','diacono','paroco')),
  services     TEXT NOT NULL,                -- JSON
  note         TEXT NOT NULL DEFAULT '',
  by_label     TEXT NOT NULL,
  agent_id     TEXT REFERENCES users(id),     -- agente que fez a visita (quando cadastrado)
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_visits_assistido ON visits(assistido_id, date);

CREATE TABLE IF NOT EXISTS alerts (
  id           TEXT PRIMARY KEY,
  assistido_id TEXT NOT NULL REFERENCES assistidos(id) ON DELETE CASCADE,
  date         TEXT NOT NULL,
  by_label     TEXT NOT NULL,
  note         TEXT NOT NULL,
  resolved     INTEGER NOT NULL DEFAULT 0,
  resolved_at  TEXT,
  resolved_by  TEXT REFERENCES users(id),
  visit_id     TEXT REFERENCES visits(id) ON DELETE SET NULL,
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_alerts_open ON alerts(resolved, assistido_id);

-- LGPD: consentimento do assistido (o mais recente vale; revogação fica registrada)
CREATE TABLE IF NOT EXISTS consents (
  id               TEXT PRIMARY KEY,
  assistido_id     TEXT NOT NULL REFERENCES assistidos(id) ON DELETE CASCADE,
  granted_by       TEXT NOT NULL CHECK (granted_by IN ('titular','responsavel')),
  responsible_name TEXT NOT NULL DEFAULT '',
  relationship     TEXT NOT NULL DEFAULT '',
  method           TEXT NOT NULL CHECK (method IN ('verbal','papel','mensagem')),
  date             TEXT NOT NULL,                 -- AAAA-MM-DD
  purpose          TEXT NOT NULL,
  recorded_by      TEXT REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at       TEXT,
  revoked_by       TEXT REFERENCES users(id),
  revoke_reason    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_consents_assistido ON consents(assistido_id, created_at);

-- LGPD: trilha de auditoria (quem viu e quem alterou cada ficha)
CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  at          TEXT NOT NULL,                      -- data/hora ISO (UTC)
  user_id     TEXT,
  user_name   TEXT NOT NULL DEFAULT '',
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  label       TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  parish_id   TEXT,
  ip          TEXT NOT NULL DEFAULT '',
  offline     INTEGER NOT NULL DEFAULT 0          -- registrado no aparelho sem internet e enviado depois
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);

-- Mapa offline de cada paróquia (traços do OpenStreetMap, baixados pelo servidor)
CREATE TABLE IF NOT EXISTS basemaps (
  parish_id  TEXT PRIMARY KEY REFERENCES parishes(id) ON DELETE CASCADE,
  bbox       TEXT NOT NULL,                       -- JSON {s,w,n,e}
  data       TEXT NOT NULL,                       -- JSON {bbox, f:[…]}
  features   INTEGER NOT NULL,
  size       INTEGER NOT NULL,                    -- bytes
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- Mapa de cada cidade (ruas, rios, praças do OpenStreetMap): baixado sozinho quando a cidade é cadastrada.
-- Serve para desenhar o mapa sem internet e para achar endereços pelo nome da rua.
CREATE TABLE IF NOT EXISTS city_maps (
  city_id    TEXT PRIMARY KEY REFERENCES cities(id) ON DELETE CASCADE,
  diocese_id TEXT REFERENCES dioceses(id),
  status     TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','baixando','ok','erro')),
  bbox       TEXT,
  data       TEXT,
  features   INTEGER NOT NULL DEFAULT 0,
  size       INTEGER NOT NULL DEFAULT 0,
  error      TEXT NOT NULL DEFAULT '',
  updated_at TEXT
);

-- Modo offline: operações enviadas pelo aparelho (o id evita gravar duas vezes)
CREATE TABLE IF NOT EXISTS sync_ops (
  op_id      TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  type       TEXT NOT NULL,
  status     INTEGER NOT NULL,
  response   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Estrutura eclesial: cada diocese tem cidades; cada cidade tem paróquias; cada paróquia tem comunidades e pastorais
CREATE TABLE IF NOT EXISTS dioceses (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  bishop     TEXT NOT NULL DEFAULT '',
  address    TEXT NOT NULL DEFAULT '',
  phone      TEXT NOT NULL DEFAULT '',
  email      TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa','suspensa','encerrada')),
  settings   TEXT NOT NULL DEFAULT '{}',          -- JSON: regras de privacidade, última retenção…
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Coordenadores de cada comunidade, com histórico: end_date vazio = coordenador atual (no máximo um por comunidade)
CREATE TABLE IF NOT EXISTS community_coordinators (
  id           TEXT PRIMARY KEY,
  diocese_id   TEXT NOT NULL REFERENCES dioceses(id),
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  phone        TEXT NOT NULL DEFAULT '',
  user_id      TEXT REFERENCES users(id) ON DELETE SET NULL,   -- quando a pessoa também tem conta no sistema
  start_date   TEXT NOT NULL,                                  -- AAAA-MM-DD
  end_date     TEXT,                                           -- AAAA-MM-DD (dia em que deixou a coordenação)
  notes        TEXT NOT NULL DEFAULT '',
  created_by   TEXT,
  created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS ix_coord_community ON community_coordinators (community_id, start_date);
-- Bispos da diocese: diocesano, coadjutor, auxiliares, administrador apostólico e eméritos
CREATE TABLE IF NOT EXISTS bishops (
  id         TEXT PRIMARY KEY,
  diocese_id TEXT NOT NULL REFERENCES dioceses(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('diocesano','coadjutor','auxiliar','administrador','emerito')),
  since      TEXT NOT NULL DEFAULT '',           -- AAAA-MM-DD (posse, nomeação ou início como emérito)
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- a mesma cidade pode existir em duas dioceses (ex.: São Paulo tem paróquias de dioceses diferentes)
CREATE TABLE IF NOT EXISTS cities (
  id         TEXT PRIMARY KEY,
  diocese_id TEXT REFERENCES dioceses(id),
  name       TEXT NOT NULL,
  uf         TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (diocese_id, name, uf)
);
CREATE TABLE IF NOT EXISTS parishes (
  id         TEXT PRIMARY KEY,
  city_id    TEXT NOT NULL REFERENCES cities(id),
  name       TEXT NOT NULL,
  patron     TEXT NOT NULL DEFAULT '',
  address    TEXT NOT NULL DEFAULT '',
  phone      TEXT NOT NULL DEFAULT '',
  email      TEXT NOT NULL DEFAULT '',
  lat        REAL NOT NULL,                  -- igreja matriz
  lng        REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Pastorais, serviços e movimentos de cada paróquia, e seus membros
CREATE TABLE IF NOT EXISTS ministries (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('pastoral','servico','movimento')),
  audience       TEXT NOT NULL DEFAULT '',   -- público atendido
  description    TEXT NOT NULL DEFAULT '',
  hex            TEXT NOT NULL DEFAULT '#2563eb',
  coordinator_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  active         INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ministry_members (
  ministry_id TEXT NOT NULL REFERENCES ministries(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  since       TEXT NOT NULL DEFAULT (date('now')),
  PRIMARY KEY (ministry_id, user_id)
);

-- Clero da paróquia: pároco, vigários paroquiais e diáconos (com ou sem conta no sistema)
CREATE TABLE IF NOT EXISTS clergy (
  id         TEXT PRIMARY KEY,
  role       TEXT NOT NULL CHECK (role IN ('paroco','vigario','diacono','seminarista')),
  name       TEXT NOT NULL,
  phone      TEXT NOT NULL DEFAULT '',
  email      TEXT NOT NULL DEFAULT '',
  since      TEXT,                          -- AAAA-MM-DD: início na paróquia
  notes      TEXT NOT NULL DEFAULT '',
  user_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Capelas da paróquia (além da igreja matriz): aparecem no mapa territorial como igrejas
CREATE TABLE IF NOT EXISTS chapels (
  id           TEXT PRIMARY KEY,
  parish_id    TEXT NOT NULL REFERENCES parishes(id) ON DELETE CASCADE,
  diocese_id   TEXT,
  name         TEXT NOT NULL,
  patron       TEXT NOT NULL DEFAULT '',
  patron_feast TEXT,                       -- dd/mm
  community_id TEXT REFERENCES communities(id) ON DELETE SET NULL,
  address      TEXT NOT NULL DEFAULT '',
  lat          REAL NOT NULL,
  lng          REAL NOT NULL,
  notes        TEXT NOT NULL DEFAULT '',
  active       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chapels_parish ON chapels(parish_id);
`;

/**
 * Bancos criados pela 1ª versão (login por PIN, sem "username" nem papel "admin"):
 * recria a tabela de usuários preservando ids, senhas e vínculos.
 */
function migrateUsersV1(db) {
  const cols = db.prepare("SELECT name FROM pragma_table_info('users')").all().map(c => c.name);
  if (!cols.length || cols.includes('username')) return;
  const legacy = { u1: 'pe.valdecirliss', u2: 'maria', u3: 'joao', u4: 'lucia' };
  db.exec('PRAGMA foreign_keys = OFF; BEGIN;');
  try {
    db.exec(usersTable('users_v2'));
    const rows = db.prepare('SELECT * FROM users').all();
    const ins = db.prepare(`INSERT INTO users_v2 (id, username, name, role, title, visitor_type, password_hash, active, created_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of rows) ins.run(r.id, legacy[r.id] || r.id, r.name, r.role, r.title, r.visitor_type, r.pin_hash, r.active, r.created_at);
    db.exec('DROP TABLE users; ALTER TABLE users_v2 RENAME TO users; DELETE FROM sessions; COMMIT;');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { db.exec('PRAGMA foreign_keys = ON;'); }
}

/* ---------------- Várias dioceses ---------------- */
// Tabelas com dados de uma diocese: cada linha guarda a diocese (filtro direto e, no PostgreSQL, Row-Level Security)
const DIOCESE_TABLES = ['bishops', 'cities', 'city_maps', 'parishes', 'communities', 'community_coordinators', 'ministries', 'clergy', 'basemaps', 'users',
                        'assistidos', 'visits', 'alerts', 'consents', 'audit_log'];

/** Cidades únicas por diocese (antes: únicas no sistema todo). Refaz a tabela de bancos antigos. */
function migrateCitiesPerDiocese(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cities'").get();
  if (!row || /UNIQUE \(diocese_id, name, uf\)/.test(row.sql)) return;
  const hasCol = !!db.prepare("SELECT 1 FROM pragma_table_info('cities') WHERE name = 'diocese_id'").get();
  db.exec('PRAGMA foreign_keys = OFF; BEGIN;');
  try {
    db.exec(`CREATE TABLE cities_v2 (id TEXT PRIMARY KEY, diocese_id TEXT REFERENCES dioceses(id), name TEXT NOT NULL, uf TEXT NOT NULL,
               created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (diocese_id, name, uf));
             INSERT INTO cities_v2 (id, diocese_id, name, uf, created_at) SELECT id, ${hasCol ? 'diocese_id' : 'NULL'}, name, uf, created_at FROM cities;
             DROP TABLE cities; ALTER TABLE cities_v2 RENAME TO cities; COMMIT;`);
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { db.exec('PRAGMA foreign_keys = ON;'); }
}

/** Primeira diocese: criada a partir do cadastro antigo (meta 'diocese' e 'privacy') ou com os dados padrão. */
function ensureFirstDiocese(db) {
  if (db.prepare('SELECT 1 FROM dioceses LIMIT 1').get()) return;
  const meta = k => { try { return JSON.parse(db.prepare('SELECT value FROM meta WHERE key = ?').get(k)?.value || 'null'); } catch { return null; } };
  const { DIOCESE_DEFAULTS } = require('./domain');
  const legacyParish = meta('parish') || {};
  const d = { ...DIOCESE_DEFAULTS, ...(legacyParish.diocese ? { name: legacyParish.diocese } : {}), ...(legacyParish.bishop ? { bishop: legacyParish.bishop } : {}), ...(meta('diocese') || {}) };
  const settings = { ...(meta('privacy') ? { privacy: meta('privacy') } : {}), ...(meta('retention_last') ? { retentionLast: meta('retention_last') } : {}) };
  const id = 'd' + require('node:crypto').randomBytes(5).toString('hex');
  db.prepare('INSERT INTO dioceses (id, name, bishop, address, phone, email, settings) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, d.name, d.bishop || '', d.address || '', d.phone || '', d.email || '', JSON.stringify(settings));
  db.prepare("INSERT INTO meta (key, value) VALUES ('first_diocese', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(id);
}
// A primeira diocese (a da instalação original e dos dados de exemplo) fica anotada: datas iguais não decidem a ordem
const firstDioceseId = db => db.prepare("SELECT value FROM meta WHERE key = 'first_diocese'").get()?.value
  || db.prepare('SELECT id FROM dioceses ORDER BY created_at, id LIMIT 1').get()?.id || null;

/**
 * Preenche a diocese das linhas que ainda não têm (bancos antigos e dados de exemplo), a partir do "pai":
 * cidade → paróquia → comunidade/pastoral/clero/mapa → assistido → visita/alerta/consentimento.
 * O que não tem pai (cidades, contas sem paróquia) fica na primeira diocese. Idempotente.
 */
function fillDiocese(db) {
  const def = firstDioceseId(db);
  if (!def) return;
  const set = (t, expr, ...params) => db.prepare(`UPDATE ${t} SET diocese_id = ${expr} WHERE diocese_id IS NULL`).run(...params);
  set('cities', '?', def);
  set('parishes', '(SELECT c.diocese_id FROM cities c WHERE c.id = parishes.city_id)');
  set('city_maps', '(SELECT c.diocese_id FROM cities c WHERE c.id = city_maps.city_id)');
  for (const t of ['communities', 'ministries', 'clergy', 'basemaps']) set(t, `(SELECT p.diocese_id FROM parishes p WHERE p.id = ${t}.parish_id)`);
  set('assistidos', '(SELECT c.diocese_id FROM communities c WHERE c.id = assistidos.community_id)');
  for (const t of ['visits', 'alerts', 'consents']) set(t, `(SELECT a.diocese_id FROM assistidos a WHERE a.id = ${t}.assistido_id)`);
  db.prepare(`UPDATE users SET diocese_id = COALESCE(
      (SELECT p.diocese_id FROM parishes p WHERE p.id = users.parish_id),
      (SELECT c.diocese_id FROM user_communities uc JOIN communities c ON c.id = uc.community_id WHERE uc.user_id = users.id LIMIT 1),
      ?) WHERE diocese_id IS NULL AND role <> 'operador'`).run(def);   // operador da plataforma não pertence a diocese
  db.prepare(`UPDATE audit_log SET diocese_id = COALESCE((SELECT u.diocese_id FROM users u WHERE u.id = audit_log.user_id), ?) WHERE diocese_id IS NULL`).run(def);
}

/** Perfil "operador da plataforma": bancos anteriores não aceitam esse papel; refaz a tabela de usuários preservando tudo. */
function migrateUsersRoles(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  if (!row || row.sql.includes("'operador'")) return;
  const cols = db.prepare("SELECT name, type, dflt_value, \"notnull\" AS nn FROM pragma_table_info('users')").all();
  const base = new Set(['id', 'username', 'name', 'role', 'title', 'visitor_type', 'password_hash', 'must_change_password', 'active', 'last_login_at', 'created_at']);
  db.exec('PRAGMA foreign_keys = OFF; BEGIN;');
  try {
    db.exec(usersTable('users_v3'));
    for (const c of cols.filter(c => !base.has(c.name)))   // colunas acrescentadas depois (paróquia, duas etapas, diocese…)
      db.exec(`ALTER TABLE users_v3 ADD COLUMN ${c.name} ${c.type}${c.nn ? ' NOT NULL' : ''}${c.dflt_value != null ? ` DEFAULT ${c.dflt_value}` : ''}`);
    const names = cols.map(c => c.name).join(', ');
    db.exec(`INSERT INTO users_v3 (${names}) SELECT ${names} FROM users; DROP TABLE users; ALTER TABLE users_v3 RENAME TO users; COMMIT;`);
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { db.exec('PRAGMA foreign_keys = ON;'); }
}

/** Pastorais criadas antes das várias paróquias tinham nome único no sistema todo: refaz a tabela sem essa restrição. */
function migrateMinistriesUnique(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ministries'").get();
  if (!row || !/name\s+TEXT NOT NULL UNIQUE/i.test(row.sql)) return;
  db.exec('PRAGMA foreign_keys = OFF; BEGIN;');
  try {
    db.exec(`CREATE TABLE ministries_v2 (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('pastoral','servico','movimento')),
      audience TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', hex TEXT NOT NULL DEFAULT '#2563eb',
      coordinator_id TEXT REFERENCES users(id) ON DELETE SET NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO ministries_v2 (id, name, kind, audience, description, hex, coordinator_id, active, created_at)
        SELECT id, name, kind, audience, description, hex, coordinator_id, active, created_at FROM ministries;
      DROP TABLE ministries; ALTER TABLE ministries_v2 RENAME TO ministries; COMMIT;`);
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { db.exec('PRAGMA foreign_keys = ON;'); }
}

/**
 * Tipo de visitante "diacono" (antes o diácono registrava como "ministro"): refaz as tabelas cuja restrição
 * CHECK ainda não aceita o tipo novo, preservando dados, índices e gatilhos. Converte as contas e visitas dos diáconos.
 */
function migrateVisitorDiacono(db) {
  const OLD = "visitor_type IN ('agente','ministro','paroco')";
  for (const t of ['users', 'visits']) {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    if (!row || !row.sql.includes(OLD)) continue;
    const extras = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL").all(t).map(r => r.sql);
    const createNew = row.sql.replace(OLD, "visitor_type IN ('agente','ministro','diacono','paroco')")
      .replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?("?)(\w+)\2/i, `CREATE TABLE ${t}_vt`);
    db.exec('PRAGMA foreign_keys = OFF; BEGIN;');
    try {
      db.exec(createNew);
      db.exec(`INSERT INTO ${t}_vt SELECT * FROM ${t}; DROP TABLE ${t}; ALTER TABLE ${t}_vt RENAME TO ${t};`);
      for (const sql of extras) db.exec(sql);
      db.exec('COMMIT;');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    finally { db.exec('PRAGMA foreign_keys = ON;'); }
  }
  if (db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'funcao'").get()) {
    db.exec(`UPDATE visits SET visitor_type = 'diacono' WHERE visitor_type = 'ministro'
               AND created_by IN (SELECT id FROM users WHERE funcao = 'diacono') AND (agent_id IS NULL OR agent_id = created_by)`);
    db.exec("UPDATE users SET visitor_type = 'diacono' WHERE funcao = 'diacono' AND visitor_type <> 'diacono'");
  }
}

/** Perfil "bispo" (painel analítico da diocese, só leitura): refaz a tabela de usuários se a restrição ainda não o aceita. */
function migrateRoleBispo(db) {
  const OLD = "role IN ('operador','admin','paroco','agente')";
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  if (!row || !row.sql.includes(OLD)) return;
  const extras = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'users' AND type IN ('index', 'trigger') AND sql IS NOT NULL").all().map(r => r.sql);
  const createNew = row.sql.replace(OLD, "role IN ('operador','admin','paroco','agente','bispo')").replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?("?)(\w+)\2/i, 'CREATE TABLE users_rb');
  db.exec('PRAGMA foreign_keys = OFF; BEGIN;');
  try {
    db.exec(createNew);
    db.exec('INSERT INTO users_rb SELECT * FROM users; DROP TABLE users; ALTER TABLE users_rb RENAME TO users;');
    for (const sql of extras) db.exec(sql);
    db.exec('COMMIT;');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { db.exec('PRAGMA foreign_keys = ON;'); }
}

// Clero ganha o Seminarista (bancos anteriores tinham só pároco, vigário e diácono)
function migrateClergySeminarista(db) {
  const OLD = "role IN ('paroco','vigario','diacono')";
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'clergy'").get();
  if (!row || !row.sql.includes(OLD)) return;
  const extras = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'clergy' AND type IN ('index', 'trigger') AND sql IS NOT NULL").all().map(r => r.sql);
  const createNew = row.sql.replace(OLD, "role IN ('paroco','vigario','diacono','seminarista')").replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?("?)(\w+)\2/i, 'CREATE TABLE clergy_sm');
  db.exec('PRAGMA foreign_keys = OFF; BEGIN;');
  try {
    db.exec(createNew);
    db.exec('INSERT INTO clergy_sm SELECT * FROM clergy; DROP TABLE clergy; ALTER TABLE clergy_sm RENAME TO clergy;');
    for (const sql of extras) db.exec(sql);
    db.exec('COMMIT;');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  finally { db.exec('PRAGMA foreign_keys = ON;'); }
}

const isPgUrl = f => /^postgres(ql)?:\/\//i.test(String(f || ''));

/** Postgres (Supabase): o esquema completo vem de schema.pg.sql; aqui só os ajustes de dados que também valem para o SQLite. */
function openPg(url) {
  const db = require('./pg').open(url);
  ensureFirstDiocese(db);
  fillDiocese(db);
  const Mun = require('./municipios');
  const setCoord = db.prepare('UPDATE cities SET lat = ?, lng = ? WHERE id = ?');
  for (const c of db.prepare('SELECT id, name, uf FROM cities WHERE lat IS NULL').all()) {
    const m = Mun.find(c.name, c.uf);
    if (m) setCoord.run(m.lat, m.lng, c.id);
  }
  return db;
}

/** Abre o banco: um endereço postgres://… usa o Postgres; qualquer outro valor é o arquivo do SQLite. */
function open(file) {
  if (isPgUrl(file)) return openPg(file);
  // Testes contra o Postgres: com PG_TEST_URL, cada banco "em memória" vira um banco Postgres novo e vazio
  if (file === ':memory:' && process.env.PG_TEST_URL) {
    const base = process.env.PG_TEST_URL, name = 't_' + require('node:crypto').randomBytes(6).toString('hex');
    const admin = require('./pg').open(base, { schema: false });
    admin.exec(`CREATE DATABASE ${name}`); admin.close();
    const u = new URL(base); u.pathname = '/' + name;
    return openPg(u.toString());
  }
  const { DatabaseSync } = require('node:sqlite');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.dialect = 'sqlite';
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  migrateUsersV1(db);
  db.exec(SCHEMA);
  // Bancos anteriores: visitas ganham a coluna do agente que visitou
  if (!db.prepare("SELECT 1 FROM pragma_table_info('visits') WHERE name = 'agent_id'").get())
    db.exec('ALTER TABLE visits ADD COLUMN agent_id TEXT REFERENCES users(id)');
  migrateMinistriesUnique(db);
  // Várias paróquias: comunidades, clero, pastorais e contas de Pároco pertencem a uma paróquia
  for (const t of ['communities', 'clergy', 'ministries', 'users'])
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = 'parish_id'`).get())
      db.exec(`ALTER TABLE ${t} ADD COLUMN parish_id TEXT REFERENCES parishes(id)`);
  // LGPD: ficha anonimizada a pedido do titular (os números das estatísticas continuam)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('assistidos') WHERE name = 'anonymized_at'").get())
    db.exec('ALTER TABLE assistidos ADD COLUMN anonymized_at TEXT');
  // LGPD: data do arquivamento (retenção automática). Arquivados antes desta versão contam da última alteração.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('assistidos') WHERE name = 'archived_at'").get()) {
    db.exec('ALTER TABLE assistidos ADD COLUMN archived_at TEXT');
    db.exec('UPDATE assistidos SET archived_at = updated_at WHERE active = 0');
  }
  // Verificação em duas etapas (aplicativo autenticador)
  for (const [col, type] of [['totp_secret', 'TEXT'], ['totp_enabled', 'INTEGER NOT NULL DEFAULT 0'], ['totp_recovery', "TEXT NOT NULL DEFAULT '[]'"], ['totp_last_step', 'INTEGER NOT NULL DEFAULT 0']])
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('users') WHERE name = '${col}'`).get())
      db.exec(`ALTER TABLE users ADD COLUMN ${col} ${type}`);
  // Várias dioceses: cadastro de dioceses, coluna diocese_id nas tabelas de dados, cidades únicas por diocese
  ensureFirstDiocese(db);
  migrateCitiesPerDiocese(db);
  for (const t of DIOCESE_TABLES) {
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name = 'diocese_id'`).get())
      db.exec(`ALTER TABLE ${t} ADD COLUMN diocese_id TEXT REFERENCES dioceses(id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${t}_diocese ON ${t}(diocese_id)`);
  }
  fillDiocese(db);
  migrateUsersRoles(db);
  // Função na paróquia (Pároco, Vigário, Diácono, Seminarista, Secretário(a), Agente, Administrador): contas antigas
  // recebem a função provável pelo perfil e pelo texto livre que existia antes
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'funcao'").get()) {
    db.exec("ALTER TABLE users ADD COLUMN funcao TEXT NOT NULL DEFAULT 'agente'");
    const D = require('./domain'), set = db.prepare('UPDATE users SET funcao = ? WHERE id = ?');
    for (const u of db.prepare('SELECT id, role, title FROM users').all()) set.run(D.guessFuncao(u.role, u.title), u.id);
  }
  // Login do Pároco de demonstração: @padre passa a ser @pe.valdecirliss (mesma conta, senha e histórico; só se o novo nome estiver livre)
  db.exec("UPDATE users SET username = 'pe.valdecirliss' WHERE username = 'padre' AND NOT EXISTS (SELECT 1 FROM users WHERE username = 'pe.valdecirliss')");
  // Clero e secretaria administram a paróquia: Diácono e Seminarista que tinham acesso só às comunidades marcadas
  // passam ao acesso de administração da paróquia (a paróquia vem da conta ou das comunidades que atendiam)
  db.exec(`UPDATE users SET role = 'paroco', parish_id = COALESCE(parish_id, (SELECT c.parish_id FROM user_communities uc JOIN communities c ON c.id = uc.community_id
             WHERE uc.user_id = users.id AND c.parish_id IS NOT NULL LIMIT 1)) WHERE role = 'agente' AND funcao IN ('diacono', 'seminarista')`);
  // Bispos: datas de nascimento e de ordenação (sacerdotal e episcopal); "since" é a data de posse
  for (const col of ['birth_date', 'priestly_ordination', 'episcopal_ordination'])
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('bishops') WHERE name = '${col}'`).get())
      db.exec(`ALTER TABLE bishops ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
  // Paróquia: WhatsApp da secretaria e endereço da matriz em campos separados (cidade e UF vêm da cidade da paróquia)
  for (const col of ['whatsapp', 'addr_street', 'addr_number', 'addr_district', 'addr_complement', 'addr_zip', 'addr_reference'])
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('parishes') WHERE name = '${col}'`).get())
      db.exec(`ALTER TABLE parishes ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
  // Festa do padroeiro (dia e mês, "MM-DD": repete todo ano) na paróquia; na comunidade, também o padroeiro
  if (!db.prepare("SELECT 1 FROM pragma_table_info('parishes') WHERE name = 'founded_at'").get())   // data de fundação (AAAA-MM-DD)
    db.exec("ALTER TABLE parishes ADD COLUMN founded_at TEXT NOT NULL DEFAULT ''");
  if (!db.prepare("SELECT 1 FROM pragma_table_info('parishes') WHERE name = 'patron_feast'").get())
    db.exec("ALTER TABLE parishes ADD COLUMN patron_feast TEXT NOT NULL DEFAULT ''");
  for (const col of ['patron', 'patron_feast'])
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('communities') WHERE name = '${col}'`).get())
      db.exec(`ALTER TABLE communities ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
  // Clero: data de ordenação (sacerdotal para pároco/vigário, diaconal para diácono; seminarista ainda não é ordenado)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('clergy') WHERE name = 'ordained_at'").get())
    db.exec("ALTER TABLE clergy ADD COLUMN ordained_at TEXT");
  // Bispo ligado a uma conta de acesso ao painel da diocese (criada ou associada pelo operador da plataforma)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('bishops') WHERE name = 'user_id'").get())
    db.exec('ALTER TABLE bishops ADD COLUMN user_id TEXT');
  // Endereço da cúria em campos separados (o campo "address" guarda o texto montado, para resumos)
  for (const col of ['addr_street', 'addr_number', 'addr_district', 'addr_complement', 'addr_city', 'addr_uf', 'addr_zip', 'addr_reference', 'whatsapp'])
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('dioceses') WHERE name = '${col}'`).get())
      db.exec(`ALTER TABLE dioceses ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
  // Sessões: último uso (saída por inatividade das contas de gestão)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'last_seen'").get())
    db.exec('ALTER TABLE sessions ADD COLUMN last_seen INTEGER');
  // Endereço e contato da pessoa (cidade e estado vêm da paróquia, não são gravados aqui)
  for (const col of ['addr_street', 'addr_number', 'addr_district', 'addr_complement', 'addr_zip', 'addr_reference', 'phone', 'email', 'gender', 'birth_date'])
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('users') WHERE name = '${col}'`).get())
      db.exec(`ALTER TABLE users ADD COLUMN ${col} TEXT NOT NULL DEFAULT ''`);
  // Inserções que não informam a função (contas criadas pela plataforma, carga inicial): o perfil define uma função coerente
  db.exec(`CREATE TRIGGER IF NOT EXISTS users_funcao_default AFTER INSERT ON users
    WHEN NEW.funcao = 'agente' AND NEW.role <> 'agente'
    BEGIN UPDATE users SET funcao = CASE NEW.role WHEN 'paroco' THEN 'paroco' ELSE 'admin' END WHERE id = NEW.id; END`);
  migrateVisitorDiacono(db);
  migrateRoleBispo(db);
  migrateClergySeminarista(db);
  // Bispo único (campo antigo "bishop") vira o primeiro item da lista de bispos
  for (const d of db.prepare("SELECT id, bishop FROM dioceses WHERE bishop <> '' AND id NOT IN (SELECT diocese_id FROM bishops)").all())
    db.prepare("INSERT INTO bishops (id, diocese_id, name, role) VALUES (?, ?, ?, 'diocesano')").run('b' + require('node:crypto').randomBytes(5).toString('hex'), d.id, d.bishop);
  // Coordenadas oficiais da cidade (IBGE): o mapa abre na cidade certa mesmo sem paróquia cadastrada
  for (const col of ['lat', 'lng'])
    if (!db.prepare(`SELECT 1 FROM pragma_table_info('cities') WHERE name = '${col}'`).get()) db.exec(`ALTER TABLE cities ADD COLUMN ${col} REAL`);
  const Mun = require('./municipios');
  const setCoord = db.prepare('UPDATE cities SET lat = ?, lng = ? WHERE id = ?');
  for (const c of db.prepare('SELECT id, name, uf FROM cities WHERE lat IS NULL').all()) {
    const m = Mun.find(c.name, c.uf);
    if (m) setCoord.run(m.lat, m.lng, c.id);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_diocese ON users(diocese_id)');
  /** Executa fn dentro de uma transação (rollback em caso de erro). */
  db.tx = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  return db;
}

module.exports = { open, isPgUrl, fillDiocese, firstDioceseId, DIOCESE_TABLES };

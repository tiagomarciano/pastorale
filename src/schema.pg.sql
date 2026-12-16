-- Esquema do Pastorale para PostgreSQL (Supabase). Gerado a partir do esquema SQLite final; idempotente (pode rodar de novo).
-- O servidor aplica este arquivo sozinho ao iniciar com DATABASE_URL. Datas ficam como texto (mesmo formato do SQLite).
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS communities (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  short TEXT NOT NULL,
  hex TEXT NOT NULL,
  rural BIGINT NOT NULL DEFAULT 0,
  path TEXT NOT NULL,
  sort BIGINT NOT NULL DEFAULT 0,
  parish_id TEXT,
  diocese_id TEXT,
  patron TEXT NOT NULL DEFAULT '',
  patron_feast TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('operador','admin','paroco','agente','bispo')),
  title TEXT NOT NULL,
  visitor_type TEXT NOT NULL CHECK (visitor_type IN ('agente','ministro','diacono','paroco')),
  password_hash TEXT NOT NULL,
  must_change_password BIGINT NOT NULL DEFAULT 0,
  active BIGINT NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  parish_id TEXT,
  totp_secret TEXT,
  totp_enabled BIGINT NOT NULL DEFAULT 0,
  totp_recovery TEXT NOT NULL DEFAULT '[]',
  totp_last_step BIGINT NOT NULL DEFAULT 0,
  diocese_id TEXT,
  funcao TEXT NOT NULL DEFAULT 'agente',
  addr_street TEXT NOT NULL DEFAULT '',
  addr_number TEXT NOT NULL DEFAULT '',
  addr_district TEXT NOT NULL DEFAULT '',
  addr_complement TEXT NOT NULL DEFAULT '',
  addr_zip TEXT NOT NULL DEFAULT '',
  addr_reference TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT '',
  birth_date TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS user_communities (
  user_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  PRIMARY KEY (user_id, community_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  last_seen BIGINT
);

CREATE TABLE IF NOT EXISTS assistidos (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  age BIGINT,
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL,
  community_id TEXT NOT NULL,
  conditions TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  created_at TEXT NOT NULL,
  active BIGINT NOT NULL DEFAULT 1,
  created_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  anonymized_at TEXT,
  archived_at TEXT,
  diocese_id TEXT
);

CREATE TABLE IF NOT EXISTS visits (
  id TEXT PRIMARY KEY,
  assistido_id TEXT NOT NULL,
  date TEXT NOT NULL,
  visitor_type TEXT NOT NULL CHECK (visitor_type IN ('agente','ministro','diacono','paroco')),
  services TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  by_label TEXT NOT NULL,
  agent_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  diocese_id TEXT
);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  assistido_id TEXT NOT NULL,
  date TEXT NOT NULL,
  by_label TEXT NOT NULL,
  note TEXT NOT NULL,
  resolved BIGINT NOT NULL DEFAULT 0,
  resolved_at TEXT,
  resolved_by TEXT,
  visit_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  diocese_id TEXT
);

CREATE TABLE IF NOT EXISTS consents (
  id TEXT PRIMARY KEY,
  assistido_id TEXT NOT NULL,
  granted_by TEXT NOT NULL CHECK (granted_by IN ('titular','responsavel')),
  responsible_name TEXT NOT NULL DEFAULT '',
  relationship TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL CHECK (method IN ('verbal','papel','mensagem')),
  date TEXT NOT NULL,
  purpose TEXT NOT NULL,
  recorded_by TEXT,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  revoked_at TEXT,
  revoked_by TEXT,
  revoke_reason TEXT NOT NULL DEFAULT '',
  diocese_id TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  user_id TEXT,
  user_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  label TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  parish_id TEXT,
  ip TEXT NOT NULL DEFAULT '',
  offline BIGINT NOT NULL DEFAULT 0,
  diocese_id TEXT
);

CREATE TABLE IF NOT EXISTS basemaps (
  parish_id TEXT PRIMARY KEY,
  bbox TEXT NOT NULL,
  data TEXT NOT NULL,
  features BIGINT NOT NULL,
  size BIGINT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  diocese_id TEXT
);

CREATE TABLE IF NOT EXISTS city_maps (
  city_id TEXT PRIMARY KEY,
  diocese_id TEXT,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','baixando','ok','erro')),
  bbox TEXT,
  data TEXT,
  features BIGINT NOT NULL DEFAULT 0,
  size BIGINT NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_ops (
  op_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  status BIGINT NOT NULL,
  response TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))
);

CREATE TABLE IF NOT EXISTS dioceses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  bishop TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa','suspensa','encerrada')),
  settings TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  addr_street TEXT NOT NULL DEFAULT '',
  addr_number TEXT NOT NULL DEFAULT '',
  addr_district TEXT NOT NULL DEFAULT '',
  addr_complement TEXT NOT NULL DEFAULT '',
  addr_city TEXT NOT NULL DEFAULT '',
  addr_uf TEXT NOT NULL DEFAULT '',
  addr_zip TEXT NOT NULL DEFAULT '',
  addr_reference TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS community_coordinators (
  id TEXT PRIMARY KEY,
  diocese_id TEXT NOT NULL,
  community_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  user_id TEXT,
  start_date TEXT NOT NULL,
  end_date TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))
);

CREATE TABLE IF NOT EXISTS bishops (
  id TEXT PRIMARY KEY,
  diocese_id TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('diocesano','coadjutor','auxiliar','administrador','emerito')),
  since TEXT NOT NULL DEFAULT '',
  sort BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  birth_date TEXT NOT NULL DEFAULT '',
  priestly_ordination TEXT NOT NULL DEFAULT '',
  episcopal_ordination TEXT NOT NULL DEFAULT '',
  user_id TEXT
);

CREATE TABLE IF NOT EXISTS cities (
  id TEXT PRIMARY KEY,
  diocese_id TEXT,
  name TEXT NOT NULL,
  uf TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  UNIQUE (diocese_id, name, uf)
);

CREATE TABLE IF NOT EXISTS parishes (
  id TEXT PRIMARY KEY,
  city_id TEXT NOT NULL,
  name TEXT NOT NULL,
  patron TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  diocese_id TEXT,
  whatsapp TEXT NOT NULL DEFAULT '',
  addr_street TEXT NOT NULL DEFAULT '',
  addr_number TEXT NOT NULL DEFAULT '',
  addr_district TEXT NOT NULL DEFAULT '',
  addr_complement TEXT NOT NULL DEFAULT '',
  addr_zip TEXT NOT NULL DEFAULT '',
  addr_reference TEXT NOT NULL DEFAULT '',
  founded_at TEXT NOT NULL DEFAULT '',
  patron_feast TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS ministries (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pastoral','servico','movimento')),
  audience TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  hex TEXT NOT NULL DEFAULT '#2563eb',
  coordinator_id TEXT,
  active BIGINT NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  parish_id TEXT,
  diocese_id TEXT
);

CREATE TABLE IF NOT EXISTS ministry_members (
  ministry_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  since TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')),
  PRIMARY KEY (ministry_id, user_id)
);

CREATE TABLE IF NOT EXISTS clergy (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('paroco','vigario','diacono','seminarista')),
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  since TEXT,
  notes TEXT NOT NULL DEFAULT '',
  user_id TEXT,
  active BIGINT NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')),
  parish_id TEXT,
  diocese_id TEXT,
  ordained_at TEXT
);

CREATE TABLE IF NOT EXISTS chapels (
  id TEXT PRIMARY KEY,
  parish_id TEXT NOT NULL,
  diocese_id TEXT,
  name TEXT NOT NULL,
  patron TEXT NOT NULL DEFAULT '',
  patron_feast TEXT,
  community_id TEXT,
  address TEXT NOT NULL DEFAULT '',
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  active BIGINT NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'))
);

-- Chaves estrangeiras (adiadas até o fim da transação: a cópia dos dados pode vir em qualquer ordem)
DO $$ BEGIN ALTER TABLE communities ADD CONSTRAINT fk_communities_parish_id FOREIGN KEY (parish_id) REFERENCES parishes(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE communities ADD CONSTRAINT fk_communities_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE users ADD CONSTRAINT fk_users_parish_id FOREIGN KEY (parish_id) REFERENCES parishes(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE users ADD CONSTRAINT fk_users_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE user_communities ADD CONSTRAINT fk_user_communities_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE user_communities ADD CONSTRAINT fk_user_communities_community_id FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE sessions ADD CONSTRAINT fk_sessions_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE assistidos ADD CONSTRAINT fk_assistidos_community_id FOREIGN KEY (community_id) REFERENCES communities(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE assistidos ADD CONSTRAINT fk_assistidos_created_by FOREIGN KEY (created_by) REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE assistidos ADD CONSTRAINT fk_assistidos_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE visits ADD CONSTRAINT fk_visits_assistido_id FOREIGN KEY (assistido_id) REFERENCES assistidos(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE visits ADD CONSTRAINT fk_visits_agent_id FOREIGN KEY (agent_id) REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE visits ADD CONSTRAINT fk_visits_created_by FOREIGN KEY (created_by) REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE visits ADD CONSTRAINT fk_visits_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE alerts ADD CONSTRAINT fk_alerts_assistido_id FOREIGN KEY (assistido_id) REFERENCES assistidos(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE alerts ADD CONSTRAINT fk_alerts_resolved_by FOREIGN KEY (resolved_by) REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE alerts ADD CONSTRAINT fk_alerts_visit_id FOREIGN KEY (visit_id) REFERENCES visits(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE alerts ADD CONSTRAINT fk_alerts_created_by FOREIGN KEY (created_by) REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE alerts ADD CONSTRAINT fk_alerts_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE consents ADD CONSTRAINT fk_consents_assistido_id FOREIGN KEY (assistido_id) REFERENCES assistidos(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE consents ADD CONSTRAINT fk_consents_recorded_by FOREIGN KEY (recorded_by) REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE consents ADD CONSTRAINT fk_consents_revoked_by FOREIGN KEY (revoked_by) REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE consents ADD CONSTRAINT fk_consents_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE audit_log ADD CONSTRAINT fk_audit_log_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE basemaps ADD CONSTRAINT fk_basemaps_parish_id FOREIGN KEY (parish_id) REFERENCES parishes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE basemaps ADD CONSTRAINT fk_basemaps_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE city_maps ADD CONSTRAINT fk_city_maps_city_id FOREIGN KEY (city_id) REFERENCES cities(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE city_maps ADD CONSTRAINT fk_city_maps_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE community_coordinators ADD CONSTRAINT fk_community_coordinators_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE community_coordinators ADD CONSTRAINT fk_community_coordinators_community_id FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE community_coordinators ADD CONSTRAINT fk_community_coordinators_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE bishops ADD CONSTRAINT fk_bishops_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE cities ADD CONSTRAINT fk_cities_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE parishes ADD CONSTRAINT fk_parishes_city_id FOREIGN KEY (city_id) REFERENCES cities(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE parishes ADD CONSTRAINT fk_parishes_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE ministries ADD CONSTRAINT fk_ministries_coordinator_id FOREIGN KEY (coordinator_id) REFERENCES users(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE ministries ADD CONSTRAINT fk_ministries_parish_id FOREIGN KEY (parish_id) REFERENCES parishes(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE ministries ADD CONSTRAINT fk_ministries_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE ministry_members ADD CONSTRAINT fk_ministry_members_ministry_id FOREIGN KEY (ministry_id) REFERENCES ministries(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE ministry_members ADD CONSTRAINT fk_ministry_members_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE clergy ADD CONSTRAINT fk_clergy_user_id FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE clergy ADD CONSTRAINT fk_clergy_parish_id FOREIGN KEY (parish_id) REFERENCES parishes(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE clergy ADD CONSTRAINT fk_clergy_diocese_id FOREIGN KEY (diocese_id) REFERENCES dioceses(id) DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE chapels ADD CONSTRAINT fk_chapels_parish_id FOREIGN KEY (parish_id) REFERENCES parishes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE chapels ADD CONSTRAINT fk_chapels_community_id FOREIGN KEY (community_id) REFERENCES communities(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Ordem de gravação (no SQLite é o rowid): desempata visitas e pedidos registrados no mesmo segundo
ALTER TABLE visits ADD COLUMN IF NOT EXISTS _seq BIGSERIAL;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS _seq BIGSERIAL;

CREATE INDEX IF NOT EXISTS idx_assistidos_comm ON assistidos(community_id, active);
CREATE INDEX IF NOT EXISTS idx_visits_assistido ON visits(assistido_id, date);
CREATE INDEX IF NOT EXISTS idx_alerts_open ON alerts(resolved, assistido_id);
CREATE INDEX IF NOT EXISTS idx_consents_assistido ON consents(assistido_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);
CREATE INDEX IF NOT EXISTS ix_coord_community ON community_coordinators (community_id, start_date);
CREATE INDEX IF NOT EXISTS idx_chapels_parish ON chapels(parish_id);
CREATE INDEX IF NOT EXISTS idx_bishops_diocese ON bishops(diocese_id);
CREATE INDEX IF NOT EXISTS idx_cities_diocese ON cities(diocese_id);
CREATE INDEX IF NOT EXISTS idx_city_maps_diocese ON city_maps(diocese_id);
CREATE INDEX IF NOT EXISTS idx_parishes_diocese ON parishes(diocese_id);
CREATE INDEX IF NOT EXISTS idx_communities_diocese ON communities(diocese_id);
CREATE INDEX IF NOT EXISTS idx_community_coordinators_diocese ON community_coordinators(diocese_id);
CREATE INDEX IF NOT EXISTS idx_ministries_diocese ON ministries(diocese_id);
CREATE INDEX IF NOT EXISTS idx_clergy_diocese ON clergy(diocese_id);
CREATE INDEX IF NOT EXISTS idx_basemaps_diocese ON basemaps(diocese_id);
CREATE INDEX IF NOT EXISTS idx_users_diocese ON users(diocese_id);
CREATE INDEX IF NOT EXISTS idx_assistidos_diocese ON assistidos(diocese_id);
CREATE INDEX IF NOT EXISTS idx_visits_diocese ON visits(diocese_id);
CREATE INDEX IF NOT EXISTS idx_alerts_diocese ON alerts(diocese_id);
CREATE INDEX IF NOT EXISTS idx_consents_diocese ON consents(diocese_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_diocese ON audit_log(diocese_id);

-- Contas criadas sem função (plataforma, carga inicial): a função segue o perfil
CREATE OR REPLACE FUNCTION users_funcao_default() RETURNS trigger AS $$
BEGIN
  IF NEW.funcao = 'agente' AND NEW.role <> 'agente' THEN
    NEW.funcao := CASE NEW.role WHEN 'paroco' THEN 'paroco' ELSE 'admin' END;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS users_funcao_default ON users;
CREATE TRIGGER users_funcao_default BEFORE INSERT ON users FOR EACH ROW EXECUTE FUNCTION users_funcao_default();

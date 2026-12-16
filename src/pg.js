'use strict';
/**
 * Banco PostgreSQL (Supabase) com a mesma interface do SQLite usada pelo servidor:
 *   db.prepare(sql).get(...)/all(...)/run(...), db.exec(sql), db.tx(fn), db.close()
 * As consultas vão para uma linha de execução auxiliar (src/pg-worker.js) e o servidor espera a resposta
 * de forma síncrona. Assim as rotas não mudam: o mesmo código roda no SQLite (local) e no Postgres (Vercel).
 * O SQL escrito para o SQLite é traduzido aqui (parâmetros "?", datas de agora, INSERT OR IGNORE…).
 */
const path = require('node:path');
const { Worker, MessageChannel, receiveMessageOnPort } = require('node:worker_threads');
// O driver é carregado na linha auxiliar (pg-worker.js); esta referência faz a Vercel incluí-lo no pacote da função
/* istanbul ignore next */ const includeDriverInBundle = () => require('pg');   // eslint-disable-line no-unused-vars

const NOW = "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')";
const TODAY = "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')";
const TIMEOUT_MS = Number(process.env.PG_QUERY_TIMEOUT_MS || 30000);

/** Troca "?" por $1, $2… (fora de textos entre aspas). */
function numberParams(sql) {
  let out = '', n = 0, q = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (q) { out += ch; if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; out += ch; continue; }
    out += ch === '?' ? `$${++n}` : ch;
  }
  return out;
}

const cache = new Map();
/** SQL do SQLite → SQL do Postgres. */
function translate(sql) {
  let t = cache.get(sql);
  if (t !== undefined) return t;
  t = sql.trim();
  if (/^PRAGMA\b/i.test(t)) t = '';                                   // ajustes do SQLite: não se aplicam
  else {
    t = t.replace(/^BEGIN\s+(IMMEDIATE|DEFERRED|EXCLUSIVE)\b/i, 'BEGIN');
    t = t.replace(/datetime\(\s*'now'\s*\)/gi, NOW).replace(/date\(\s*'now'\s*\)/gi, TODAY).replace(/\bCURRENT_TIMESTAMP\b/g, NOW);
    t = t.replace(/\bIFNULL\s*\(/gi, 'COALESCE(');
    // empate na mesma data/segundo: a mais recente gravada primeiro (no SQLite, a ordem do rowid)
    t = t.replace(/(FROM visits\b[\s\S]*ORDER BY date DESC, created_at DESC)/, '$1, _seq DESC')
         .replace(/(FROM alerts al\b[\s\S]*ORDER BY al\.(date|resolved_at) DESC)/, '$1, al._seq DESC');
    if (/^INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(t)) t = t.replace(/^INSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO') + ' ON CONFLICT DO NOTHING';
    t = t.replace(/\bAS\s+([a-z]+[A-Z]\w*)/g, 'AS "$1"');           // apelidos camelCase: o Postgres deixaria em minúsculas
    t = numberParams(t);
  }
  cache.set(sql, t);
  return t;
}

/** Valores enviados ao Postgres: undefined vira NULL; verdadeiro/falso viram 1/0 (as colunas são números, como no SQLite). */
const param = v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);

function open(url, { schema = true } = {}) {
  const signal = new SharedArrayBuffer(4);
  const flag = new Int32Array(signal);
  const { port1, port2 } = new MessageChannel();
  const local = /localhost|127\.0\.0\.1|@\/|host=\/|\?host=/.test(url) || /sslmode=disable/.test(url);
  // TLS com verificação do certificado. O Supabase assina com a própria autoridade: informe o certificado dela
  // (Supabase › Database Settings › SSL Configuration › Download certificate) em PG_SSL_CA, com o conteúdo do arquivo.
  const ca = process.env.PG_SSL_CA ? process.env.PG_SSL_CA.replace(/\\n/g, '\n') : undefined;
  // com PG_SSL_CA, vale tanto o certificado do Supabase quanto as autoridades públicas (o pooler pode usar qualquer um dos dois)
  const ssl = local ? false : { rejectUnauthorized: true, ...(ca ? { ca: [...require('node:tls').rootCertificates, ca] } : {}) };
  // "sslmode" no endereço substituiria a configuração acima no driver; o TLS continua obrigatório pela opção "ssl"
  if (!local) try { const u = new URL(url); for (const k of ['sslmode', 'supa', 'pgbouncer']) u.searchParams.delete(k); url = u.toString(); } catch { /* outro formato */ }
  const worker = new Worker(path.join(__dirname, 'pg-worker.js'), { workerData: { url, ssl, signal, port: port2 }, transferList: [port2] });
  worker.unref();

  function call(sql, params = [], raw = false) {
    const text = raw ? sql : translate(sql);
    if (!text) return { rows: [], rowCount: 0 };
    Atomics.store(flag, 0, 0);
    worker.postMessage({ sql: text, params: params.map(param) });
    if (Atomics.wait(flag, 0, 0, TIMEOUT_MS) === 'timed-out') throw new Error(`Banco de dados sem resposta em ${TIMEOUT_MS / 1000}s.`);
    const msg = receiveMessageOnPort(port1)?.message;
    if (!msg) throw new Error('Banco de dados: resposta perdida.');
    if (msg.error) {
      const e = new Error(msg.error.message);
      e.code = msg.error.code === '23505' ? 'SQLITE_CONSTRAINT_UNIQUE' : msg.error.code;   // mesmo código que o SQLite usa
      e.pgCode = msg.error.code; e.detail = msg.error.detail; e.sql = text;
      throw e;
    }
    return msg;
  }

  let depth = 0;
  const db = {
    dialect: 'pg',
    prepare(sql) {
      return {
        get: (...p) => call(sql, p).rows[0],
        all: (...p) => call(sql, p).rows,
        run: (...p) => ({ changes: call(sql, p).rowCount })
      };
    },
    exec(sql) { call(sql); },
    /** Transação: a mesma conexão faz tudo; erro desfaz. Transações aninhadas viram pontos de salvamento. */
    tx(fn) {
      const sp = `sp${depth}`;
      call(depth ? `SAVEPOINT ${sp}` : 'BEGIN');
      depth++;
      try { const r = fn(); depth--; call(depth ? `RELEASE SAVEPOINT ${sp}` : 'COMMIT'); return r; }
      catch (e) { depth--; try { call(depth ? `ROLLBACK TO SAVEPOINT ${sp}` : 'ROLLBACK'); } catch { /* conexão caiu */ } throw e; }
    },
    close() { worker.terminate(); }
  };
  db.execRaw = sql => { call(sql, [], true); };
  if (schema) db.execRaw(require('node:fs').readFileSync(path.join(__dirname, 'schema.pg.sql'), 'utf8'));
  return db;
}

module.exports = { open, translate };

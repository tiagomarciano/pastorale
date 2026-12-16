'use strict';
/**
 * Linha de execução auxiliar do banco Postgres: guarda UMA conexão e executa as consultas que o servidor pede.
 * O servidor espera a resposta de forma síncrona (Atomics.wait), por isso o código de rotas continua igual ao do SQLite.
 */
const { workerData, parentPort } = require('node:worker_threads');
const { Client, types } = require('pg');

types.setTypeParser(20, v => (v === null ? null : Number(v)));     // bigint → número (contagens, datas em ms)
types.setTypeParser(16, v => (v === null ? null : v === 't' ? 1 : 0));   // verdadeiro/falso → 1/0, como no SQLite
types.setTypeParser(1700, v => (v === null ? null : Number(v)));   // numeric (SUM) → número

const { url, ssl, signal, port } = workerData;
const flag = new Int32Array(signal);
let client = null;

async function conn() {
  if (client) return client;
  const c = new Client({ connectionString: url, ssl, application_name: 'pastorale' });
  c.on('error', () => { if (client === c) client = null; });   // conexão caiu: a próxima consulta reconecta
  await c.connect();
  client = c;
  return c;
}

function reply(msg) {
  port.postMessage(msg);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
}

parentPort.on('message', async ({ sql, params }) => {
  try {
    const c = await conn();
    const r = await c.query(sql, params);
    const last = Array.isArray(r) ? r[r.length - 1] : r;   // vários comandos num texto só (esquema)
    reply({ rows: last?.rows || [], rowCount: last?.rowCount ?? 0 });
  } catch (e) {
    if (client && /terminat|ECONNRESET|Connection terminated/i.test(String(e?.message))) client = null;
    reply({ error: { message: e?.message || String(e), code: e?.code || '', detail: e?.detail || '', constraint: e?.constraint || '' } });
  }
});

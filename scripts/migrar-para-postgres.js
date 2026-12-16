#!/usr/bin/env node
'use strict';
/**
 * Copia TODOS os dados do banco SQLite (o arquivo data/pastoral.db do computador onde o sistema roda hoje)
 * para o banco Postgres do Supabase. O arquivo original não é alterado: o script trabalha numa cópia.
 *
 * Uso (na pasta do projeto):
 *   DATABASE_URL="postgresql://…"  node scripts/migrar-para-postgres.js  [caminho/do/pastoral.db]  [--substituir]
 *
 * - O banco de destino precisa estar vazio (o script recusa se já houver dados, para não misturar).
 * - Tudo acontece numa transação só: se algo falhar no meio, nada fica gravado no Supabase.
 * - No fim, compara a quantidade de linhas de cada tabela nos dois bancos.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* sem .env */ }
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const src = path.resolve(process.argv.slice(2).find(a => !a.startsWith('--')) || process.env.DB_FILE || path.join(__dirname, '..', 'data', 'pastoral.db'));
if (!url || !/^postgres(ql)?:\/\//i.test(url)) { console.error('Informe o endereço do Supabase em DATABASE_URL (postgresql://…).'); process.exit(1); }
if (!fs.existsSync(src)) { console.error(`Banco SQLite não encontrado: ${src}`); process.exit(1); }

// Trabalha numa cópia: abrir o banco atualiza a estrutura dele para a versão atual (as mesmas atualizações do servidor)
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pastorale-')), 'copia.db');
fs.copyFileSync(src, tmp);
for (const ext of ['-wal', '-shm']) if (fs.existsSync(src + ext)) fs.copyFileSync(src + ext, tmp + ext);

const { open: openSqlite } = require('../src/db');
const pg = require('../src/pg');
const sqlite = openSqlite(tmp);
const dest = pg.open(url);   // cria as tabelas no Supabase, se ainda não existirem

const tables = dest.prepare(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`).all().map(r => r.t);
const srcTables = new Set(sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));

// O destino precisa estar vazio. Se o servidor já foi iniciado no Supabase, ele criou a estrutura inicial
// (diocese, cidade, paróquia de exemplo, administrador): nesse caso é preciso confirmar com --substituir,
// e tudo o que estiver lá é trocado pelos dados do banco antigo. Com assistidos ou visitas lá, nunca substitui.
const has = t => tables.includes(t) && !!dest.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get();
const withPeople = ['assistidos', 'visits'].filter(has);
if (withPeople.length) {
  console.error(`O banco do Supabase já tem ${withPeople.join(' e ')}. Use um banco vazio para não misturar nem apagar registros.`);
  process.exit(1);
}
const withAny = tables.filter(t => t !== 'meta' && has(t));
if (withAny.length && !process.argv.includes('--substituir')) {
  console.error(`O banco do Supabase já tem dados (${withAny.join(', ')}), provavelmente criados ao iniciar o servidor.\n` +
    'Se não há nada lá que você queira guardar, rode de novo com --substituir para trocar tudo pelos dados do banco antigo.');
  process.exit(1);
}

const report = [];
dest.tx(() => {
  dest.exec(`TRUNCATE ${tables.join(', ')} CASCADE`);   // tira a diocese/contas iniciais criadas pelo servidor
  for (const t of tables) {
    if (!srcTables.has(t)) { report.push([t, 0, 0]); continue; }
    const cols = dest.prepare(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ? ORDER BY ordinal_position`).all(t).map(r => r.c);
    const srcCols = new Set(sqlite.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map(r => r.name));
    const use = cols.filter(c => srcCols.has(c));   // colunas só do Postgres (_seq) se preenchem sozinhas, na ordem copiada
    const rows = sqlite.prepare(`SELECT ${use.map(c => `"${c}"`).join(', ')} FROM ${t} ORDER BY rowid`).all();   // ordem de gravação
    const per = Math.max(1, Math.floor(1000 / use.length));
    for (let i = 0; i < rows.length; i += per) {
      const chunk = rows.slice(i, i + per);
      const values = chunk.map(() => `(${use.map(() => '?').join(', ')})`).join(', ');
      dest.prepare(`INSERT INTO ${t} (${use.map(c => `"${c}"`).join(', ')}) VALUES ${values}`).run(...chunk.flatMap(r => use.map(c => r[c])));
    }
    report.push([t, rows.length, dest.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]);
  }
  const bad = report.filter(([, a, b]) => a !== b);
  if (bad.length) throw new Error(`Contagem diferente em: ${bad.map(([t, a, b]) => `${t} (${a} → ${b})`).join(', ')}`);
});

console.log('\nTabela                     SQLite   Supabase');
for (const [t, a, b] of report) console.log(`${t.padEnd(26)} ${String(a).padStart(6)}   ${String(b).padStart(8)}`);
console.log('\n✓ Dados copiados para o Supabase. O arquivo original não foi alterado:', src);
sqlite.close(); dest.close();
fs.rmSync(path.dirname(tmp), { recursive: true, force: true });

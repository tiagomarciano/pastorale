#!/usr/bin/env node
'use strict';
/**
 * Copia TODOS os dados para o banco Postgres do Supabase. A origem pode ser:
 *   - o banco do servidor (arquivo data/pastoral.db do computador onde o sistema roda), ou
 *   - o arquivo de backup exportado da PRÉVIA publicada (botão "Exportar dados", arquivo .json protegido por senha).
 * O arquivo de origem não é alterado: o script trabalha numa cópia.
 *
 * Uso (na pasta do projeto):
 *   DATABASE_URL="postgresql://…"  node scripts/migrar-para-postgres.js  [pastoral.db | backup.json]  [--substituir]
 * Para o backup da prévia, a senha do arquivo é pedida na tela (ou vem de SENHA_BACKUP).
 *
 * - O banco de destino precisa estar vazio (o script recusa se já houver dados, para não misturar).
 * - Tudo acontece numa transação só: se algo falhar no meio, nada fica gravado no Supabase.
 * - No fim, compara a quantidade de linhas de cada tabela nos dois bancos.
 * - Contas que ainda entram com as senhas de exemplo da demonstração (1234, 12345) recebem uma senha provisória nova,
 *   mostrada só no terminal, com troca obrigatória no primeiro acesso: na internet, qualquer um tentaria essas senhas.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* sem .env */ }
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const src = path.resolve(process.argv.slice(2).find(a => !a.startsWith('--')) || process.env.DB_FILE || path.join(__dirname, '..', 'data', 'pastoral.db'));
if (!url || !/^postgres(ql)?:\/\//i.test(url)) { console.error('Informe o endereço do Supabase em DATABASE_URL (postgresql://…).'); process.exit(1); }
if (!fs.existsSync(src)) { console.error(`Arquivo não encontrado: ${src}`); process.exit(1); }

/** Senha digitada sem aparecer na tela. */
function askHidden(question) {
  return new Promise(resolve => {
    const rl = require('node:readline').createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = s => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, v => { rl.close(); process.stdout.write('\n'); resolve(v); });
  });
}

/** Backup da prévia (.json): devolve os bytes do banco SQLite que estão dentro dele (decifrando com a senha, se protegido). */
async function bytesFromPreviewBackup(file) {
  let f; try { f = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('O arquivo .json não é um backup do Pastorale.'); }
  if (!f || f.tipo !== 'backup-da-previa') throw new Error('O arquivo .json não é um backup da prévia do Pastorale.');
  let banco = f.banco;
  if (f.cifrado) {   // AES-GCM 256, chave PBKDF2-SHA256 (o mesmo formato que a prévia grava)
    const password = process.env.SENHA_BACKUP || await askHidden('Senha do arquivo de backup: ');
    const { subtle } = globalThis.crypto, b = s => Buffer.from(s, 'base64');
    try {
      const base = await subtle.importKey('raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveKey']);
      const key = await subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: b(f.kdf.salt), iterations: f.kdf.iter }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      banco = JSON.parse(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv: b(f.iv) }, key, b(f.dados)))).banco;
    } catch { throw new Error('Senha do arquivo incorreta (ou arquivo danificado).'); }
  }
  const bytes = Buffer.from(String(banco || ''), 'base64');
  if (bytes.subarray(0, 15).toString() !== 'SQLite format 3') throw new Error('O backup não contém um banco de dados válido.');
  console.log(`Backup da prévia exportado em ${f.exportadoEm || '(data desconhecida)'}.`);
  return bytes;
}

(async () => {
// Trabalha numa cópia: abrir o banco atualiza a estrutura dele para a versão atual (as mesmas atualizações do servidor)
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pastorale-')), 'copia.db');
const fromPreview = /\.json$/i.test(src);
if (fromPreview) fs.writeFileSync(tmp, await bytesFromPreviewBackup(src));
else {
  fs.copyFileSync(src, tmp);
  for (const ext of ['-wal', '-shm']) if (fs.existsSync(src + ext)) fs.copyFileSync(src + ext, tmp + ext);
}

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

const report = [], disabled = [];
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
  const Auth = require('../src/auth');
  // Backup da prévia: as senhas foram calculadas pelo navegador (formato da prévia). Ficam marcadas como "previa$…";
  // cada pessoa entra com a mesma senha de sempre e o servidor regrava em scrypt no primeiro login.
  if (fromPreview) dest.exec("UPDATE users SET password_hash = 'previa$' || substr(password_hash, 8) WHERE password_hash LIKE 'scrypt$%'");
  // Senhas de exemplo da demonstração (1234, 12345) não podem valer na internet: cada conta assim recebe uma senha
  // provisória nova e sorteada (mostrada só aqui, no terminal de quem roda o script), com troca obrigatória no 1º acesso
  const weak = [...new Set(['1234', '12345', process.env.DEMO_PASSWORD].filter(Boolean))];
  const crypto = require('node:crypto');
  for (const u of dest.prepare('SELECT id, username, name, active, password_hash FROM users').all())
    if (weak.some(pw => { try { return Auth.verifyPassword(pw, u.password_hash); } catch { return false; } })) {
      const temp = `Pst-${crypto.randomBytes(6).toString('base64url')}-${crypto.randomInt(10, 99)}`;
      dest.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(Auth.hashPassword(temp), u.id);
      dest.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
      disabled.push({ username: u.username, name: u.name, active: !!u.active, temp });
    }
});

console.log('\nTabela                     SQLite   Supabase');
for (const [t, a, b] of report) console.log(`${t.padEnd(26)} ${String(a).padStart(6)}   ${String(b).padStart(8)}`);
console.log('\n✓ Dados copiados para o Supabase. O arquivo original não foi alterado:', src);
if (disabled.length) {
  console.log('\n⚠ Estas contas usavam a senha de exemplo da demonstração (1234 ou 12345). Na internet isso não é seguro,');
  console.log('  então cada uma recebeu uma SENHA PROVISÓRIA nova (troca obrigatória no primeiro acesso). Anote e entregue a cada pessoa:\n');
  for (const u of disabled) console.log(`  @${u.username.padEnd(20)} ${u.temp}   ${u.name}${u.active ? '' : ' (conta desativada)'}`);
  console.log('\n  Estas senhas não ficam gravadas em lugar nenhum além do banco (em forma protegida). Contas que eram só de exemplo');
  console.log('  (maria, joao, lucia…) podem ser desativadas em Usuários.');
}
sqlite.close(); dest.close();
fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
})().catch(e => { console.error('Erro:', e.message); process.exit(1); });

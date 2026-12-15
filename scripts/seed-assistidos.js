'use strict';
/**
 * Injeta assistidos de teste (15 pessoas fictícias, com ~6 meses de visitas e 2 alertas)
 * no banco configurado, sem apagar nada do que já existe.
 *
 *   npm run seed                      insere os assistidos de teste
 *   npm run seed -- --com-usuarios    também cria padre, maria, joao e lucia (senha DEMO_PASSWORD, padrão 1234)
 *   npm run seed -- --remover         remove os assistidos de teste (e suas visitas e alertas)
 *
 * Pode rodar com o servidor ligado. Usa DB_FILE do .env (padrão: data/pastoral.db).
 */
const path = require('node:path');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* sem .env */ }
const { open } = require('../src/db');
const { seedBase, seedDemoUsers, insertDemoAssistidos, removeDemoAssistidos } = require('../src/seed');

const args = new Set(process.argv.slice(2));
const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'pastoral.db');
const db = open(DB_FILE);
console.log(`Banco: ${path.resolve(DB_FILE)}`);

if (args.has('--remover')) {
  const n = db.tx(() => removeDemoAssistidos(db));
  console.log(`Removidos ${n} assistido(s) de teste, com as visitas e alertas deles.`);
} else {
  const r = db.tx(() => {
    // garante comunidades e o administrador (não altera nada que já exista)
    seedBase(db, { adminUsername: (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase(), adminPassword: process.env.ADMIN_PASSWORD || '12345' });
    if (args.has('--com-usuarios')) seedDemoUsers(db, process.env.DEMO_PASSWORD || '1234');
    return insertDemoAssistidos(db);
  });
  console.log(`Inseridos: ${r.assistidos} assistidos, ${r.visitas} visitas, ${r.alertas} alertas de Unção.` +
              (r.pulados ? ` (${r.pulados} já existiam e foram mantidos.)` : ''));
  if (args.has('--com-usuarios')) console.log(`Usuários de teste: padre, maria, joao, lucia — senha ${process.env.DEMO_PASSWORD || '1234'} (os que já existiam não foram alterados).`);
  console.log('Para remover depois: npm run seed -- --remover');
}

// resumo por comunidade
const rows = db.prepare(`SELECT c.short, COUNT(a.id) AS n FROM communities c LEFT JOIN assistidos a ON a.community_id = c.id AND a.active = 1
                         GROUP BY c.id ORDER BY c.sort`).all();
console.log('Assistidos ativos por comunidade:');
rows.forEach(r => console.log(`  ${String(r.n).padStart(3)}  ${r.short}`));
db.close();

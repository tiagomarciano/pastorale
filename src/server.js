'use strict';
const path = require('node:path');
const { open } = require('./db');
const { createApp } = require('./app');

// Carrega .env se existir (Node ≥ 20.12)
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* sem .env */ }

const PORT = Number(process.env.PORT || 3000);
const DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'pastoral.db');
const DEMO = process.env.DEMO_MODE === '1';
const Auth = require('./auth');
if (DEMO && process.env.NODE_ENV === 'production') {
  console.error('Recusado: DEMO_MODE=1 com NODE_ENV=production. O modo demonstração permite trocar de perfil sem senha.');
  process.exit(1);
}
if (DEMO) console.warn('\n  ⚠ MODO DEMONSTRAÇÃO LIGADO: troca de perfil sem senha e dados fictícios. Não use com dados reais.\n');
// Fora do modo demonstração não existe senha padrão conhecida: sem ADMIN_PASSWORD/PLATFORM_PASSWORD (ou com uma senha fraca),
// a senha inicial é sorteada e mostrada no terminal só quando a conta é criada (troca obrigatória no primeiro acesso).
const strongOrRandom = (v, user) => (v && !Auth.passwordError(v, { username: user })) ? v : require('node:crypto').randomBytes(9).toString('base64url');
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'admin.cm').trim().toLowerCase();
const ADMIN_PASSWORD = DEMO ? (process.env.ADMIN_PASSWORD || '12345') : strongOrRandom(process.env.ADMIN_PASSWORD, ADMIN_USERNAME);
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || '1234';
const PLATFORM_USERNAME = (process.env.PLATFORM_USERNAME || 'operador').trim().toLowerCase();
const PLATFORM_PASSWORD = DEMO ? (process.env.PLATFORM_PASSWORD || '12345') : strongOrRandom(process.env.PLATFORM_PASSWORD, PLATFORM_USERNAME);

const db = open(DB_FILE);
const app = createApp({ db, demo: DEMO, adminUsername: ADMIN_USERNAME, adminPassword: ADMIN_PASSWORD, demoPassword: DEMO_PASSWORD, platformUsername: PLATFORM_USERNAME, platformPassword: PLATFORM_PASSWORD,
  cityMaps: process.env.CITY_MAPS !== '0', announceCredentials: true });   // baixa o mapa de cada cidade cadastrada

const server = app.listen(PORT, () => {
  console.log(`Pastorale — http://localhost:${PORT}  (banco: ${DB_FILE}${DEMO ? ', modo demonstração' : ''})`);
});
const stop = () => server.close(() => { db.close(); process.exit(0); });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

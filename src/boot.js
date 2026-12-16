'use strict';
/**
 * Monta o servidor a partir das variáveis de ambiente. Usado pelo servidor normal (src/server.js)
 * e pela função da Vercel (api/index.js).
 */
const path = require('node:path');
const { open } = require('./db');
const { createApp } = require('./app');
const Auth = require('./auth');

function boot({ serverless = false } = {}) {
  try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* sem .env */ }
  // Banco: DATABASE_URL (ou POSTGRES_URL, criado pela integração Supabase × Vercel) usa o Postgres; senão, o arquivo SQLite
  const DB_FILE = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.DB_FILE || path.join(__dirname, '..', 'data', 'pastoral.db');
  if (serverless && !/^postgres/i.test(DB_FILE)) throw new Error('Na Vercel o banco precisa ser o Postgres: configure DATABASE_URL (ou ligue a integração do Supabase).');
  const DEMO = process.env.DEMO_MODE === '1';
  if (DEMO && process.env.NODE_ENV === 'production' && !serverless) {
    console.error('Recusado: DEMO_MODE=1 com NODE_ENV=production. O modo demonstração permite trocar de perfil sem senha.');
    process.exit(1);
  }
  if (DEMO && serverless && process.env.VERCEL_ENV === 'production') throw new Error('Recusado: DEMO_MODE=1 no ambiente de produção da Vercel.');
  if (DEMO) console.warn('\n  ⚠ MODO DEMONSTRAÇÃO LIGADO: troca de perfil sem senha e dados fictícios. Não use com dados reais.\n');
  // Fora do modo demonstração não existe senha padrão conhecida: sem ADMIN_PASSWORD/PLATFORM_PASSWORD (ou com uma senha fraca),
  // a senha inicial é sorteada e mostrada no registro do servidor só quando a conta é criada (troca obrigatória no primeiro acesso).
  const strongOrRandom = (v, user) => (v && !Auth.passwordError(v, { username: user })) ? v : require('node:crypto').randomBytes(9).toString('base64url');
  const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'admin.cm').trim().toLowerCase();
  const PLATFORM_USERNAME = (process.env.PLATFORM_USERNAME || 'operador').trim().toLowerCase();
  const given = (v, user) => !!v && !Auth.passwordError(v, { username: user });
  const db = open(DB_FILE);
  const app = createApp({
    db, demo: DEMO,
    adminUsername: ADMIN_USERNAME, adminPassword: DEMO ? (process.env.ADMIN_PASSWORD || '12345') : strongOrRandom(process.env.ADMIN_PASSWORD, ADMIN_USERNAME),
    demoPassword: process.env.DEMO_PASSWORD || '1234',
    platformUsername: PLATFORM_USERNAME, platformPassword: DEMO ? (process.env.PLATFORM_PASSWORD || '12345') : strongOrRandom(process.env.PLATFORM_PASSWORD, PLATFORM_USERNAME),
    // Sem servidor contínuo, o download do mapa de cada cidade (minutos) e a rotina diária não rodam em segundo plano:
    // a retenção vem do agendador da Vercel (/api/cron/retencao) e o mapa usa as camadas online
    cityMaps: serverless ? process.env.CITY_MAPS === '1' : process.env.CITY_MAPS !== '0',
    retentionJob: !serverless,
    // senha sorteada aparece no registro do servidor (só ao criar a conta); senha vinda do ambiente não é repetida no registro
    announceCredentials: DEMO || !given(process.env.ADMIN_PASSWORD, ADMIN_USERNAME) || !given(process.env.PLATFORM_PASSWORD, PLATFORM_USERNAME)
  });
  return { app, db, DB_FILE, DEMO };
}

module.exports = { boot };

'use strict';
/**
 * Autenticação por usuário + senha e token de sessão opaco.
 * - Senha guardada com scrypt + sal.
 * - Token aleatório de 32 bytes; no banco fica só o SHA-256 dele.
 * - Bloqueio após tentativas erradas (por usuário + IP), em memória.
 *
 * Papéis:
 *   admin  — acesso total, inclusive criar/editar outros administradores
 *   paroco — vê toda a paróquia, recebe alertas, gerencia agentes
 *   agente — vê só as comunidades atribuídas
 */
const crypto = require('node:crypto');

const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);              // agentes (trabalho de campo, inclusive sem internet)
const SESSION_DAYS_GESTAO = Number(process.env.SESSION_DAYS_GESTAO || 7);  // administrador, gestão da paróquia e operador
const IDLE_HOURS_GESTAO = Number(process.env.IDLE_HOURS_GESTAO || 24);     // gestão: sai sozinho após esse tempo sem uso
const MAX_FAILS = 5, LOCK_MS = 5 * 60 * 1000;                              // por usuário + IP
const IP_MAX_FAILS = 30, IP_WINDOW_MS = 15 * 60 * 1000;                    // por IP (várias contas testadas do mesmo lugar)
const MAP_CAP = 10000;                                                     // teto de memória do limitador
const PASSWORD_MIN = 8, PASSWORD_MAX = 72;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
// Senhas trazidas da PRÉVIA publicada (o navegador não tem scrypt): SHA-256 repetido 1001 vezes sobre senha + sal.
// O script de cópia marca essas senhas como "previa$…"; no primeiro login certo, o servidor regrava em scrypt.
function previewKdf(password, salt) {
  let h = crypto.createHash('sha256').update(Buffer.concat([Buffer.from(String(password), 'utf8'), salt])).digest();
  for (let i = 0; i < 1000; i++) h = crypto.createHash('sha256').update(h).digest();
  return h.subarray(0, 32);
}
function verifyPassword(password, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (!saltHex || !hashHex || !['scrypt', 'previa'].includes(alg)) return false;
  const salt = Buffer.from(saltHex, 'hex'), want = Buffer.from(hashHex, 'hex');
  const hash = alg === 'scrypt' ? crypto.scryptSync(String(password), salt, 32) : previewKdf(password, salt);
  return hash.length === want.length && crypto.timingSafeEqual(hash, want);
}
/** Senha guardada num formato mais fraco que o atual (veio da prévia): deve ser regravada após um login certo. */
const needsRehash = stored => !String(stored).startsWith('scrypt$');
// Senhas óbvias recusadas (além de repetições, sequências e o próprio login)
const COMMON = new Set(['12345678', '123456789', '1234567890', '87654321', 'senha123', 'senha1234', 'senha12345', 'password', 'password1', 'qwertyui',
  'qwerty123', 'abcd1234', 'abc12345', '11223344', '12341234', 'mudar123', 'trocar123', 'admin123', 'paroquia', 'pastoral', 'pastoral123', 'igreja123',
  'jesus123', 'deusefiel', 'iloveyou', 'brasil123', 'abcdefgh', 'asdfghjk']);
const isSequence = s => { if (s.length < 4) return false; const d = s.charCodeAt(1) - s.charCodeAt(0);
  return Math.abs(d) === 1 && [...s].every((c, i) => i === 0 || s.charCodeAt(i) - s.charCodeAt(i - 1) === d); };
const passwordError = (p, { username = '' } = {}) => {
  const s = String(p ?? '');
  if (s.length < PASSWORD_MIN) return `A senha deve ter pelo menos ${PASSWORD_MIN} caracteres.`;
  if (s.length > PASSWORD_MAX) return `A senha deve ter no máximo ${PASSWORD_MAX} caracteres.`;
  const low = s.toLowerCase();
  if (/^(.)\1+$/.test(s) || isSequence(low) || COMMON.has(low)) return 'Senha muito fácil de adivinhar. Misture palavras, números e letras.';
  const u = String(username || '').toLowerCase();
  const strip = x => x.replace(/[^a-z0-9]/g, '');
  if (u && (low === u || (u.length >= 4 && (low.includes(u) || (strip(u).length >= 4 && strip(low).includes(strip(u))))))) return 'A senha não pode conter o seu login.';
  return null;
};
// Hash fictício: quando o usuário não existe, o login faz o mesmo cálculo (o tempo de resposta não revela quais logins existem)
const DUMMY_HASH = hashPassword(crypto.randomBytes(12).toString('hex'));
const burnTime = password => { verifyPassword(password, DUMMY_HASH); return false; };
const normalizeUsername = u => String(u ?? '').trim().toLowerCase();
const validUsername = u => /^[a-z0-9._-]{3,32}$/.test(u);
const sha = t => crypto.createHash('sha256').update(t).digest('hex');

const isGestaoRole = r => r === 'admin' || r === 'paroco' || r === 'operador';
function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const role = db.prepare('SELECT role FROM users WHERE id = ?').get(userId)?.role;
  const days = isGestaoRole(role) ? SESSION_DAYS_GESTAO : SESSION_DAYS;
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)')
    .run(sha(token), userId, now, now + days * 86400000, now);
  db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(userId);
  return token;
}
function destroySession(db, token) { db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token)); }
function destroyUserSessions(db, userId, exceptToken) {
  if (exceptToken) db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, sha(exceptToken));
  else db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

/* ---- limitador de tentativas ---- */
// Duas camadas: por usuário+IP (5 erros → 5 min) e por IP (30 erros em 15 min, em qualquer conta → 15 min).
// Os mapas têm teto de tamanho: entradas vencidas saem primeiro, depois as mais antigas.
const fails = new Map(), ipFails = new Map();
const capMap = m => {
  if (m.size < MAP_CAP) return;
  const now = Date.now();
  for (const [k, v] of m) if ((v.until || 0) < now && (v.start || 0) + IP_WINDOW_MS < now) m.delete(k);
  while (m.size >= MAP_CAP) m.delete(m.keys().next().value);
};
const ipOf = key => String(key).split('|').pop();
function checkLock(key) {
  const now = Date.now();
  const f = fails.get(key);
  if (f && f.until > now) return Math.ceil((f.until - now) / 1000);
  const g = ipFails.get(ipOf(key));
  if (g && g.until > now) return Math.ceil((g.until - now) / 1000);
  return 0;
}
function registerFail(key) {
  const now = Date.now();
  capMap(fails); capMap(ipFails);
  const f = fails.get(key) || { n: 0, until: 0 };
  f.n++;
  if (f.n >= MAX_FAILS) { f.until = now + LOCK_MS; f.n = 0; }
  fails.set(key, f);
  const ip = ipOf(key);
  let g = ipFails.get(ip);
  if (!g || g.start + IP_WINDOW_MS < now) g = { n: 0, start: now, until: 0 };
  if (++g.n >= IP_MAX_FAILS) { g.until = now + IP_WINDOW_MS; g.n = 0; g.start = now; }
  ipFails.set(ip, g);
  return MAX_FAILS - f.n;
}
const resetLimits = () => { fails.clear(); ipFails.clear(); };   // usado pelos testes
const clearFails = key => fails.delete(key);   // acerto não zera o contador do IP (senão bastaria ter uma conta própria)

/** Middleware: exige "Authorization: Bearer <token>" e carrega req.user. */
function requireAuth(db, loadUser) {
  return (req, res, next) => {
    const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
    if (!m) return res.status(401).json({ error: 'Faça login para continuar.' });
    const th = sha(m[1]), now = Date.now();
    const row = db.prepare('SELECT user_id, expires_at, last_seen FROM sessions WHERE token_hash = ?').get(th);
    if (!row || row.expires_at < now) return res.status(401).json({ error: 'Sua sessão expirou. Entre novamente.' });
    const user = loadUser(row.user_id);
    if (!user || !user.active) return res.status(401).json({ error: 'Esta conta foi desativada.' });
    // gestão: sessão parada por muito tempo encerra (aparelho esquecido aberto)
    if (isGestaoRole(user.role) && row.last_seen && now - row.last_seen > IDLE_HOURS_GESTAO * 3600000) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(th);
      return res.status(401).json({ error: 'Sua sessão foi encerrada por inatividade. Entre novamente.' });
    }
    if (!row.last_seen || now - row.last_seen > 5 * 60000) db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(now, th);
    req.user = user;
    req.token = m[1];
    next();
  };
}
const isGestor = u => u.role === 'admin' || u.role === 'paroco';
const isAdmin = u => u.role === 'admin';
const requireGestor = (req, res, next) =>
  isGestor(req.user) ? next() : res.status(403).json({ error: 'Apenas o Pároco ou um administrador pode fazer isso.' });
const requireAdmin = (req, res, next) =>
  isAdmin(req.user) ? next() : res.status(403).json({ error: 'Apenas administradores podem fazer isso.' });

module.exports = {
  hashPassword, verifyPassword, needsRehash, previewKdf, passwordError, burnTime, PASSWORD_MIN, normalizeUsername, validUsername,
  createSession, destroySession, destroyUserSessions,
  checkLock, registerFail, clearFails, resetLimits, requireAuth, isGestor, isAdmin, requireGestor, requireAdmin
};

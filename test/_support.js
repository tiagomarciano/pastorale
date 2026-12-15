'use strict';
/**
 * Apoio aos testes depois das regras de segurança:
 * - senhas fracas usadas nos cadastros dos testes antigos ("1234") viram uma versão forte e previsível;
 * - ao entrar com senha provisória, o teste troca a senha (o servidor exige antes de liberar o sistema).
 * Os testes que conferem justamente essas regras usam as chamadas "cruas" (sem este apoio).
 */
const Auth = require('../src/auth');

const strong = p => (typeof p === 'string' && p && Auth.passwordError(p)) ? `Fx-${p}-Forte9` : p;

/** Reforça senhas de cadastro (usuários e administradores da plataforma); nunca mexe em /auth/password. */
function harden(method, path, body) {
  if (!body || typeof body !== 'object' || method === 'GET') return body;
  if (!/^\/(users|platform\/dioceses)(\/|$)/.test(path)) return body;
  const b = { ...body };
  if (typeof b.password === 'string' && b.password) b.password = strong(b.password);
  if (b.admin && typeof b.admin.password === 'string') b.admin = { ...b.admin, password: strong(b.admin.password) };
  return b;
}

/**
 * login(u, p) → resposta do login já com a senha provisória trocada.
 * raw(method, path, token, body) é a chamada HTTP crua do arquivo de teste.
 */
function makeLogin(raw) {
  const changed = new Map();
  return async function loginRes(username, password) {
    const tryLogin = pw => raw('POST', '/auth/login', null, { username, password: pw });
    // senha já trocada por este apoio vem primeiro (tentativas erradas contam no limitador por IP)
    let used = changed.get(username) || password, r = await tryLogin(used);
    if (r.status === 401 && used !== password) { used = password; r = await tryLogin(used); }
    if (r.status === 401 && strong(password) !== password) { used = strong(password); r = await tryLogin(used); }
    if (r.status !== 200 || !r.body?.token || !r.body.user?.mustChangePassword) return r;
    const next = `${used.slice(0, 50)}#Ok7`;
    const c = await raw('PUT', '/auth/password', r.body.token, { currentPassword: used, newPassword: next });
    if (c.status === 200) { changed.set(username, next); r.body.user = c.body; }
    return r;
  };
}

module.exports = { strong, harden, makeLogin };

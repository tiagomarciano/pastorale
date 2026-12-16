'use strict';
/**
 * Correções do relatório de segurança: cada teste repete o ataque que funcionava e confirma que agora é recusado.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/db');
const { createApp } = require('../src/app');
const Support = require('./_support');

let server, base, db;
before(async () => {
  db = open(':memory:');
  const app = createApp({ db, demo: true, retentionJob: false });
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

async function raw(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
                                       body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const loginRes = Support.makeLogin(raw);
const login = async (u, p) => (await loginRes(u, p)).body.token;
const PESSOA = { addrStreet: 'Rua A', addrNumber: '1', addrDistrict: 'Centro', addrZip: '87260000', gender: 'F', birthDate: '1980-01-01' };

test('1) senha provisória: nada além de trocar a senha; carga inicial sem dados', async () => {
  const r = await raw('POST', '/auth/login', null, { username: 'admin.cm', password: '12345' });
  assert.equal(r.body.user.mustChangePassword, true);
  const t = r.body.token;
  for (const [m, p] of [['GET', '/assistidos'], ['GET', '/users'], ['GET', '/audit'], ['GET', '/stats'], ['POST', '/sync']])
    assert.equal((await raw(m, p, t, m === 'POST' ? { ops: [] } : undefined)).body.code, 'password_change_required', p);
  const b = (await raw('GET', '/bootstrap', t)).body;
  assert.equal(b.config.locked, true); assert.deepEqual([b.assistidos.length, b.alerts.length, b.agents.length], [0, 0, 0]);
  assert.equal((await raw('PUT', '/auth/password', t, { currentPassword: '12345', newPassword: 'Bom-Pastor-77' })).status, 200);
  assert.ok((await raw('GET', '/bootstrap', t)).body.assistidos.length > 0);
});

test('2) agente não registra visita como Padre nem encerra pedido de Unção; ministro só quem é', async () => {
  const maria = await login('maria', '1234');
  const a = (await raw('GET', '/assistidos', maria)).body[0];
  await raw('POST', `/assistidos/${a.id}/visits`, maria, { services: ['uncao'] });   // pedido de unção (alerta para o Pároco)
  const abertos = async () => (await raw('GET', '/alerts?status=open', maria)).body.filter(x => (x.assistidoId || x.assistido_id) === a.id).length;
  const antes = await abertos();
  assert.ok(antes >= 1);
  const r = await raw('POST', `/assistidos/${a.id}/visits`, maria, { services: ['uncao'], visitorType: 'paroco' });
  assert.deepEqual([r.status, r.body.field], [403, 'visitorType']);
  assert.equal(await abertos(), antes);
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, maria, { services: ['escuta'], visitorType: 'ministro' })).status, 403);   // maria não é ministra
  // o Pároco registra como Padre e encerra o pedido
  const padre = await login('pe.valdecirliss', '1234');
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, padre, { services: ['uncao'], visitorType: 'paroco' })).status, 201);
  assert.equal(await abertos(), 0);
});

test('11) agente registra visita só em nome próprio; ninguém indica outro agente; o administrador da diocese não registra visitas', async () => {
  const maria = await login('maria', '1234'), padre = await login('pe.valdecirliss', '1234');
  const me = (await raw('GET', '/me', maria)).body;
  const agentes = (await raw('GET', '/users', padre)).body.filter(x => x.role === 'agente' && x.active);
  // assistido de uma comunidade da Maria que também é atendida por outro agente (ou o próprio João, cadastrado ali pelo teste)
  const a = (await raw('GET', '/assistidos', maria)).body[0];
  let outro = agentes.find(x => x.id !== me.id && x.communities.includes(a.communityId));
  if (!outro) {
    const joao = agentes.find(x => x.username === 'joao');
    await raw('PATCH', `/users/${joao.id}`, padre, { communities: [...joao.communities, a.communityId] });
    outro = joao;
  }
  const r = await raw('POST', `/assistidos/${a.id}/visits`, maria, { services: ['escuta'], agentId: outro.id });
  assert.deepEqual([r.status, r.body.field], [403, 'agentId']);
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, maria, { services: ['escuta'], agentId: me.id })).status, 201);   // o próprio nome: ok
  // o Pároco também não indica outro agente (a visita dele é sempre como Padre; o agente informado é ignorado)
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, padre, { services: ['escuta'], visitorType: 'agente', agentId: outro.id })).status, 403);
  const vp = await raw('POST', `/assistidos/${a.id}/visits`, padre, { services: ['escuta'], agentId: outro.id });
  assert.equal(vp.body.assistido.visits[0].agentId, null);
  const adm = await login('admin.cm', 'Bom-Pastor-77');
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, adm, { services: ['escuta'], agentId: outro.id })).status, 403);   // o administrador da diocese só visualiza
  // "Quem visitou" automático pela função: padre só como Padre; agente leigo não ministro só como Agente
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, padre, { services: ['escuta'], visitorType: 'agente' })).status, 403);
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, padre, { services: ['escuta'] })).status, 201);
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, adm, { services: ['escuta'], visitorType: 'ministro' })).status, 403);
});

test('3) secretária/vigário não alteram contas de gestão; o Pároco e o administrador sim', async () => {
  const adm = await login('admin.cm', 'Bom-Pastor-77');
  const pid = (await raw('GET', '/structure', adm)).body.cities.flatMap(c => c.parishes)[0].id;
  const novo = body => raw('POST', '/users', adm, { parishId: pid, password: 'Senha-Forte-9', ...PESSOA, ...body });
  assert.equal((await novo({ name: 'Ana Secretária', username: 'ana.sec', funcao: 'secretario' })).status, 201);
  const sec = await login('ana.sec', 'Senha-Forte-9');
  const padreId = (await raw('GET', '/users', sec)).body.find(u => u.username === 'pe.valdecirliss').id;
  for (const body of [{ password: 'Tomada-Conta-9' }, { resetMfa: true }, { active: false }, { name: 'Outro Nome' }])
    assert.equal((await raw('PATCH', `/users/${padreId}`, sec, body)).status, 403, JSON.stringify(body));
  // não cria nem promove contas de gestão
  assert.equal((await raw('POST', '/users', sec, { name: 'Vig', username: 'vig.x', password: 'Senha-Forte-9', funcao: 'vigario', ...PESSOA, gender: 'M' })).status, 403);
  const joao = (await raw('GET', '/users', sec)).body.find(u => u.username === 'joao');
  assert.equal((await raw('PATCH', `/users/${joao.id}`, sec, { role: 'paroco', funcao: 'agente' })).status, 403);
  // agentes ela continua gerenciando
  assert.equal((await raw('PATCH', `/users/${joao.id}`, sec, { name: 'João Batista Souza' })).status, 200);
  // o Pároco gerencia a secretária
  const padre = await login('pe.valdecirliss', '1234');
  const secId = (await raw('GET', '/users', padre)).body.find(u => u.username === 'ana.sec').id;
  assert.equal((await raw('PATCH', `/users/${secId}`, padre, { name: 'Ana Secretária Paroquial' })).status, 200);
});

test('4) restaurar a demonstração: só o administrador', async () => {
  const lucia = await login('lucia', '1234');
  assert.equal((await raw('POST', '/admin/reset-demo', lucia)).status, 403);
});

test('6) muitas senhas erradas do mesmo IP em contas diferentes bloqueiam o IP', async () => {
  // servidor próprio (o bloqueio por IP afetaria os outros testes)
  const app = createApp({ db: open(':memory:'), demo: true, retentionJob: false });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const url = `http://127.0.0.1:${srv.address().port}/api/auth/login`;
  const post = async b => (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).status;
  try {
    let blocked = 0;
    for (let i = 0; i < 35; i++) if (await post({ username: `conta${i}`, password: 'errada-123' }) === 429) blocked++;
    assert.ok(blocked >= 5, `bloqueadas: ${blocked}`);
    assert.equal(await post({ username: 'maria', password: '1234' }), 429);   // o IP inteiro espera
  } finally { srv.close(); require('../src/auth').resetLimits(); }
});

test('7) senhas fracas recusadas ao criar, trocar e redefinir', async () => {
  const adm = await login('admin.cm', 'Bom-Pastor-77');
  const pid = (await raw('GET', '/structure', adm)).body.cities.flatMap(c => c.parishes)[0].id;
  for (const pw of ['1234', '12345678', 'aaaaaaaa', 'abcdefgh', 'senha123', 'fraca.teste1'])
    assert.equal((await raw('POST', '/users', adm, { parishId: pid, name: 'Fraca', username: 'fraca.teste', password: pw, funcao: 'secretario', ...PESSOA })).body?.field, 'password', pw);
  const maria = await login('maria', '1234');
  assert.equal((await raw('PUT', '/auth/password', maria, { currentPassword: '1234', newPassword: 'aaaa' })).status, 400);
});

test('8) login não revela quais usuários existem (tempo parecido)', async () => {
  const tm = async u => { const t = performance.now(); await raw('POST', '/auth/login', null, { username: u, password: 'Errada-' + Math.random() }); return performance.now() - t; };
  let a = 0, n = 0;
  for (let i = 0; i < 3; i++) { a += await tm('joao'); n += await tm('ninguem' + i); }
  assert.ok(n > a * 0.4, `existente ${a.toFixed(0)} ms × inexistente ${n.toFixed(0)} ms`);
});

test('9) gestão: sessão de 7 dias e saída por inatividade', async () => {
  const r = await raw('POST', '/auth/login', null, { username: 'pe.valdecirliss', password: '1234' });
  const s = db.prepare('SELECT created_at, expires_at FROM sessions ORDER BY created_at DESC LIMIT 1').get();
  assert.ok(Math.round((s.expires_at - s.created_at) / 86400000) === 7);
  // sem uso há 25 horas → encerrada
  db.prepare('UPDATE sessions SET last_seen = ? WHERE created_at = ?').run(Date.now() - 25 * 3600000, s.created_at);
  const me = await raw('GET', '/me', r.body.token);
  assert.equal(me.status, 401); assert.match(me.body.error, /inatividade/);
  // agente: 30 dias, sem saída por inatividade
  const a = await raw('POST', '/auth/login', null, { username: 'joao', password: '1234' });
  const sa = db.prepare('SELECT created_at, expires_at FROM sessions ORDER BY created_at DESC LIMIT 1').get();
  assert.equal(Math.round((sa.expires_at - sa.created_at) / 86400000), 30);
  db.prepare('UPDATE sessions SET last_seen = ? WHERE created_at = ?').run(Date.now() - 25 * 3600000, sa.created_at);
  assert.equal((await raw('GET', '/me', a.body.token)).status, 200);
});

test('10) visita com data absurda recusada; horário do modo offline não retrodata a auditoria', async () => {
  const joao = await login('joao', '1234');
  const a = (await raw('GET', '/assistidos', joao)).body[0];
  const r = await raw('POST', `/assistidos/${a.id}/visits`, joao, { services: ['escuta'], date: '1901-01-01' });
  assert.deepEqual([r.status, r.body.field], [400, 'date']);
  const opId = 'op_' + Math.random().toString(36).slice(2, 12);
  await raw('POST', '/sync', joao, { ops: [{ opId, type: 'view', at: '2015-01-01T10:00:00Z', payload: { assistidoId: a.id } }] });
  const last = db.prepare("SELECT MIN(at) AS at FROM audit_log WHERE action = 'view' AND offline = 1").get();   // nenhum registro offline retrodatado
  assert.ok(last.at > '2025', `registrado em ${last.at}`);
});

test('Sagrada Comunhão: só ministros e clero registram', async () => {
  const maria = await login('maria', '1234'), joao = await login('joao', '1234'), padre = await login('pe.valdecirliss', '1234');
  const a = (await raw('GET', '/assistidos', maria)).body.find(x => x.active);
  const r = await raw('POST', `/assistidos/${a.id}/visits`, maria, { services: ['comunhao'] });   // agente leiga, não ministra
  assert.deepEqual([r.status, r.body.field], [403, 'services']);
  const b = (await raw('GET', '/assistidos', joao)).body.find(x => x.active);
  assert.equal((await raw('POST', `/assistidos/${b.id}/visits`, joao, { services: ['comunhao'], visitorType: 'ministro' })).status, 201);   // ministro
  assert.equal((await raw('POST', `/assistidos/${b.id}/visits`, joao, { services: ['comunhao'], visitorType: 'agente' })).status, 403);    // como agente, não
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, padre, { services: ['comunhao'] })).status, 201);   // padre
  // seminarista (clero) leva a Comunhão mesmo registrando como agente
  const adm = await login('admin.cm', 'Bom-Pastor-77');
  const pid = (await raw('GET', '/structure', adm)).body.cities.flatMap(c => c.parishes)[0].id;
  const sem = await raw('POST', '/users', adm, { parishId: pid, name: 'Seminarista Lucas', username: 'sem.lucas', password: 'Senha-Forte-9', funcao: 'seminarista', communities: [a.communityId], ...PESSOA, gender: 'M' });
  assert.equal(sem.status, 201, JSON.stringify(sem.body));
  const st = await login('sem.lucas', 'Senha-Forte-9');
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, st, { services: ['comunhao'] })).status, 201);
});

test('Diácono: a visita fica como "Diácono" (não como Ministro) e ele leva a Comunhão', async () => {
  const adm = await login('admin.cm', 'Bom-Pastor-77');
  const a = (await raw('GET', '/assistidos', await login('pe.valdecirliss', '1234'))).body.find(x => x.active);
  const pid = (await raw('GET', '/structure', adm)).body.cities.flatMap(c => c.parishes)[0].id;
  const d = await raw('POST', '/users', adm, { parishId: pid, name: 'Diác. Paulo', username: 'diac.paulo', password: 'Senha-Forte-9', funcao: 'diacono', communities: [a.communityId], ...PESSOA, gender: 'M' });
  assert.equal(d.body.visitorType, 'diacono'); assert.equal(d.body.role, 'paroco');   // clero administra a paróquia
  const t = await login('diac.paulo', 'Senha-Forte-9');
  const v = await raw('POST', `/assistidos/${a.id}/visits`, t, { services: ['comunhao'] });
  assert.equal(v.status, 201); assert.equal(v.body.assistido.visits[0].visitorType, 'diacono'); assert.equal(v.body.assistido.visits[0].by, 'Diác. Paulo');
  assert.equal((await raw('POST', `/assistidos/${a.id}/visits`, t, { services: ['escuta'], visitorType: 'ministro' })).status, 403);
  // Unção pedida pelo diácono gera pedido ao Pároco (não é ele quem administra)
  const u = await raw('POST', `/assistidos/${a.id}/visits`, t, { services: ['uncao'] });
  assert.ok(u.body.outcome.alertCreated);
  // estatísticas contam o tipo novo
  const st = (await raw('GET', '/stats', adm)).body;
  assert.ok(st.months.some(m => m.byType.diacono > 0));
});

test('senha vinda da prévia (formato "previa$"): confere e pede para regravar em scrypt', () => {
  const Auth = require('../src/auth'), crypto = require('node:crypto');
  const salt = crypto.randomBytes(16);
  const stored = `previa$${salt.toString('hex')}$${Auth.previewKdf('Visita-Boa-2026x', salt).toString('hex')}`;
  assert.equal(Auth.verifyPassword('Visita-Boa-2026x', stored), true);
  assert.equal(Auth.verifyPassword('outra-senha', stored), false);
  assert.equal(Auth.needsRehash(stored), true);
  assert.equal(Auth.needsRehash(Auth.hashPassword('Visita-Boa-2026x')), false);
  assert.equal(Auth.verifyPassword('x', 'md5$aa$bb'), false);   // formato desconhecido nunca confere
});

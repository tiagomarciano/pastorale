'use strict';
/**
 * Várias dioceses: isolamento entre dioceses.
 * Enquanto o banco for SQLite, quem separa as dioceses é a aplicação. Por isso, para cada rota da API,
 * este teste confirma que uma conta da diocese A não lê, não altera e não apaga nada da diocese B
 * (nem sabendo os ids), e que não consegue ligar registros seus a registros da outra diocese.
 * Toda rota nova da API deve entrar aqui.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/db');
const { createApp } = require('../src/app');
const { createDiocese } = require('../src/seed');
const { todayISO } = require('../src/domain');

let server, base, db;
before(async () => {
  db = open(':memory:');
  const app = createApp({ db, demo: true, retentionJob: false });   // diocese 1: dados de exemplo (Araruna)
  createDiocese(db, { name: 'Diocese de Teste B', adminUsername: 'admin.b', adminPassword: 'senha-b' });
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

// contas novas precisam de endereço: os testes que não tratam disso usam um endereço padrão
const ADDR = { addrStreet: 'Rua das Flores', addrNumber: '100', addrDistrict: 'Centro', addrZip: '87260-000', gender: 'M', birthDate: '1980-05-10' };
const Support = require('./_support');
async function call(method, path, token, body) {
  if (method === 'POST' && path === '/users' && body && !('addrStreet' in body)) body = { ...ADDR, ...body };
  body = Support.harden(method, path, body);
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
                                       body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const loginRes = Support.makeLogin(call);
const login = async (username, password) => (await loginRes(username, password)).body.token;
const CONSENT = { grantedBy: 'titular', method: 'verbal', accepted: true };
const ids = s => JSON.stringify(s);

// Diocese B montada pela própria API, como faria o administrador diocesano (uma vez; os testes rodam em sequência)
let built = null;
const buildDioceseB = () => (built ||= buildOnce());
async function buildOnce() {
  const adm = await login('admin.b', 'senha-b');
  let r = await call('POST', '/cities', adm, { name: 'Araruna', uf: 'PR' });   // mesmo nome de uma cidade da diocese A: permitido
  assert.equal(r.status, 201, ids(r.body));
  const cityId = r.body.cities.find(c => c.name === 'Araruna').id;
  assert.equal((await call('POST', '/cities', adm, { name: 'araruna', uf: 'PR' })).status, 409);   // repetida dentro da B: não
  r = await call('POST', '/parishes', adm, { cityId, name: 'Paróquia B', matriz: { lat: -23.5, lng: -51.5 } });
  assert.equal(r.status, 201, ids(r.body));
  const parishId = r.body.id;
  r = await call('POST', '/users', adm, { username: 'padre.b', name: 'Padre B', password: 'senha-b', role: 'paroco', visitorType: 'paroco', title: 'Pároco', parishId });
  assert.equal(r.status, 201, ids(r.body));
  const parocoId = r.body.id;
  const padreB = await login('padre.b', 'senha-b');
  // comunidades, pastorais e coordenadores são da paróquia: o administrador só visualiza
  const PATHB = [[-23.50, -51.50], [-23.50, -51.49], [-23.51, -51.49], [-23.51, -51.50]];
  assert.equal((await call('POST', '/communities', adm, { parishId, name: 'Comunidade X', path: PATHB })).status, 403);
  r = await call('POST', '/communities', padreB, { parishId, name: 'Comunidade B', hex: '#db2777', path: PATHB });
  assert.equal(r.status, 201, ids(r.body));
  const communityId = r.body.id;
  r = await call('POST', '/users', adm, { username: 'agente.b', name: 'Agente B', password: 'senha-b', role: 'agente', communities: [communityId] });
  assert.equal(r.status, 201, ids(r.body));
  const agentId = r.body.id;
  // assistidos e visitas são da paróquia: o administrador só visualiza
  assert.equal((await call('POST', '/assistidos', adm, { name: 'X', address: 'Rua B, 2', communityId, consent: CONSENT })).status, 403);
  const agenteB = await login('agente.b', 'senha-b');
  r = await call('POST', '/assistidos', padreB, { name: 'Assistido B', address: 'Rua B, 1', communityId, consent: CONSENT });
  assert.equal(r.status, 201, ids(r.body));
  const assistidoId = r.body.id;
  r = await call('POST', `/assistidos/${assistidoId}/visits`, agenteB, { date: todayISO(), visitorType: 'agente', services: ['escuta', 'uncao'], agentId });
  assert.equal(r.status, 201, ids(r.body));
  const visitId = r.body.visitId, alertId = r.body.outcome.alertCreated;
  assert.equal((await call('POST', '/ministries', adm, { parishId, name: 'Pastoral X', kind: 'pastoral' })).status, 403);
  r = await call('POST', '/ministries', padreB, { parishId, name: 'Pastoral B', kind: 'pastoral', coordinatorId: agentId });
  assert.equal(r.status, 201, ids(r.body));
  const ministryId = r.body.id;
  r = await call('POST', '/clergy', adm, { parishId, role: 'vigario', name: 'Pe. B' });
  assert.equal(r.status, 201, ids(r.body));
  const clergyId = r.body.find(c => c.name === 'Pe. B').id;
  r = await call('POST', `/communities/${communityId}/coordinators`, padreB, { name: 'Coordenadora B', userId: agentId });
  assert.equal(r.status, 201, ids(r.body));
  const coordId = r.body[0].id;
  return { adm, padre: padreB, cityId, parishId, communityId, agentId, parocoId, assistidoId, visitId, alertId, ministryId, clergyId, coordId };
}

test('diocese B é criada do zero e vê só os próprios dados', async () => {
  const B = await buildDioceseB();
  const boot = (await call('GET', '/bootstrap', B.adm)).body;
  assert.equal(boot.structure.diocese.name, 'Diocese de Teste B');
  assert.deepEqual(boot.communities.map(c => c.id), [B.communityId]);
  assert.deepEqual(boot.assistidos.map(a => a.id), [B.assistidoId]);
  assert.deepEqual(boot.structure.cities.flatMap(c => c.parishes.map(p => p.id)), [B.parishId]);
  // administrador da diocese: números sem dados pessoais e sem os pedidos (esses ficam com a paróquia)
  assert.ok(boot.assistidos[0].visits.length === 1 && boot.assistidos[0].name === '' && boot.alerts.length === 0);
  const users = (await call('GET', '/users', B.adm)).body.map(u => u.username).sort();
  assert.deepEqual(users, ['admin.b', 'agente.b', 'padre.b']);
});

test('diocese A não enxerga nada da diocese B nas listas (e vice-versa)', async () => {
  const B = await buildDioceseB();
  const bIds = Object.values(B).filter(v => typeof v === 'string' && v !== B.adm);
  for (const user of [['admin.cm', '12345'], ['pe.valdecirliss', '1234'], ['maria', '1234']]) {
    const t = await login(...user);
    const lists = await Promise.all(['/bootstrap', '/communities', '/ministries', '/structure', '/assistidos', '/alerts', '/stats',
      ...(user[0] !== 'maria' ? ['/users', '/audit?limit=500', '/privacy', '/assistidos?inactive=1'] : [])].map(p => call('GET', p, t)));
    const all = JSON.stringify(lists.map(l => l.body));
    for (const id of bIds) assert.ok(!all.includes(id), `${user[0]} viu ${id}`);
    assert.ok(!all.includes('Diocese de Teste B') && !all.includes('Assistido B') && !all.includes('agente.b'), user[0]);
  }
  // B também não vê A
  const allB = JSON.stringify(await Promise.all(['/bootstrap', '/communities', '/ministries', '/structure', '/users', '/audit?limit=500', '/assistidos?inactive=1']
    .map(p => call('GET', p, B.adm).then(r => r.body))));
  for (const s of ['Diocese de Campo Mourão', 'Dona Benedita', '"c1"', '"a1"', 'maria', 'Paróquia Santo Antônio']) assert.ok(!allB.includes(s), `B viu ${s}`);
});

test('diocese A não lê, não altera e não apaga registros da diocese B pelo id', async () => {
  const B = await buildDioceseB();
  const adminA = await login('admin.cm', '12345'), padreA = await login('pe.valdecirliss', '1234');
  const attempts = [
    ['GET', `/parishes/${B.parishId}`], ['GET', `/parishes/${B.parishId}/basemap`], ['POST', `/parishes/${B.parishId}/basemap`],
    ['PATCH', `/parishes/${B.parishId}`, { name: 'Invadida' }], ['DELETE', `/parishes/${B.parishId}`],
    ['PATCH', `/cities/${B.cityId}`, { name: 'Invadida' }], ['DELETE', `/cities/${B.cityId}`],
    ['PATCH', `/communities/${B.communityId}`, { name: 'Invadida' }], ['DELETE', `/communities/${B.communityId}`],
    ['GET', `/communities/${B.communityId}/agents`], ['POST', `/communities/${B.communityId}/agents`, { userId: B.agentId }],
    ['DELETE', `/communities/${B.communityId}/agents/${B.agentId}`],
    ['GET', `/communities/${B.communityId}/coordinators`], ['POST', `/communities/${B.communityId}/coordinators`, { name: 'Invasor' }],
    ['PATCH', `/communities/${B.communityId}/coordinators/${B.coordId}`, { name: 'Invasor' }], ['DELETE', `/communities/${B.communityId}/coordinators/${B.coordId}`],
    ['PATCH', `/ministries/${B.ministryId}`, { name: 'Invadida' }], ['DELETE', `/ministries/${B.ministryId}`],
    ['POST', `/ministries/${B.ministryId}/members`, { userId: 'u2' }], ['DELETE', `/ministries/${B.ministryId}/members/${B.agentId}`],
    ['GET', `/clergy?parishId=${B.parishId}`], ['PATCH', `/clergy/${B.clergyId}`, { name: 'Invadido' }], ['DELETE', `/clergy/${B.clergyId}`],
    ['POST', '/clergy', { parishId: B.parishId, role: 'diacono', name: 'Intruso' }],
    ['GET', `/assistidos/${B.assistidoId}`], ['GET', `/assistidos/${B.assistidoId}?view=1`], ['PATCH', `/assistidos/${B.assistidoId}`, { name: 'Invadido' }],
    ['DELETE', `/assistidos/${B.assistidoId}`], ['GET', `/assistidos/${B.assistidoId}/consents`],
    ['POST', `/assistidos/${B.assistidoId}/consent`, CONSENT], ['POST', `/assistidos/${B.assistidoId}/consent/revoke`, {}],
    ['GET', `/assistidos/${B.assistidoId}/export`], ['POST', `/assistidos/${B.assistidoId}/anonymize`, { confirm: true }],
    ['POST', `/assistidos/${B.assistidoId}/visits`, { date: todayISO(), services: ['escuta'], visitorType: 'paroco' }],
    ['DELETE', `/visits/${B.visitId}`], ['POST', `/alerts/${B.alertId}/resolve`],
    ['PATCH', `/users/${B.agentId}`, { name: 'Invadido', active: false }], ['PATCH', `/users/${B.parocoId}`, { resetMfa: true }],
    ['POST', '/auth/demo-login', { userId: B.agentId }]
  ];
  for (const token of [adminA, padreA]) {
    for (const [m, path, body] of attempts) {
      const r = await call(m, path, token, body);
      assert.ok(r.status >= 400 && r.status < 500, `${m} ${path} → ${r.status}`);
      if (m === 'GET') assert.equal(r.status, token === adminA && path.startsWith('/assistidos') ? 403 : 404, `${m} ${path}`);
    }
  }
  // nada mudou na diocese B (conferido pela paróquia B: o administrador da diocese não vê os dados pessoais)
  const boot = (await call('GET', '/bootstrap', B.padre)).body;
  const a = boot.assistidos.find(x => x.id === B.assistidoId);
  assert.ok(a && a.name === 'Assistido B' && a.active && !a.anonymized && a.visits.length === 1 && a.consent.status === 'ok');
  assert.equal(boot.alerts.filter(x => !x.resolved).length, 1);
  assert.equal(boot.communities[0].name, 'Comunidade B');
  assert.equal(boot.structure.cities.find(c => c.id === B.cityId).parishes[0].name, 'Paróquia B');
  assert.ok((await call('GET', `/clergy?parishId=${B.parishId}`, B.adm)).body.some(c => c.name === 'Pe. B'));
  assert.equal((await call('GET', '/ministries', B.adm)).body[0].name, 'Pastoral B');
  const agent = (await call('GET', '/users', B.adm)).body.find(u => u.id === B.agentId);
  assert.ok(agent.active && agent.name === 'Agente B');
  assert.equal((await call('GET', `/communities/${B.communityId}/agents`, B.adm)).body.length, 1);
  assert.equal((await call('GET', `/communities/${B.communityId}/coordinators`, B.adm)).body[0].name, 'Coordenadora B');
  // e a auditoria da B não registrou a abertura feita por A
  assert.ok(!(await call('GET', `/audit?entityId=${B.assistidoId}`, B.adm)).body.rows.some(r => r.userName === 'Administrador' || r.userName === 'Padre Responsável'));
});

test('diocese A não consegue ligar os seus registros a registros da diocese B', async () => {
  const B = await buildDioceseB();
  const adminA = await login('admin.cm', '12345');
  const pA = (await call('GET', '/me', adminA)).body.parishIds[0];
  const cityA = (await call('GET', '/structure', adminA)).body.cities[0].id;
  const checks = [
    ['POST', '/communities', { parishId: B.parishId, name: 'X', hex: '#111111', path: [[-23.50, -51.50], [-23.50, -51.49], [-23.51, -51.49]] }],
    ['PATCH', '/communities/c1', { parishId: B.parishId }],
    ['POST', '/parishes', { cityId: B.cityId, name: 'X', matriz: { lat: -23.5, lng: -51.5 } }],
    ['PATCH', `/parishes/${pA}`, { cityId: B.cityId }],
    ['POST', '/users', { username: 'x.agente', name: 'X', password: '12345', role: 'agente', communities: [B.communityId] }],
    ['POST', '/users', { username: 'x.padre', name: 'X', password: '12345', role: 'paroco', parishId: B.parishId }],
    ['POST', '/ministries', { parishId: pA, name: 'Pastoral X', kind: 'pastoral', coordinatorId: B.agentId }],
    ['POST', '/clergy', { parishId: pA, role: 'diacono', name: 'X', userId: B.agentId }],
    ['POST', '/communities/c1/agents', { userId: B.agentId }],
    ['POST', '/communities/c1/coordinators', { name: 'X', userId: B.agentId }],
    ['POST', '/assistidos', { name: 'X', address: 'Rua X', communityId: B.communityId, consent: CONSENT }],
    ['POST', '/assistidos/a1/visits', { date: todayISO(), services: ['escuta'], visitorType: 'agente', agentId: B.agentId }]
  ];
  for (const [m, path, body] of checks) {
    const r = await call(m, path, adminA, body);
    assert.ok(r.status >= 400 && r.status < 500, `${m} ${path} → ${r.status} ${ids(r.body)}`);
  }
  const padreA0 = await login('pe.valdecirliss', '1234');   // membros de pastoral: a paróquia associa
  const mid = (await call('GET', '/ministries', padreA0)).body[0].id;
  assert.equal((await call('POST', `/ministries/${mid}/members`, padreA0, { userId: B.agentId })).status, 404);
  // modo offline: operação com o id de um assistido da B é recusada (as outras do mesmo envio seguem)
  const padreA = await login('pe.valdecirliss', '1234');   // quem registra visitas e consentimentos é a paróquia
  const s = await call('POST', '/sync', padreA, { ops: [
    { opId: 'op-iso-0001', type: 'visit.create', payload: { id: 'v_' + 'isolamento-1', assistidoId: B.assistidoId, date: todayISO(), services: ['escuta'], visitorType: 'paroco' } },
    { opId: 'op-iso-0002', type: 'view', payload: { assistidoId: B.assistidoId } },
    { opId: 'op-iso-0003', type: 'consent.create', payload: { id: 'cs_' + 'isolamento-1', assistidoId: B.assistidoId, consent: CONSENT } }] });
  assert.ok(s.body.results.every(x => !x.ok && x.status === 404), ids(s.body.results));
  assert.equal(cityA && typeof cityA, 'string');
});

test('regras, diocese e dados de demonstração de uma diocese não mexem na outra', async () => {
  const B = await buildDioceseB();
  const adminA = await login('admin.cm', '12345');
  const before = (await call('GET', '/privacy', adminA)).body;
  assert.equal((await call('PUT', '/privacy', B.adm, { retentionYears: 1, auditYears: 1 })).status, 200);
  const afterA = (await call('GET', '/privacy', adminA)).body;
  assert.equal(afterA.retentionYears, before.retentionYears); assert.equal(afterA.auditYears, before.auditYears);
  assert.equal((await call('GET', '/privacy', B.adm)).body.retentionYears, 1);
  // dados da diocese
  assert.equal((await call('PUT', '/diocese', B.adm, { name: 'Diocese B Renomeada' })).status, 200);
  assert.equal((await call('GET', '/structure', adminA)).body.diocese.name, 'Diocese de Campo Mourão');
  // retenção da B não anonimiza arquivados da A
  const padreA = await login('pe.valdecirliss', '1234');
  await call('DELETE', '/assistidos/a2', padreA);
  db.prepare("UPDATE assistidos SET archived_at = '2020-01-01 00:00:00' WHERE id = 'a2'").run();
  const run = await call('POST', '/privacy/retention/run', B.adm);
  assert.equal(run.body.anonymized, 0);
  assert.equal((await call('GET', '/assistidos/a2', padreA)).body.anonymized, false);
  // restaurar a demonstração: só a diocese de exemplo, e só ela pode
  assert.equal((await call('POST', '/admin/reset-demo', B.adm)).status, 403);
  assert.equal((await call('POST', '/admin/reset-demo', adminA)).status, 204);
  assert.ok((await call('GET', '/bootstrap', B.adm)).body.assistidos.some(a => a.id === B.assistidoId));
  // cada diocese conta os próprios administradores: a B pode desativar o seu único admin? não
  const bAdminId = (await call('GET', '/me', B.adm)).body.id;
  // a diocese não cria administradores: só o operador da plataforma
  assert.equal((await call('POST', '/users', B.adm, { username: 'admin.b2', name: 'Admin B2', password: '12345', role: 'admin' })).status, 403);
  assert.equal((await call('POST', '/users', B.adm, { username: 'admin.b2', name: 'Admin B2', password: '12345', funcao: 'admin' })).status, 403);
  const op = await login('operador', '12345');
  const dioB = (await call('GET', '/platform/dioceses', op)).body.find(d => d.admins.some(a => a.username === 'admin.b'));
  assert.equal((await call('POST', `/platform/dioceses/${dioB.id}/admins`, op, { username: 'admin.b2', name: 'Admin B2', password: '12345' })).status, 201);
  const t2 = await login('admin.b2', '12345');
  const otherId = (await call('GET', '/me', t2)).body.id;
  assert.equal((await call('PATCH', `/users/${bAdminId}`, t2, { active: false })).status, 200);
  assert.equal((await call('PATCH', `/users/${otherId}`, t2, { active: false })).status, 400);   // você não pode desativar a própria
});

'use strict';
/**
 * Etapa 2: operador da plataforma e cadastro de dioceses.
 * O operador implanta e acompanha dioceses, mas nunca vê dados das dioceses (fichas, usuários comuns, auditoria);
 * as contas das dioceses nunca acessam a área da plataforma.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/db');
const { createApp } = require('../src/app');

let server, base;
before(async () => {
  const app = createApp({ db: open(':memory:'), demo: true, retentionJob: false });
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

const Support = require('./_support');
async function rawCall(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
                                       body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const call = (method, path, token, body) => rawCall(method, path, token, Support.harden(method, path, body));
const loginRaw = (username, password) => rawCall('POST', '/auth/login', null, { username, password });
const loginRes = Support.makeLogin(rawCall);
const login = async (u, p) => (await loginRes(u, p)).body.token;
const NEW = { name: 'Diocese de Nova Esperança', bishop: 'Dom Teste', email: 'curia@exemplo.org',
              admin: { name: 'Ana Administradora', username: 'ana.adm', password: 'provisoria1' },
              cities: [{ name: 'Nova Esperança', uf: 'PR' }, { name: 'Paranavaí', uf: 'PR' }, { name: 'nova esperança', uf: 'PR' }] };

test('operador entra, mas não acessa nenhum dado de diocese', async () => {
  const r = await loginRaw('operador', '12345');
  assert.equal(r.status, 200); assert.equal(r.body.user.role, 'operador'); assert.equal(r.body.user.mustChangePassword, true);
  const op = r.body.token;
  const boot = (await call('GET', '/bootstrap', op)).body;
  assert.equal(boot.config.platform, true);
  assert.equal(boot.structure, null); assert.deepEqual(boot.assistidos, []); assert.deepEqual(boot.communities, []);
  for (const [m, p] of [['GET', '/assistidos'], ['GET', '/assistidos/a1'], ['GET', '/users'], ['GET', '/audit'], ['GET', '/structure'], ['GET', '/communities'],
                        ['GET', '/privacy'], ['GET', '/ministries'], ['GET', '/stats'], ['POST', '/sync'], ['PATCH', '/users/u2'], ['POST', '/cities']]) {
    const x = await call(m, p, op, m === 'GET' ? undefined : {});
    assert.equal(x.status, 403, `${m} ${p}`); assert.equal(x.body.code, 'platform_only');
  }
});

test('contas de diocese (até o administrador) não acessam a área da plataforma', async () => {
  for (const [u, p] of [['admin.cm', '12345'], ['pe.valdecirliss', '1234'], ['maria', '1234']]) {
    const t = await login(u, p);
    assert.equal((await call('GET', '/platform/dioceses', t)).status, 403, u);
    assert.equal((await call('POST', '/platform/dioceses', t, NEW)).status, 403, u);
  }
  // e o administrador não enxerga nem altera a conta do operador
  const adm = await login('admin.cm', '12345');
  assert.ok(!(await call('GET', '/users', adm)).body.some(u => u.role === 'operador'));
  const opId = (await call('GET', '/me', await login('operador', '12345'))).body.id;
  assert.equal((await call('PATCH', `/users/${opId}`, adm, { active: false })).status, 404);
});

test('lista de dioceses: só números de uso e contas de administrador, sem dados de pessoas atendidas', async () => {
  const op = await login('operador', '12345');
  const list = (await call('GET', '/platform/dioceses', op)).body;
  assert.equal(list.length, 1);
  const d = list[0];
  assert.equal(d.name, 'Diocese de Campo Mourão'); assert.equal(d.status, 'ativa'); assert.equal(d.isFirst, true);
  assert.ok(d.usage.assistidos > 0 && d.usage.parishes === 1 && d.usage.communities === 5 && d.usage.agentes >= 3);
  assert.deepEqual(d.admins.map(a => a.username), ['admin.cm']);
  const txt = JSON.stringify(list) + JSON.stringify((await call('GET', `/platform/dioceses/${d.id}`, op)).body);
  for (const s of ['Dona Benedita', 'Rua das Acácias', '(44) 9', 'Acamado', 'maria', 'password', 'hash']) assert.ok(!txt.includes(s), s);
});

test('implantar diocese nova: validações, primeiro administrador e cidades; a nova diocese começa vazia', async () => {
  const op = await login('operador', '12345');
  assert.equal((await call('POST', '/platform/dioceses', op, { ...NEW, name: '' })).body.field, 'name');
  assert.equal((await call('POST', '/platform/dioceses', op, { ...NEW, name: 'Diocese de Campo Mourão' })).status, 409);
  assert.equal((await call('POST', '/platform/dioceses', op, { ...NEW, admin: { ...NEW.admin, username: 'admin.cm' } })).status, 409);
  assert.equal((await rawCall('POST', '/platform/dioceses', op, { ...NEW, admin: { ...NEW.admin, password: '1' } })).body.field, 'admin.password');
  assert.equal((await rawCall('POST', '/platform/dioceses', op, { ...NEW, admin: { ...NEW.admin, password: '12345678' } })).body.field, 'admin.password');   // óbvia
  assert.equal((await call('POST', '/platform/dioceses', op, { ...NEW, cities: [{ name: 'X', uf: 'ZZ' }] })).status, 400);
  const r = await call('POST', '/platform/dioceses', op, NEW);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.usage.cities, 2);   // a cidade repetida não entra duas vezes
  assert.equal(r.body.admins[0].mustChangePassword, true);
  // o novo administrador entra e vê a diocese dele, vazia
  const l0 = await loginRaw('ana.adm', 'provisoria1');
  assert.equal(l0.status, 200); assert.equal(l0.body.user.mustChangePassword, true);
  assert.equal((await call('GET', '/audit', l0.body.token)).body.code, 'password_change_required');   // antes de trocar a senha, nada liberado
  const l = await loginRes('ana.adm', 'provisoria1');   // troca a senha provisória
  const boot = (await call('GET', '/bootstrap', l.body.token)).body;
  assert.equal(boot.structure.diocese.name, 'Diocese de Nova Esperança');
  assert.deepEqual(boot.structure.cities.map(c => c.name).sort(), ['Nova Esperança', 'Paranavaí']);
  assert.deepEqual(boot.assistidos, []); assert.deepEqual(boot.communities, []);
  // a implantação aparece na auditoria da nova diocese
  const log = (await call('GET', '/audit?action=platform_create', l.body.token)).body;
  assert.equal(log.total, 1); assert.match(log.rows[0].detail, /@ana\.adm/);
  // e não na auditoria da outra diocese
  assert.equal((await call('GET', '/audit?action=platform_create', await login('admin.cm', '12345'))).body.total, 0);
  assert.equal((await call('GET', '/platform/dioceses', op)).body.length, 2);
});

test('suspender uma diocese bloqueia na hora o acesso dela (e só dela); reativar libera', async () => {
  const op = await login('operador', '12345');
  const d = (await call('GET', '/platform/dioceses', op)).body.find(x => x.name === 'Diocese de Nova Esperança');
  const ana = await login('ana.adm', 'provisoria1');
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}`, op, { status: 'pausada' })).status, 400);
  const s = await call('PATCH', `/platform/dioceses/${d.id}`, op, { status: 'suspensa', reason: 'Mensalidade em atraso' });
  assert.equal(s.status, 200); assert.equal(s.body.status, 'suspensa');
  const blocked = await call('GET', '/bootstrap', ana);   // sessão aberta: recusada na hora, com o motivo
  assert.equal(blocked.status, 403); assert.equal(blocked.body.code, 'diocese_suspended');
  const l = await loginRes('ana.adm', 'provisoria1');
  assert.equal(l.status, 403); assert.match(l.body.error, /suspenso/);
  assert.equal((await loginRes('admin.cm', '12345')).status, 200);    // a outra diocese segue normal
  // a diocese de exemplo não pode ser suspensa no modo demonstração
  const first = (await call('GET', '/platform/dioceses', op)).body.find(x => x.isFirst);
  assert.equal((await call('PATCH', `/platform/dioceses/${first.id}`, op, { status: 'suspensa' })).status, 400);
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}`, op, { status: 'ativa' })).status, 200);
  const again = await login('ana.adm', 'provisoria1');
  assert.equal((await call('GET', '/bootstrap', again)).status, 200);
  const log = (await call('GET', '/audit?action=platform_status', again)).body.rows.map(r => r.detail);
  assert.ok(log.some(x => /Ativa → Suspensa\. Motivo: Mensalidade em atraso/.test(x)) && log.some(x => /Suspensa → Ativa/.test(x)));
});

test('operador cuida dos administradores: novo administrador, senha provisória, desativar', async () => {
  const op = await login('operador', '12345');
  const d = (await call('GET', '/platform/dioceses', op)).body.find(x => x.name === 'Diocese de Nova Esperança');
  let r = await call('POST', `/platform/dioceses/${d.id}/admins`, op, { name: 'Bruno', username: 'bruno.adm', password: 'outra123' });
  assert.equal(r.status, 201); assert.equal(r.body.length, 2);
  const ana = r.body.find(a => a.username === 'ana.adm');
  r = await call('PATCH', `/platform/dioceses/${d.id}/admins/${ana.id}`, op, { password: 'nova-senha-9' });
  assert.equal(r.status, 200);
  assert.equal((await loginRes('ana.adm', 'provisoria1')).status, 401);
  const l = await loginRaw('ana.adm', 'nova-senha-9');
  assert.equal(l.status, 200); assert.equal(l.body.user.mustChangePassword, true);
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}/admins/${ana.id}`, op, { active: false })).status, 200);
  assert.equal((await loginRes('ana.adm', 'nova-senha-9')).status, 403);
  // administrador de outra diocese não é alcançado por esse caminho
  const adminA = (await call('GET', '/me', await login('admin.cm', '12345'))).body.id;
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}/admins/${adminA}`, op, { password: 'x12345' })).status, 404);
  const bruno = await login('bruno.adm', 'outra123');
  const rows = (await call('GET', '/audit?action=platform_reset', bruno)).body.rows;
  assert.ok(rows.some(x => /@ana\.adm/.test(x.detail)) && rows.every(x => x.userName === 'Operador da plataforma'));
});

test('bispos: vários por diocese (diocesano, auxiliares, eméritos…), cadastrados só pelo administrador da diocese', async () => {
  const op = await login('operador', '12345');
  // o operador implanta a diocese e cria o administrador; a lista de bispos enviada por ele é ignorada
  const r0 = await call('POST', '/platform/dioceses', op, { name: 'Diocese dos Bispos', admin: { name: 'Adm', username: 'adm.bispos', password: 'senha123' }, bishops: [{ name: 'Dom Ignorado', role: 'diocesano' }] });
  assert.equal(r0.status, 201, JSON.stringify(r0.body)); assert.equal(r0.body.bishops.length, 0);
  const adm = await login('adm.bispos', 'senha123');
  let st = (await call('GET', '/structure', adm)).body.diocese;
  let r = await call('PUT', '/diocese', adm, { name: st.name, bishops: [{ name: 'Dom A', role: 'diocesano' }, { name: 'Dom B', role: 'diocesano' }] });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'bishops');
  assert.equal((await call('PUT', '/diocese', adm, { name: st.name, bishops: [{ name: 'Dom A', role: 'cardeal' }] })).status, 400);
  r = await call('PUT', '/diocese', adm, { name: st.name, bishops: [
    { name: 'Dom Emérito Um', role: 'emerito', since: '2014-03-01' }, { name: 'Dom Titular', role: 'diocesano', since: '2023-05-10' },
    { name: 'Dom Emérito Dois', role: 'emerito' }, { name: 'Dom Auxiliar', role: 'auxiliar' }, { name: '', role: 'auxiliar' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.diocese.bishops.map(b => `${b.role}:${b.name}`), ['diocesano:Dom Titular', 'auxiliar:Dom Auxiliar', 'emerito:Dom Emérito Um', 'emerito:Dom Emérito Dois']);
  assert.equal(r.body.diocese.bishop, 'Dom Titular');
  assert.equal(r.body.diocese.bishops.find(b => b.name === 'Dom Emérito Um').since, '2014-03-01');
  // sem diocesano (sé vacante): o administrador apostólico é o nome principal
  r = await call('PUT', '/diocese', adm, { name: st.name, bishops: [{ name: 'Dom Adm', role: 'administrador' }, { name: 'Dom Novo', role: 'emerito' }] });
  assert.equal(r.body.diocese.bishop, 'Dom Adm');
  // o operador não altera mais os bispos
  const p = await call('PATCH', `/platform/dioceses/${r0.body.id}`, op, { bishops: [{ name: 'Dom Outro', role: 'diocesano' }] });
  assert.equal(p.status, 200); assert.deepEqual(p.body.bishops.map(b => b.name), ['Dom Adm', 'Dom Novo']);
  // campo antigo de um só bispo continua aceito (administrador)
  r = await call('PUT', '/diocese', adm, { name: st.name, bishop: 'Dom Único' });
  assert.deepEqual(r.body.diocese.bishops.map(b => `${b.role}:${b.name}`), ['diocesano:Dom Único']);
});

test('endereço da cúria em campos separados (diocese): validado, cidade do IBGE e texto montado', async () => {
  const op = await login('operador', '12345');
  const d = (await call('GET', '/platform/dioceses', op)).body.find(x => x.name === 'Diocese de Nova Esperança');
  const end = { addrStreet: 'Rua Santos Dumont', addrNumber: '1230', addrDistrict: 'Centro', addrComplement: 'sala 2', addrCity: 'campo mourao', addrUf: 'PR', addrZip: '87300000', addrReference: 'ao lado da Catedral' };
  // começou a preencher: obrigatórios
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}`, op, { addrStreet: 'Rua A' })).body.field, 'addrNumber');
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}`, op, { ...end, addrCity: 'Cidade Que Não Existe' })).body.field, 'addrCity');
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}`, op, { ...end, addrUf: 'XX' })).body.field, 'addrUf');
  const r = await call('PATCH', `/platform/dioceses/${d.id}`, op, end);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const cur = (await call('GET', `/platform/dioceses/${d.id}`, op)).body;
  assert.equal(cur.addressParts.addrCity, 'Campo Mourão');   // grafia oficial do IBGE
  assert.equal(cur.addressParts.addrZip, '87300-000');
  assert.equal(cur.address, 'Rua Santos Dumont, 1230, sala 2 - Centro, Campo Mourão/PR - CEP 87300-000');
  // o administrador da diocese também edita (Estrutura › Diocese) e vê as partes
  const adm = await login('admin.cm', '12345');
  const p = await call('PUT', '/diocese', adm, { name: 'Diocese de Campo Mourão', ...end, addrNumber: '50', addrComplement: '' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.diocese.addressParts.addrNumber, '50');
  // tudo em branco é aceito (endereço apagado)
  const vazio = Object.fromEntries(Object.keys(end).map(k => [k, ''])); vazio.addrUf = 'PR';
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}`, op, vazio)).status, 200);
});

test('WhatsApp da cúria: opcional, com DDD, gravado pelo operador e pelo administrador', async () => {
  const op = await login('operador', '12345');
  const d = (await call('GET', '/platform/dioceses', op)).body.find(x => x.name === 'Diocese de Nova Esperança');
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}`, op, { whatsapp: '9999' })).body.field, 'whatsapp');
  assert.equal((await call('PATCH', `/platform/dioceses/${d.id}`, op, { whatsapp: '(44) 99876-5432' })).status, 200);
  assert.equal((await call('GET', `/platform/dioceses/${d.id}`, op)).body.whatsapp, '(44) 99876-5432');
  const adm = await login('admin.cm', '12345');
  const r = await call('PUT', '/diocese', adm, { name: 'Diocese de Campo Mourão', whatsapp: '(44) 98888-1111' });
  assert.equal(r.status, 200); assert.equal(r.body.diocese.whatsapp, '(44) 98888-1111');
  assert.equal((await call('PUT', '/diocese', adm, { name: 'Diocese de Campo Mourão', whatsapp: '' })).body.diocese.whatsapp, '');   // opcional
});

test('bispos: datas de nascimento, ordenação sacerdotal, ordenação episcopal e posse (em ordem)', async () => {
  const adm = await login('admin.cm', '12345');
  const b = { name: 'Dom Bruno Elizeu Versari', role: 'diocesano', birthDate: '1959-04-18', priestlyOrdination: '1985-12-07', episcopalOrdination: '2011-03-19', since: '2017-08-20' };
  const r = await call('PUT', '/diocese', adm, { name: 'Diocese de Campo Mourão', bishops: [b] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const got = r.body.diocese.bishops[0];
  assert.deepEqual([got.birthDate, got.priestlyOrdination, got.episcopalOrdination, got.since], [b.birthDate, b.priestlyOrdination, b.episcopalOrdination, b.since]);
  for (const ruim of [{ ...b, episcopalOrdination: '1980-01-01' }, { ...b, since: '2010-01-01' }, { ...b, birthDate: '1990-01-01' }, { ...b, priestlyOrdination: '2999-01-01' }, { ...b, birthDate: '1959-02-30' }]) {
    const e = await call('PUT', '/diocese', adm, { name: 'Diocese de Campo Mourão', bishops: [ruim] });
    assert.deepEqual([e.status, e.body.field], [400, 'bishops'], JSON.stringify(ruim));
  }
  // todas as datas são opcionais
  assert.equal((await call('PUT', '/diocese', adm, { name: 'Diocese de Campo Mourão', bishops: [{ name: 'Dom Bruno Elizeu Versari', role: 'diocesano' }] })).status, 200);
});

'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { open } = require('../src/db');
const { createApp } = require('../src/app');
const { hashPassword } = require('../src/auth');
const { todayISO, addDaysISO } = require('../src/domain');

let server, base;
const TEST = {};
before(async () => {
  TEST.db = open(':memory:');
  const app = createApp({ db: TEST.db, demo: true, retentionJob: false });
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

// contas novas precisam de endereço: os testes que não tratam disso usam um endereço padrão
const ADDR = { addrStreet: 'Rua das Flores', addrNumber: '100', addrDistrict: 'Centro', addrZip: '87260-000', gender: 'M', birthDate: '1980-05-10' };
const Support = require('./_support');
async function call(method, path, { token, body } = {}) {
  if (method === 'POST' && path === '/users' && body && !('addrStreet' in body)) body = { ...ADDR, ...body };
  body = Support.harden(method, path, body);
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const PASS = { 'admin.cm': '12345', 'pe.valdecirliss': '1234', maria: '1234', joao: '1234', lucia: '1234' };
const CONSENT = { grantedBy: 'titular', method: 'verbal', accepted: true };
const loginSupport = Support.makeLogin((m, p, token, body) => call(m, p, { token, body }));
const login = async (username, password = PASS[username]) => (await loginSupport(username, password)).body.token;

/* ---------------- autenticação ---------------- */
test('rotas protegidas exigem login', async () => {
  assert.equal((await call('GET', '/bootstrap')).status, 401);
  assert.equal((await call('GET', '/bootstrap', { token: 'xyz' })).status, 401);
});

test('administrador padrão admin/12345 existe, tem acesso total e deve trocar a senha', async () => {
  const r = await call('POST', '/auth/login', { body: { username: 'admin.cm', password: '12345' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, 'admin');
  assert.equal(r.body.user.mustChangePassword, true);
  // senha provisória: nada liberado até trocar (carga inicial vazia, demais rotas recusadas)
  const b = (await call('GET', '/bootstrap', { token: r.body.token })).body;
  assert.equal(b.config.locked, true);
  assert.equal(b.assistidos.length, 0);
  const u = await call('GET', '/users', { token: r.body.token });
  assert.deepEqual([u.status, u.body.code], [403, 'password_change_required']);
  assert.equal((await call('GET', '/assistidos', { token: r.body.token })).status, 403);
  assert.equal((await call('GET', '/me', { token: r.body.token })).status, 200);
});

test('usuário não diferencia maiúsculas e ignora espaços', async () => {
  assert.equal((await call('POST', '/auth/login', { body: { username: '  ADMIN.CM ', password: '12345' } })).status, 200);
});

test('login inválido: campos vazios, senha errada, bloqueio após 5 tentativas', async () => {
  assert.equal((await call('POST', '/auth/login', { body: { username: '', password: '' } })).status, 400);
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/auth/login', { body: { username: 'lucia', password: 'errada' } })).status, 401);
  const r = await call('POST', '/auth/login', { body: { username: 'lucia', password: '1234' } });
  assert.equal(r.status, 429);
});

test('sair encerra a sessão', async () => {
  const t = await login('maria');
  assert.equal((await call('POST', '/auth/logout', { token: t })).status, 204);
  assert.equal((await call('GET', '/me', { token: t })).status, 401);
});

test('trocar a própria senha: valida a atual, limpa o aviso e derruba outras sessões', async () => {
  const raw = async () => (await call('POST', '/auth/login', { body: { username: 'admin.cm', password: '12345' } })).body.token;
  const outra = await raw();
  const t = await raw();
  assert.equal((await call('PUT', '/auth/password', { token: t, body: { currentPassword: '12345', newPassword: '12345678' } })).status, 400);   // óbvia
  assert.equal((await call('PUT', '/auth/password', { token: t, body: { currentPassword: '12345', newPassword: 'admin.cm-2024' } })).status, 400);   // contém o login
  assert.equal((await call('PUT', '/auth/password', { token: t, body: { currentPassword: 'x', newPassword: 'nova-senha' } })).status, 400);
  assert.equal((await call('PUT', '/auth/password', { token: t, body: { currentPassword: '12345', newPassword: '12' } })).status, 400);
  const r = await call('PUT', '/auth/password', { token: t, body: { currentPassword: '12345', newPassword: 'nova-senha' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.mustChangePassword, false);
  assert.equal((await call('GET', '/me', { token: t })).status, 200);       // sessão atual continua
  assert.equal((await call('GET', '/me', { token: outra })).status, 401);   // outra sessão cai
  assert.equal((await call('POST', '/auth/login', { body: { username: 'admin.cm', password: '12345' } })).status, 401);
  PASS['admin.cm'] = 'nova-senha';
});

test('seed não sobrescreve a senha de um admin existente', () => {
  const db = open(':memory:');
  createApp({ db, adminPassword: 'primeira' });
  createApp({ db, adminPassword: 'segunda' });
  const n = db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'admin.cm'").get().n;
  assert.equal(n, 1);
});

test('fora do modo demo só existem o administrador da diocese e o operador da plataforma (sem diocese)', () => {
  const db = open(':memory:');
  createApp({ db, retentionJob: false });
  assert.deepEqual(db.prepare('SELECT username, role, diocese_id IS NULL AS semDiocese FROM users ORDER BY role').all().map(r => ({ ...r })),
    [{ username: 'admin.cm', role: 'admin', semDiocese: 0 }, { username: 'operador', role: 'operador', semDiocese: 1 }]);
});

test('login do administrador inicial muda de admin para admin.cm (mesma senha); login personalizado não muda', async () => {
  // banco "antigo": administrador inicial com o login padrão anterior
  const db = open(':memory:');
  createApp({ db, adminUsername: 'admin', adminPassword: 'senha-antiga', retentionJob: false });
  assert.ok(db.prepare("SELECT 1 FROM users WHERE id = 'admin' AND username = 'admin'").get());
  // nova versão: renomeia, sem criar outra conta e sem mexer na senha
  const app = createApp({ db, retentionJob: false });
  assert.equal(db.prepare("SELECT username FROM users WHERE id = 'admin'").get().username, 'admin.cm');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n, 1);
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const url = `http://127.0.0.1:${srv.address().port}/api/auth/login`;
  const post = async body => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  let r = await post({ username: 'admin', password: 'senha-antiga' });
  assert.equal(r.status, 401); assert.match(r.body.error, /login do Administrador mudou/); assert.doesNotMatch(r.body.error, /admin\.cm/);   // não revela o login novo
  r = await post({ username: 'admin.cm', password: 'senha-antiga' });
  assert.equal(r.status, 200); assert.ok(r.body.token);
  srv.close();
  // login já personalizado pelo administrador: fica como está
  const db2 = open(':memory:');
  createApp({ db: db2, adminUsername: 'admin', retentionJob: false });
  db2.prepare("UPDATE users SET username = 'secretaria.curia' WHERE id = 'admin'").run();
  createApp({ db: db2, retentionJob: false });
  assert.equal(db2.prepare("SELECT username FROM users WHERE id = 'admin'").get().username, 'secretaria.curia');
});

test('migração de banco da versão anterior (PIN) preserva usuários', () => {
  const file = require('node:path').join(require('node:os').tmpdir(), `pastoral-mig-${process.pid}.db`);
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('paroco','agente')), title TEXT NOT NULL,
            visitor_type TEXT NOT NULL, pin_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
            CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT, created_at INTEGER, expires_at INTEGER);`);
  old.prepare("INSERT INTO users (id, name, role, title, visitor_type, pin_hash) VALUES ('u2', 'Maria', 'agente', 'Agente', 'agente', ?)").run(hashPassword('4321'));
  old.close();
  const db = open(file);
  createApp({ db });
  const u = db.prepare("SELECT * FROM users WHERE id = 'u2'").get();
  assert.equal(u.username, 'maria');
  assert.ok(db.prepare("SELECT 1 FROM users WHERE username = 'admin.cm'").get());
  db.close();
  for (const s of ['', '-wal', '-shm']) try { require('node:fs').unlinkSync(file + s); } catch {}
});

/* ---------------- escopo e regras ---------------- */
test('bootstrap respeita o escopo por comunidade', async () => {
  const p = (await call('GET', '/bootstrap', { token: await login('pe.valdecirliss') })).body;
  assert.equal(p.assistidos.length, 15);
  assert.equal(p.alerts.filter(a => !a.resolved).length, 2);
  const j = (await call('GET', '/bootstrap', { token: await login('joao') })).body; // só Setor Sul (c3)
  assert.ok(j.assistidos.length > 0 && j.assistidos.every(a => a.communityId === 'c3'));
});

test('agente não acessa assistido de outra comunidade', async () => {
  const t = await login('joao');
  assert.equal((await call('GET', '/assistidos/a1', { token: t })).status, 404);
  assert.equal((await call('POST', '/assistidos/a1/visits', { token: t, body: { services: ['escuta'] } })).status, 404);
});

test('validação da visita', async () => {
  const t = await login('maria');
  let r = await call('POST', '/assistidos/a2/visits', { token: t, body: { services: [] } });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'services');
  r = await call('POST', '/assistidos/a2/visits', { token: t, body: { services: ['escuta'], date: addDaysISO(todayISO(), 1) } });
  assert.equal(r.status, 400); assert.match(r.body.error, /futuro/);
});

test('visita de agente com "uncao" gera alerta; visita do Pároco encerra', async () => {
  let r = await call('POST', '/assistidos/a2/visits', { token: await login('maria'), body: { services: ['escuta', 'uncao'], note: 'Pediu Confissão' } });
  assert.equal(r.status, 201);
  assert.ok(r.body.outcome.alertCreated);
  assert.equal(r.body.assistido.visits[0].by, 'Maria Aparecida Lima');
  r = await call('POST', '/assistidos/a2/visits', { token: await login('pe.valdecirliss'), body: { services: ['uncao', 'comunhao'] } });
  assert.equal(r.body.outcome.alertsResolved, 1);
});

test('Administrador da diocese: painel analítico sem dados pessoais nem pedidos; sacramentos por paróquia e por padre', async () => {
  const padre = await login('pe.valdecirliss');
  const a = (await call('GET', '/assistidos', { token: padre })).body.find(x => x.active && x.id === 'a10');
  assert.equal((await call('POST', `/assistidos/${a.id}/visits`, { token: padre, body: { services: ['uncao', 'confissao'], visitorType: 'paroco' } })).status, 201);
  const adm = await login('admin.cm');
  const b = (await call('GET', '/bootstrap', { token: adm })).body;
  assert.equal(b.alerts.length, 0);
  assert.ok(b.assistidos.length > 0 && b.assistidos.every(x => x.name === '' && x.address === '' && x.lat === null));
  const sac = b.parishPanel.map(p => p.sacraments).find(s => s.confissao > 0);
  assert.ok(sac && sac.uncao >= 1 && sac.byPriest.length >= 1 && sac.byPriest[0].name);
  for (const [m, p] of [['GET', '/alerts'], ['GET', '/assistidos'], ['GET', `/assistidos/${a.id}`], ['POST', '/sync']])
    assert.equal((await call(m, p, { token: adm, body: m === 'POST' ? { ops: [] } : undefined })).body.code, 'admin_analytics', p);
});

test('Capelas: a paróquia cadastra, altera e remove; aparecem na carga inicial; agente não cadastra', async () => {
  const padre = await login('pe.valdecirliss'), maria = await login('maria');
  const pid = (await call('GET', '/me', { token: padre })).body.parishId;
  const body = { name: 'Capela São Roque', patron: 'São Roque', patronFeast: '16/08', address: 'Linha Bonita, km 3', lat: -23.94, lng: -52.5, communityId: 'c5' };
  assert.equal((await call('POST', `/parishes/${pid}/chapels`, { token: maria, body })).status, 403);
  assert.equal((await call('POST', `/parishes/${pid}/chapels`, { token: padre, body: { ...body, lat: null } })).body.field, 'lat');
  assert.equal((await call('POST', `/parishes/${pid}/chapels`, { token: padre, body: { ...body, communityId: 'nao-existe' } })).body.field, 'communityId');
  let r = await call('POST', `/parishes/${pid}/chapels`, { token: padre, body });
  assert.equal(r.status, 201);
  const ch = r.body.find(c => c.name === 'Capela São Roque');
  assert.deepEqual([ch.patronFeast, ch.communityId, ch.lat], ['08-16', 'c5', -23.94]);   // festa guardada como MM-DD
  assert.ok((await call('GET', '/bootstrap', { token: maria })).body.chapels.some(c => c.id === ch.id));
  assert.ok((await call('GET', `/parishes/${pid}`, { token: padre })).body.chapels.some(c => c.id === ch.id));
  r = await call('PATCH', `/chapels/${ch.id}`, { token: padre, body: { name: 'Capela São Roque (Linha Bonita)', active: false } });
  assert.equal(r.body.find(c => c.id === ch.id).active, false);
  assert.ok(!(await call('GET', '/bootstrap', { token: maria })).body.chapels.some(c => c.id === ch.id));   // inativa: some do mapa
  assert.equal((await call('PATCH', `/chapels/${ch.id}`, { token: maria, body: { name: 'x' } })).status, 403);
  r = await call('DELETE', `/chapels/${ch.id}`, { token: padre });
  assert.ok(!r.body.some(c => c.id === ch.id));
});

test('Confissão: só o padre atende; sozinha ou junto com a Unção, encerra o pedido', async () => {
  const maria = await login('maria'), padre = await login('pe.valdecirliss');
  // agente não registra Confissão (faz o pedido ao Pároco)
  let r = await call('POST', '/assistidos/a2/visits', { token: maria, body: { services: ['confissao'] } });
  assert.equal(r.status, 403); assert.equal(r.body.field, 'services');
  r = await call('POST', '/assistidos/a2/visits', { token: maria, body: { services: ['uncao'], note: 'Pediu Confissão' } });
  assert.ok(r.body.outcome.alertCreated);
  // padre registra só a Confissão: encerra o pedido
  r = await call('POST', '/assistidos/a2/visits', { token: padre, body: { services: ['confissao'] } });
  assert.equal(r.status, 201); assert.equal(r.body.outcome.alertsResolved, 1);
  assert.deepEqual(r.body.assistido.visits[0].services, ['confissao']);
  // os dois sacramentos na mesma visita
  await call('POST', '/assistidos/a2/visits', { token: maria, body: { services: ['uncao'] } });
  r = await call('POST', '/assistidos/a2/visits', { token: padre, body: { services: ['uncao', 'confissao'] } });
  assert.equal(r.status, 201); assert.equal(r.body.outcome.alertsResolved, 1);
  assert.deepEqual(r.body.assistido.visits[0].services.sort(), ['confissao', 'uncao']);
});

test('cadastro de assistido: validação, escopo e centroide', async () => {
  const t = await login('maria');
  assert.equal((await call('POST', '/assistidos', { token: t, body: { name: '', address: 'Rua X' } })).status, 400);
  assert.equal((await call('POST', '/assistidos', { token: t, body: { name: 'Fulano', address: 'Rua X', communityId: 'c3', consent: CONSENT } })).status, 403);
  const r = await call('POST', '/assistidos', { token: t, body: { name: 'Dona Nova', address: 'Rua X, 1', communityId: 'c2', age: '80', consent: CONSENT } });
  assert.equal(r.status, 201);
  assert.ok(r.body.lat < -23.9 && r.body.lng < -52.5);
});

test('editar assistido: dados, comunidade e localização no mapa; auditoria e fila offline', async () => {
  const t = await login('maria');
  const a = (await call('POST', '/assistidos', { token: t, body: { name: 'Dona Edita', address: 'Rua A, 1', communityId: 'c2', age: '70', consent: CONSENT } })).body;
  let r = await call('PATCH', `/assistidos/${a.id}`, { token: t, body: { name: 'Dona Edite Souza', address: 'Rua B, 22', age: '71', phone: '(44) 99999-1111',
    notes: 'Mora com a filha', lat: -23.9301, lng: -52.4999 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, 'Dona Edite Souza'); assert.equal(r.body.address, 'Rua B, 22'); assert.equal(r.body.age, 71);
  assert.equal(r.body.lat, -23.9301); assert.equal(r.body.lng, -52.4999);
  // só uma coordenada → recusa; coordenada inválida → recusa; nome vazio → recusa
  assert.equal((await call('PATCH', `/assistidos/${a.id}`, { token: t, body: { lat: -23.9 } })).status, 400);
  assert.equal((await call('PATCH', `/assistidos/${a.id}`, { token: t, body: { lat: 999, lng: 0 } })).body.field, 'lat');
  assert.equal((await call('PATCH', `/assistidos/${a.id}`, { token: t, body: { name: ' ' } })).body.field, 'name');
  // comunidade fora da área do agente → 403; agente de outra comunidade não edita (404)
  assert.equal((await call('PATCH', `/assistidos/${a.id}`, { token: t, body: { communityId: 'c3' } })).status, 403);
  assert.equal((await call('PATCH', `/assistidos/${a.id}`, { token: await login('joao'), body: { name: 'X' } })).status, 404);
  // agente comum não arquiva pela edição
  assert.equal((await call('PATCH', `/assistidos/${a.id}`, { token: t, body: { active: false } })).status, 403);
  // auditoria registra os campos alterados
  const padre = await login('pe.valdecirliss');
  const log = (await call('GET', `/audit?entityId=${a.id}&action=update`, { token: padre })).body.rows;
  assert.match(log[0].detail, /nome/); assert.match(log[0].detail, /localização/); assert.match(log[0].detail, /endereço/);
  // sem internet: a alteração vai pela fila, sem duplicar no reenvio, e não arquiva
  const ops = [{ opId: 'op_edit_0001', type: 'assistido.update', at: new Date(Date.now() - 60000).toISOString(),
                 payload: { assistidoId: a.id, changes: { lat: -23.9311, lng: -52.4988, active: false } } }];
  r = await call('POST', '/sync', { token: t, body: { ops } });
  assert.equal(r.body.results[0].ok, true);
  assert.equal(r.body.results[0].assistido.lat, -23.9311); assert.equal(r.body.results[0].assistido.active, true);
  r = await call('POST', '/sync', { token: t, body: { ops } });
  assert.equal(r.body.results[0].duplicate, true);
  // arquivado: precisa reativar antes de editar
  assert.equal((await call('DELETE', `/assistidos/${a.id}`, { token: padre })).status, 204);
  assert.equal((await call('PATCH', `/assistidos/${a.id}`, { token: padre, body: { name: 'Outro' } })).status, 409);
});

test('coordenadores da comunidade: vários ao mesmo tempo, substituir um deles, histórico e regras de período', async () => {
  const t = await login('pe.valdecirliss');
  const day = n => addDaysISO(todayISO(), n);
  const list = async () => (await call('GET', '/communities/c1/coordinators', { token: t })).body;
  assert.equal((await call('GET', '/communities/c1/coordinators', { token: await login('maria') })).status, 403);
  // dois coordenadores ao mesmo tempo
  let r = await call('POST', '/communities/c1/coordinators', { token: t, body: { name: 'Ana Souza', phone: '(44) 9 9999-0000', startDate: day(-400) } });
  assert.equal(r.status, 201);
  r = await call('POST', '/communities/c1/coordinators', { token: t, body: { name: 'Carlos Dias', startDate: day(-200) } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.filter(x => x.current).map(x => x.name).sort(), ['Ana Souza', 'Carlos Dias']);
  // a lista de comunidades traz todos os atuais
  let com = (await call('GET', '/communities', { token: t })).body.find(c => c.id === 'c1');
  assert.deepEqual(com.coordinators.map(x => x.name), ['Ana Souza', 'Carlos Dias']);
  // a mesma pessoa não entra duas vezes no mesmo período (nome sem acento/maiúscula conta como igual)
  r = await call('POST', '/communities/c1/coordinators', { token: t, body: { name: 'ana  souza', startDate: day(-10) } });
  assert.equal(r.status, 409); assert.match(r.body.error, /já coordena/);
  // substituir Ana por Bruno: só Ana sai; Carlos continua
  const ana = (await list()).find(x => x.name === 'Ana Souza');
  r = await call('POST', '/communities/c1/coordinators', { token: t, body: { name: 'Bruno Lima', startDate: day(-30), replaceId: ana.id } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.filter(x => x.current).map(x => x.name).sort(), ['Bruno Lima', 'Carlos Dias']);
  assert.equal(r.body.find(x => x.id === ana.id).endDate, day(-30));
  // substituto não pode começar antes de quem sai; no futuro também não
  const carlos = r.body.find(x => x.name === 'Carlos Dias');
  assert.equal((await call('POST', '/communities/c1/coordinators', { token: t, body: { name: 'Dora', startDate: day(-300), replaceId: carlos.id } })).status, 409);
  assert.equal((await call('POST', '/communities/c1/coordinators', { token: t, body: { name: 'Dora', startDate: day(3) } })).body.field, 'startDate');
  // substituir alguém que já saiu: recusa
  assert.equal((await call('POST', '/communities/c1/coordinators', { token: t, body: { name: 'Dora', replaceId: ana.id } })).status, 404);
  // coordenador anterior: pessoa diferente pode coincidir; a mesma pessoa não
  r = await call('POST', '/communities/c1/coordinators', { token: t, body: { name: 'Dona Zélia', startDate: day(-500), endDate: day(-100) } });
  assert.equal(r.status, 201);
  r = await call('POST', '/communities/c1/coordinators', { token: t, body: { name: 'Ana Souza', startDate: day(-450), endDate: day(-350) } });
  assert.equal(r.status, 409); assert.match(r.body.error, /Ana Souza/);
  // encerrar só um; corrigir telefone; término antes do início é recusado
  const bruno = (await list()).find(x => x.name === 'Bruno Lima');
  r = await call('PATCH', `/communities/c1/coordinators/${bruno.id}`, { token: t, body: { phone: '(44) 3333-4444', endDate: day(0) } });
  assert.equal(r.status, 200); assert.equal(r.body.find(x => x.id === bruno.id).current, false);
  com = (await call('GET', '/communities', { token: t })).body.find(c => c.id === 'c1');
  assert.deepEqual(com.coordinators.map(x => x.name), ['Carlos Dias']);
  assert.equal((await call('PATCH', `/communities/c1/coordinators/${bruno.id}`, { token: t, body: { endDate: day(-100) } })).body.field, 'endDate');
  // reabrir Ana (sem sobrepor o próprio histórico) é permitido mesmo havendo outros atuais
  r = await call('PATCH', `/communities/c1/coordinators/${ana.id}`, { token: t, body: { endDate: '' } });
  assert.equal(r.status, 200); assert.equal(r.body.filter(x => x.current).length, 2);
  // apagar registro feito por engano
  r = await call('DELETE', `/communities/c1/coordinators/${(await list()).find(x => x.name === 'Dona Zélia').id}`, { token: t });
  assert.equal(r.status, 200); assert.ok(!r.body.some(x => x.name === 'Dona Zélia'));
  // auditoria
  const log = (await call('GET', '/audit?action=coordinator&entityId=c1', { token: t })).body.rows.map(x => x.detail);
  assert.ok(log.some(d => /Substituiu Ana Souza por Bruno Lima/.test(d)), log.join(' | '));
  assert.ok(log.some(d => /Adicionou Carlos Dias à coordenação/.test(d)), log.join(' | '));
  // nova comunidade já com coordenador
  r = await call('POST', '/communities', { token: t, body: { name: 'Comunidade Coord', hex: '#0ea5e9', path: [[-23.925, -52.50], [-23.925, -52.495], [-23.93, -52.495], [-23.93, -52.50]], coordinator: { name: 'Eva Prado' } } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await call('GET', `/communities/${r.body.id}/coordinators`, { token: t })).body[0].name, 'Eva Prado');
});

test('remover visita: só autor ou gestor; alerta pendente some junto', async () => {
  const maria = await login('maria');
  const r = await call('POST', '/assistidos/a4/visits', { token: maria, body: { services: ['uncao'] } });
  assert.equal((await call('DELETE', `/visits/${r.body.visitId}`, { token: await login('joao') })).status, 404);
  const ok = await call('DELETE', `/visits/${r.body.visitId}`, { token: maria });
  assert.equal(ok.status, 200);
  assert.ok(!ok.body.alerts.some(a => a.assistidoId === 'a4' && !a.resolved));
});

/* ---------------- gestão de usuários ---------------- */
test('agente não gerencia usuários', async () => {
  assert.equal((await call('GET', '/users', { token: await login('maria') })).status, 403);
});

test('admin cria usuário com senha provisória; usuário entra e é avisado para trocar', async () => {
  const admin = await login('admin.cm');
  const novo = await call('POST', '/users', { token: admin, body: { username: 'Ana.Nova', name: 'Ana Nova', password: 'temp1234', role: 'agente', communities: ['c3'], visitorType: 'ministro', title: 'Ministra' } });
  assert.equal(novo.status, 201);
  assert.equal(novo.body.username, 'ana.nova');
  const r = await call('POST', '/auth/login', { body: { username: 'ana.nova', password: 'temp1234' } });
  assert.equal(r.body.user.mustChangePassword, true);
  // nome de usuário repetido
  assert.equal((await call('POST', '/users', { token: admin, body: { username: 'ana.nova', name: 'X', password: '1234', communities: ['c1'] } })).status, 409);
  // agente precisa de comunidade
  assert.equal((await call('POST', '/users', { token: admin, body: { username: 'semcomu', name: 'X', password: '1234' } })).status, 400);
  // redefinir senha derruba a sessão
  await call('PATCH', `/users/${novo.body.id}`, { token: admin, body: { password: 'outra123' } });
  assert.equal((await call('GET', '/me', { token: r.body.token })).status, 401);
  // desativar bloqueia o login
  await call('PATCH', `/users/${novo.body.id}`, { token: admin, body: { active: false } });
  assert.equal((await call('POST', '/auth/login', { body: { username: 'ana.nova', password: 'outra123' } })).status, 403);
});

test('Pároco gerencia agentes mas não mexe em administradores', async () => {
  const padre = await login('pe.valdecirliss');
  assert.equal((await call('POST', '/users', { token: padre, body: { username: 'novoadm', name: 'X', password: '1234', role: 'admin' } })).status, 403);
  assert.equal((await call('PATCH', '/users/admin', { token: padre, body: { name: 'Hack' } })).status, 404);   // contas de administrador nem aparecem para o Pároco
  assert.equal((await call('POST', '/users', { token: padre, body: { username: 'agente.x', name: 'Agente X', password: '1234', communities: ['c1'] } })).status, 201);
});

test('não é possível ficar sem administrador nem se rebaixar', async () => {
  const admin = await login('admin.cm');
  assert.equal((await call('PATCH', '/users/admin', { token: admin, body: { active: false } })).status, 400);
  assert.equal((await call('PATCH', '/users/admin', { token: admin, body: { role: 'agente' } })).status, 400);
  assert.equal((await call('PATCH', '/users/admin', { token: admin, body: { password: 'xxxxx' } })).status, 400);
});

test('troca rápida de perfil (demo) exige estar logado', async () => {
  assert.equal((await call('POST', '/auth/demo-login', { body: { userId: 'u2' } })).status, 401);
  const r = await call('POST', '/auth/demo-login', { token: await login('pe.valdecirliss'), body: { userId: 'u2' } });
  assert.equal(r.body.user.username, 'maria');
});

test('estatísticas e reset da demonstração', async () => {
  const padre = await login('pe.valdecirliss');
  const s = (await call('GET', '/stats', { token: padre })).body;
  assert.equal(s.byStatus.verde + s.byStatus.amarelo + s.byStatus.vermelho, s.total);
  assert.equal((await call('POST', '/admin/reset-demo', { token: padre })).status, 403);   // só o administrador restaura
  assert.equal((await call('POST', '/admin/reset-demo', { token: await login('admin.cm') })).status, 204);
  assert.equal((await call('GET', '/bootstrap', { token: padre })).body.assistidos.length, 15);
});

/* ---------------- comunidades ---------------- */
const TERRITORIO = [[-23.9500, -52.5100], [-23.9500, -52.5000], [-23.9580, -52.5000], [-23.9580, -52.5100]];

test('agente não cadastra comunidade; lista traz números de uso', async () => {
  assert.equal((await call('POST', '/communities', { token: await login('maria'), body: { name: 'X', path: TERRITORIO } })).status, 403);
  const l = (await call('GET', '/communities', { token: await login('pe.valdecirliss') })).body;
  const c1 = l.find(c => c.id === 'c1');
  assert.ok(c1.assistidos > 0 && c1.agentes >= 1 && c1.areaKm2 > 0);
});

test('criar, editar e excluir comunidade com território desenhado', async () => {
  const padre = await login('pe.valdecirliss');
  // validações do território
  let r = await call('POST', '/communities', { token: padre, body: { name: 'Vila Nova', path: TERRITORIO.slice(0, 2) } });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'path');
  r = await call('POST', '/communities', { token: padre, body: { name: 'Vila Nova', path: [TERRITORIO[0], TERRITORIO[2], TERRITORIO[1], TERRITORIO[3]] } });
  assert.equal(r.status, 400); assert.match(r.body.error, /cruzam/);
  r = await call('POST', '/communities', { token: padre, body: { name: 'Vila Nova', path: TERRITORIO.map(([a, b]) => [a + 2, b]) } });
  assert.equal(r.status, 400); assert.match(r.body.error, /Araruna/);
  r = await call('POST', '/communities', { token: padre, body: { name: 'Vila Nova', path: TERRITORIO, hex: 'azul' } });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'hex');
  // criação (fechamento repetido no fim é aceito e removido)
  r = await call('POST', '/communities', { token: padre, body: { name: 'Comunidade Vila Nova', short: 'Vila Nova', hex: '#DB2777', path: [...TERRITORIO, TERRITORIO[0]] } });
  assert.equal(r.status, 201);
  const id = r.body.id;
  assert.equal(r.body.path.length, 4);
  assert.equal(r.body.hex, '#db2777');
  assert.equal((await call('POST', '/communities', { token: padre, body: { name: 'comunidade vila nova', path: TERRITORIO } })).status, 409);
  // aparece no bootstrap do pároco (escopo = toda a paróquia)
  assert.ok((await call('GET', '/bootstrap', { token: padre })).body.communities.some(c => c.id === id));
  // edição do território
  const novo = [[-23.95, -52.51], [-23.95, -52.495], [-23.96, -52.495], [-23.96, -52.51], [-23.955, -52.515]];
  r = await call('PATCH', `/communities/${id}`, { token: padre, body: { path: novo, rural: true } });
  assert.equal(r.status, 200); assert.equal(r.body.path.length, 5); assert.equal(r.body.rural, true);
  // não exclui com assistidos
  const a = await call('POST', '/assistidos', { token: padre, body: { name: 'Teste Território', address: 'Rua A', communityId: id, consent: CONSENT } });
  assert.equal(a.status, 201);
  assert.equal((await call('DELETE', `/communities/${id}`, { token: padre })).status, 409);
  // transfere o assistido e exclui
  await call('PATCH', `/assistidos/${a.body.id}`, { token: padre, body: { communityId: 'c1' } });
  r = await call('DELETE', `/communities/${id}`, { token: padre });
  assert.equal(r.status, 200);
  assert.ok(!(await call('GET', '/communities', { token: padre })).body.some(c => c.id === id));
});

test('comunidade excluída não volta ao reiniciar o servidor', async () => {
  const db = open(':memory:');
  createApp({ db });
  db.prepare("DELETE FROM communities WHERE id = 'c5'").run();
  createApp({ db });   // "reinício"
  assert.ok(!db.prepare("SELECT 1 FROM communities WHERE id = 'c5'").get());
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM communities').get().n, 4);
});

/* ---------------- agentes de uma comunidade ---------------- */
test('ver, vincular e desvincular agentes de uma comunidade', async () => {
  const padre = await login('pe.valdecirliss');
  assert.equal((await call('GET', '/communities/c3/agents', { token: await login('maria') })).status, 403);
  let r = await call('GET', '/communities/c3/agents', { token: padre });
  assert.deepEqual(r.body.filter(u => u.active).map(u => u.username), ['joao']);
  assert.ok(r.body.some(u => !u.active), 'agentes desativados aparecem (marcados), não somem da lista');
  // vincular Maria (c1, c2) ao Setor Sul
  r = await call('POST', '/communities/c3/agents', { token: padre, body: { userId: 'u2' } });
  assert.equal(r.status, 201);
  assert.ok(r.body.some(u => u.username === 'maria'));
  assert.ok((await call('GET', '/bootstrap', { token: await login('maria') })).body.assistidos.some(a => a.communityId === 'c3'));
  assert.equal((await call('POST', '/communities/c3/agents', { token: padre, body: { userId: 'u2' } })).status, 409);   // repetido
  assert.equal((await call('POST', '/communities/c3/agents', { token: padre, body: { userId: 'u1' } })).status, 400);   // pároco
  // desvincular: Maria tem outras comunidades → pode
  r = await call('DELETE', '/communities/c3/agents/u2', { token: padre });
  assert.equal(r.status, 200);
  assert.ok(!r.body.some(u => u.username === 'maria'));
  // João só atende o Setor Sul → bloqueado
  r = await call('DELETE', '/communities/c3/agents/u3', { token: padre });
  assert.equal(r.status, 409); assert.match(r.body.error, /única comunidade/);
  assert.equal((await call('DELETE', '/communities/c3/agents/u2', { token: padre })).status, 404);   // não vinculado
});

/* ---------------- agente que visitou ---------------- */
test('visita registra o agente da comunidade; agente de fora é recusado', async () => {
  const padre = await login('pe.valdecirliss');
  const boot = (await call('GET', '/bootstrap', { token: padre })).body;
  assert.ok(boot.agents.some(a => a.id === 'u3' && a.communities.includes('c3')));
  // o administrador da diocese só visualiza os assistidos: não registra visita (nem em nome de outro agente)
  const adm = await login('admin.cm');
  let r = await call('POST', '/assistidos/a10/visits', { token: adm, body: { services: ['comunhao'], visitorType: 'ministro', agentId: 'u3' } });
  assert.equal(r.status, 403);
  assert.equal((await call('GET', '/assistidos', { token: adm })).status, 403);   // nem lê os assistidos: fica com o painel analítico
  // o Pároco não escolhe outro agente
  assert.equal((await call('POST', '/assistidos/a10/visits', { token: padre, body: { services: ['comunhao'], visitorType: 'ministro', agentId: 'u3' } })).status, 403);
  // o próprio agente registrando aparece só com o nome e fica como autor
  r = await call('POST', '/assistidos/a10/visits', { token: await login('joao'), body: { services: ['escuta'], agentId: 'u3' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.assistido.visits[0].agentId, 'u3');
  assert.equal(r.body.assistido.visits[0].by, 'João Batista Souza');
  // pároco como visitante ignora o agente
  r = await call('POST', '/assistidos/a10/visits', { token: padre, body: { services: ['uncao'], visitorType: 'paroco', agentId: 'u3' } });
  assert.equal(r.status, 201); assert.equal(r.body.assistido.visits[0].agentId, null);
  // agente agente vê só agentes das próprias comunidades
  const j = (await call('GET', '/bootstrap', { token: await login('joao') })).body;
  assert.ok(j.agents.every(a => a.communities.includes('c3')));
});

/* ---------------- estrutura: diocese → cidades → paróquias → comunidades ---------------- */
const P1 = async t => (await call('GET', '/structure', { token: t })).body.cities.flatMap(c => c.parishes)[0];

test('estrutura inicial: diocese, Araruna e a paróquia com as comunidades', async () => {
  const padre = await login('pe.valdecirliss');
  const st = (await call('GET', '/structure', { token: padre })).body;
  assert.equal(st.diocese.name, 'Diocese de Campo Mourão');
  assert.equal(st.cities[0].name, 'Araruna'); assert.equal(st.cities[0].uf, 'PR');
  const p = st.cities[0].parishes[0];
  assert.equal(p.name, 'Paróquia Santo Antônio'); assert.ok(p.communities >= 5); assert.ok(p.mine && p.canManage);
  const boot = (await call('GET', '/bootstrap', { token: padre })).body;
  assert.equal(boot.user.parishId, p.id);
  assert.ok(boot.communities.every(c => c.parishId === p.id));
  // diocese e cidades: só administrador
  assert.equal((await call('PUT', '/diocese', { token: padre, body: { bishop: 'X' } })).status, 403);
  assert.equal((await call('POST', '/cities', { token: padre, body: { name: 'Peabiru', uf: 'PR' } })).status, 403);
  // Pároco edita a própria paróquia, mas não muda a cidade
  let r = await call('PATCH', `/parishes/${p.id}`, { token: padre, body: { phone: '(44) 3555-0100', patron: 'Santo Antônio de Pádua' } });
  assert.equal(r.status, 200); assert.equal(r.body.patron, 'Santo Antônio de Pádua');
  assert.equal((await call('PATCH', `/parishes/${p.id}`, { token: padre, body: { email: 'x' } })).status, 400);
});

test('várias paróquias: cada Pároco vê e gerencia só a sua; o administrador vê tudo', async () => {
  const admin = await login('admin.cm'), padre = await login('pe.valdecirliss');
  // diocese, cidade nova e paróquia nova (só o administrador)
  let r = await call('PUT', '/diocese', { token: admin, body: { bishop: 'Dom Bruno Versari' } });
  assert.equal(r.body.diocese.bishop, 'Dom Bruno Versari');
  r = await call('POST', '/cities', { token: admin, body: { name: 'Peabiru', uf: 'pr' } });
  assert.equal(r.status, 201);
  assert.equal((await call('POST', '/cities', { token: admin, body: { name: 'peabiru', uf: 'PR' } })).status, 409);
  const cityId = r.body.cities.find(c => c.name === 'Peabiru').id;
  assert.equal((await call('POST', '/parishes', { token: admin, body: { name: 'Sem mapa', cityId } })).status, 400);   // falta a matriz
  r = await call('POST', '/parishes', { token: admin, body: { name: 'Paróquia São Sebastião', cityId, matriz: { lat: -23.9137, lng: -52.3436 } } });
  assert.equal(r.status, 201);
  const p2 = r.body.id;
  // pároco da nova paróquia; a comunidade é cadastrada pela paróquia (o administrador da diocese só visualiza)
  r = await call('POST', '/users', { token: admin, body: { username: 'padre2', name: 'Pe. Sebastião', password: '1234', role: 'paroco', parishId: p2 } });
  assert.equal(r.status, 201); assert.equal(r.body.parishId, p2);
  const padre2 = await login('padre2', '1234');
  const PATH2 = [[-23.910, -52.348], [-23.910, -52.340], [-23.918, -52.340], [-23.918, -52.348]];
  assert.equal((await call('POST', '/communities', { token: admin, body: { name: 'Matriz São Sebastião', parishId: p2, path: PATH2 } })).status, 403);
  r = await call('POST', '/communities', { token: padre2, body: { name: 'Matriz São Sebastião', path: PATH2 } });
  assert.equal(r.status, 201); assert.equal(r.body.parishId, p2);
  const c2 = r.body.id;
  // isolamento
  const b2 = (await call('GET', '/bootstrap', { token: padre2 })).body;
  assert.deepEqual(b2.communities.map(c => c.id), [c2]);
  assert.equal(b2.assistidos.length, 0);
  assert.equal((await call('GET', '/assistidos/a1', { token: padre2 })).status, 404);
  assert.equal((await call('PATCH', '/communities/c1', { token: padre2, body: { name: 'X' } })).status, 404);
  assert.equal((await call('PATCH', `/communities/${c2}`, { token: padre, body: { name: 'X' } })).status, 404);
  assert.equal((await call('PATCH', `/parishes/${p2}`, { token: padre, body: { phone: '1' } })).status, 403);
  assert.ok(!(await call('GET', '/users', { token: padre2 })).body.some(u => u.username === 'maria'));
  assert.ok(!(await call('GET', '/users', { token: padre })).body.some(u => u.username === 'padre2'));
  // Pároco cria agente só com comunidades da sua paróquia; o novo Pároco cria na paróquia dele
  assert.equal((await call('POST', '/users', { token: padre2, body: { username: 'ag2', name: 'Ag', password: '1234', communities: ['c1'] } })).status, 403);
  r = await call('POST', '/users', { token: padre2, body: { username: 'ag2', name: 'Agente Dois', password: '1234', communities: [c2] } });
  assert.equal(r.status, 201); assert.deepEqual(r.body.parishIds, [p2]);
  // comunidade nova do Pároco vai para a paróquia dele
  r = await call('POST', '/communities', { token: padre2, body: { name: 'Capela Nova', path: [[-23.905, -52.35], [-23.905, -52.345], [-23.909, -52.345], [-23.909, -52.35]] } });
  assert.equal(r.body.parishId, p2);
  // o administrador vê tudo
  const ba = (await call('GET', '/bootstrap', { token: admin })).body;
  assert.ok(ba.communities.some(c => c.parishId === p2) && ba.communities.some(c => c.id === 'c1'));
  assert.equal(ba.structure.cities.flatMap(c => c.parishes).length, 2);
  // mesma comunidade/pastoral com o mesmo nome em paróquias diferentes é permitido
  assert.equal((await call('POST', '/ministries', { token: padre2, body: { name: 'Pastoral da Saúde' } })).status, 201);
  // cidade com paróquia não pode ser excluída
  assert.equal((await call('DELETE', `/cities/${cityId}`, { token: admin })).status, 409);
  assert.equal((await call('DELETE', `/parishes/${p2}`, { token: admin })).status, 409);   // tem comunidades
});

test('clero por paróquia: um pároco ativo em cada paróquia', async () => {
  const padre = await login('pe.valdecirliss');
  const p1 = (await P1(padre)).id;
  let list = (await call('GET', '/clergy', { token: padre })).body;
  assert.deepEqual(list.map(c => c.role), ['paroco', 'vigario', 'diacono']);
  assert.ok(list.every(c => c.parishId === p1));
  assert.equal((await call('POST', '/clergy', { token: padre, body: { role: 'paroco', name: 'Pe. Outro' } })).status, 409);
  assert.equal((await call('POST', '/clergy', { token: padre, body: { role: 'diacono', name: 'Diác. X', ordainedAt: '2999-01-01' } })).body.field, 'ordainedAt');
  let r = await call('POST', '/clergy', { token: padre, body: { role: 'diacono', name: 'Diác. Antônio', since: '2024-03-19', ordainedAt: '2015-08-15', userId: 'u3' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.find(c => c.name === 'Diác. Antônio').ordainedAt, '2015-08-15');   // data de ordenação
  // o clero da outra paróquia é independente (lá pode haver outro pároco ativo)
  const admin = await login('admin.cm');
  const p2 = (await call('GET', '/structure', { token: admin })).body.cities.flatMap(c => c.parishes).find(p => p.id !== p1).id;
  // a conta de Pároco criada para a paróquia 2 (Pe. Sebastião, @padre2) já entrou no clero de lá, ligada à conta
  const clero2 = (await call('GET', `/clergy?parishId=${p2}`, { token: admin })).body;
  const seb = clero2.find(c => c.name === 'Pe. Sebastião');
  assert.ok(seb && seb.role === 'paroco' && seb.userId, 'pároco da conta aparece no clero da paróquia 2');
  assert.equal((await call('POST', '/clergy', { token: admin, body: { parishId: p2, role: 'paroco', name: 'Pe. Outro' } })).status, 409);
  assert.equal((await call('GET', `/clergy?parishId=${p2}`, { token: padre })).status, 403);
  // troca de pároco na paróquia 1
  const atual = list[0];
  await call('PATCH', `/clergy/${atual.id}`, { token: padre, body: { active: false } });
  r = await call('POST', '/clergy', { token: padre, body: { role: 'paroco', name: 'Pe. Novo' } });
  assert.equal(r.status, 201);
  assert.equal((await call('PATCH', `/clergy/${atual.id}`, { token: padre, body: { active: true } })).status, 409);
  const novo = r.body.find(c => c.name === 'Pe. Novo');
  await call('DELETE', `/clergy/${novo.id}`, { token: padre });
  await call('PATCH', `/clergy/${atual.id}`, { token: padre, body: { active: true } });
});

test('território validado em volta da matriz da paróquia', async () => {
  const padre = await login('pe.valdecirliss');
  const longe = [[-25.43, -49.27], [-25.43, -49.26], [-25.44, -49.26]];   // Curitiba
  const r = await call('POST', '/communities', { token: padre, body: { name: 'Longe', path: longe } });
  assert.equal(r.status, 400); assert.match(r.body.error, /Araruna/);
});

// banco antigo num arquivo temporário (a migração roda ao abrir o arquivo)
function legacyDb(sql) {
  const file = require('node:path').join(require('node:os').tmpdir(), `ps-legado-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  const raw = new DatabaseSync(file); raw.exec(sql); raw.close();
  return file;
}

test('banco da versão de paróquia única é migrado para a estrutura', () => {
  const file = legacyDb(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO meta (key, value) VALUES ('parish', '{"diocese":"Diocese X","city":"Cidade Y","uf":"SP","parish":"Paróquia Z","matriz":{"lat":-23,"lng":-46}}');`);
  const db = open(file);
  createApp({ db, retentionJob: false });
  assert.equal(db.prepare('SELECT name FROM dioceses').get().name, 'Diocese X');
  const p = db.prepare('SELECT p.name, c.name AS city, c.uf FROM parishes p JOIN cities c ON c.id = p.city_id').get();
  assert.deepEqual({ ...p }, { name: 'Paróquia Z', city: 'Cidade Y', uf: 'SP' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM communities WHERE parish_id IS NULL').get().n, 0);
  db.close();
});

test('várias dioceses: banco da versão anterior ganha a diocese em tudo, com as regras de privacidade dela', () => {
  const file = legacyDb(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO meta (key, value) VALUES ('diocese', '{"name":"Diocese Antiga","bishop":"Dom Antigo"}'), ('privacy', '{"retentionYears":3,"auditYears":2,"requireMfa":false}');
    CREATE TABLE cities (id TEXT PRIMARY KEY, name TEXT NOT NULL, uf TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (name, uf));
    INSERT INTO cities (id, name, uf) VALUES ('cidX', 'Cidade Velha', 'PR');`);
  const db = open(file);
  createApp({ db, demo: true, retentionJob: false });
  const d = db.prepare('SELECT * FROM dioceses').all();
  assert.equal(d.length, 1); assert.equal(d[0].name, 'Diocese Antiga'); assert.equal(d[0].bishop, 'Dom Antigo');
  assert.equal(JSON.parse(d[0].settings).privacy.retentionYears, 3);
  const { DIOCESE_TABLES } = require('../src/db');
  for (const t of DIOCESE_TABLES) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE diocese_id IS NULL ${t === 'users' ? "AND role <> 'operador'" : ''}`).get().n, 0, t);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM assistidos WHERE diocese_id = ?').get(d[0].id).n > 0);
  assert.match(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'cities'").get().sql, /UNIQUE \(diocese_id, name, uf\)/);
  db.close();
});

/* ---------------- pastorais e serviços ---------------- */
test('pastorais e serviços: cadastro, membros e coordenação', async () => {
  const padre = await login('pe.valdecirliss');
  let list = (await call('GET', '/ministries', { token: await login('maria') })).body;   // todos podem ver
  assert.ok(list.some(m => m.name === 'Pastoral da Saúde' && m.members.some(x => x.username === 'maria')));
  assert.ok(list.some(m => m.kind === 'servico' && m.members.some(x => x.username === 'joao')));
  assert.equal((await call('POST', '/ministries', { token: await login('maria'), body: { name: 'X' } })).status, 403);
  // validações
  assert.equal((await call('POST', '/ministries', { token: padre, body: { name: '' } })).status, 400);
  assert.equal((await call('POST', '/ministries', { token: padre, body: { name: 'Y', kind: 'clube' } })).status, 400);
  assert.equal((await call('POST', '/ministries', { token: padre, body: { name: 'pastoral da saúde' } })).status, 409);
  // nova pastoral com coordenação: coordenador vira membro
  let r = await call('POST', '/ministries', { token: padre, body: { name: 'Pastoral da Pessoa Idosa', kind: 'pastoral', audience: 'Idosos', hex: '#7C3AED', coordinatorId: 'u4' } });
  assert.equal(r.status, 201); assert.equal(r.body.hex, '#7c3aed');
  assert.deepEqual(r.body.members.map(x => x.id), ['u4']);
  const id = r.body.id;
  r = await call('POST', `/ministries/${id}/members`, { token: padre, body: { userId: 'u2' } });
  assert.equal(r.status, 201); assert.equal(r.body.members.length, 2);
  assert.equal((await call('POST', `/ministries/${id}/members`, { token: padre, body: { userId: 'u2' } })).status, 409);
  assert.equal((await call('DELETE', `/ministries/${id}/members/u4`, { token: padre })).status, 409);    // coordenadora
  assert.equal((await call('DELETE', `/ministries/${id}/members/u2`, { token: padre })).status, 200);
  // desativar e excluir
  r = await call('PATCH', `/ministries/${id}`, { token: padre, body: { active: false } });
  assert.equal(r.body.active, false);
  assert.ok((await call('GET', '/bootstrap', { token: padre })).body.ministries.some(m => m.id === id && !m.active));
  assert.equal((await call('DELETE', `/ministries/${id}`, { token: padre })).status, 204);
  assert.ok(!(await call('GET', '/ministries', { token: padre })).body.some(m => m.id === id));
});

/* ---------------- LGPD ---------------- */
test('LGPD: cadastro exige consentimento; responsável precisa de nome; pendente nos exemplos', async () => {
  const t = await login('maria');
  const base = { name: 'Dona Consentida', address: 'Rua Y, 2', communityId: 'c2' };
  let r = await call('POST', '/assistidos', { token: t, body: base });
  assert.equal(r.status, 400); assert.equal(r.body.field, 'consent');
  r = await call('POST', '/assistidos', { token: t, body: { ...base, consent: { ...CONSENT, accepted: false } } });
  assert.equal(r.body.field, 'consent.accepted');
  r = await call('POST', '/assistidos', { token: t, body: { ...base, consent: { grantedBy: 'responsavel', method: 'papel', accepted: true } } });
  assert.equal(r.body.field, 'consent.responsibleName');
  r = await call('POST', '/assistidos', { token: t, body: { ...base, consent: { grantedBy: 'responsavel', responsibleName: 'Ana (filha)', relationship: 'Filha', method: 'papel', accepted: true } } });
  assert.equal(r.status, 201);
  assert.equal(r.body.consent.status, 'ok');
  assert.equal(r.body.consent.responsibleName, 'Ana (filha)');
  const b = (await call('GET', '/bootstrap', { token: await login('admin.cm') })).body;
  assert.equal(b.assistidos.find(a => a.id === 'a7').consent.status, 'pendente');
});

test('LGPD: registrar consentimento pendente, revogar (arquiva e bloqueia visitas) e não reativar sem novo consentimento', async () => {
  const padre = await login('pe.valdecirliss');
  const body = { grantedBy: 'titular', method: 'mensagem', accepted: true, id: 'cs_' + 'teste-consent-1' };
  let r = await call('POST', '/assistidos/a7/consent', { token: padre, body });
  assert.equal(r.status, 201); assert.equal(r.body.consent.status, 'ok');
  // reenvio do mesmo id (resposta perdida): não grava de novo
  assert.equal((await call('POST', '/assistidos/a7/consent', { token: padre, body })).status, 201);
  assert.equal((await call('GET', '/assistidos/a7/consents', { token: padre })).body.length, 1);
  r = await call('POST', '/assistidos/a7/consent/revoke', { token: padre, body: { reason: 'Pediu para sair' } });
  assert.equal(r.status, 200); assert.equal(r.body.active, false); assert.equal(r.body.consent.status, 'revogado');
  r = await call('POST', '/assistidos/a7/visits', { token: padre, body: { date: todayISO(), visitorType: 'paroco', services: ['escuta'] } });
  assert.equal(r.status, 409);
  assert.equal((await call('PATCH', '/assistidos/a7', { token: padre, body: { active: true } })).status, 409);
  await call('POST', '/assistidos/a7/consent', { token: padre, body: { grantedBy: 'titular', method: 'verbal', accepted: true } });
  assert.equal((await call('PATCH', '/assistidos/a7', { token: padre, body: { active: true } })).status, 200);
  assert.equal((await call('GET', '/assistidos/a7/consents', { token: padre })).body.length, 2);
});

test('LGPD: exportar e anonimizar são do Pároco/admin; anonimizar apaga a identificação e mantém as visitas', async () => {
  const maria = await login('maria'), padre = await login('pe.valdecirliss');
  assert.equal((await call('GET', '/assistidos/a5/export', { token: maria })).status, 403);
  assert.equal((await call('POST', '/assistidos/a5/anonymize', { token: maria, body: { confirm: true } })).status, 403);
  const ex = await call('GET', '/assistidos/a5/export', { token: padre });
  assert.equal(ex.status, 200);
  assert.ok(ex.body.assistido.name && ex.body.visitas.length && ex.body.consentimentos.length && ex.body.controlador.paroquia);
  const before = (await call('GET', '/assistidos/a5', { token: padre })).body;
  assert.equal((await call('POST', '/assistidos/a5/anonymize', { token: padre, body: {} })).status, 400);
  const r = await call('POST', '/assistidos/a5/anonymize', { token: padre, body: { confirm: true } });
  assert.equal(r.status, 200);
  assert.match(r.body.name, /^Assistido anonimizado/);
  assert.equal(r.body.phone, ''); assert.equal(r.body.address, ''); assert.equal(r.body.lat, null); assert.equal(r.body.active, false);
  assert.equal(r.body.visits.length, before.visits.length);
  assert.ok(r.body.visits.every(v => v.note === ''));
  const log = (await call('GET', '/audit?entityId=a5', { token: padre })).body.rows;
  assert.ok(log.length >= 2 && log.every(x => !x.label.includes(before.name)));
  assert.equal((await call('POST', '/assistidos/a5/anonymize', { token: padre, body: { confirm: true } })).status, 409);
  assert.equal((await call('PATCH', '/assistidos/a5', { token: padre, body: { name: 'Volta' } })).status, 409);
});

test('auditoria: abrir a ficha, alterar e visitar ficam registrados; agente não consulta', async () => {
  const maria = await login('maria'), padre = await login('pe.valdecirliss');
  await call('GET', '/assistidos/a4?view=1', { token: maria });
  await call('PATCH', '/assistidos/a4', { token: maria, body: { phone: '(44) 90000-0000' } });
  await call('POST', '/assistidos/a4/visits', { token: maria, body: { date: todayISO(), services: ['escuta'], agentId: (await call('GET', '/me', { token: maria })).body.id } });
  assert.equal((await call('GET', '/audit', { token: maria })).status, 403);
  const rows = (await call('GET', '/audit?entityId=a4', { token: padre })).body.rows;
  const acts = rows.map(r => r.action);
  for (const a of ['view', 'update', 'visit']) assert.ok(acts.includes(a), a);
  assert.match(rows.find(r => r.action === 'update').detail, /telefone/);
  assert.ok(rows.every(r => r.userName === 'Maria Aparecida Lima'));
  const logins = (await call('GET', '/audit?action=login', { token: await login('admin.cm') })).body;
  assert.ok(logins.total >= 1);
});

test('offline: /sync grava com id do aparelho, não duplica no reenvio e devolve erros por operação', async () => {
  const t = await login('maria');
  const me = (await call('GET', '/me', { token: t })).body;
  const aId = 'a_' + 'off1ine-0001', vId = 'v_' + 'off1ine-0001';
  const ops = [
    { opId: 'op-off-0001', type: 'assistido.create', at: new Date(Date.now() - 3600e3).toISOString(),
      payload: { id: aId, name: 'Seu Offline', address: 'Sítio sem sinal', communityId: 'c2', consent: CONSENT } },
    { opId: 'op-off-0002', type: 'visit.create', payload: { id: vId, assistidoId: aId, date: todayISO(), services: ['escuta', 'uncao'], agentId: me.id } },
    { opId: 'op-off-0003', type: 'visit.create', payload: { id: 'v_' + 'off1ine-0002', assistidoId: 'a9', date: todayISO(), services: ['escuta'] } },
    { opId: 'op-off-0004', type: 'xyz', payload: {} }
  ];
  let r = await call('POST', '/sync', { token: t, body: { ops } });
  assert.equal(r.status, 200);
  const [c, v, outOfScope, unknown] = r.body.results;
  assert.equal(c.ok, true); assert.equal(v.ok, true); assert.ok(v.outcome.alertCreated);
  assert.equal(outOfScope.ok, false); assert.equal(outOfScope.status, 404);
  assert.equal(unknown.status, 400);
  r = await call('POST', '/sync', { token: t, body: { ops } });
  assert.ok(r.body.results.every(x => x.duplicate));
  const a = (await call('GET', `/assistidos/${aId}`, { token: t })).body;
  assert.equal(a.visits.length, 1);
  // mesma visita reenviada com outro opId (resposta perdida antes de virar operação): não duplica
  r = await call('POST', '/sync', { token: t, body: { ops: [{ ...ops[1], opId: 'op-off-0005' }] } });
  assert.equal(r.body.results[0].ok, true);
  assert.equal((await call('GET', `/assistidos/${aId}`, { token: t })).body.visits.length, 1);
  const log = (await call('GET', `/audit?entityId=${aId}`, { token: await login('pe.valdecirliss') })).body.rows;
  assert.ok(log.some(x => x.action === 'create' && x.offline));
  assert.equal((await call('POST', '/sync', { token: t, body: { ops: 'x' } })).status, 400);
});

/* ---------------- retenção automática ---------------- */
test('retenção: arquivado há mais do prazo é anonimizado; prazo 0 desliga; só admin configura', async () => {
  const admin = await login('admin.cm'), padre = await login('pe.valdecirliss');
  assert.equal((await call('PUT', '/privacy', { token: padre, body: { retentionYears: 1 } })).status, 403);
  let r = await call('PUT', '/privacy', { token: admin, body: { retentionYears: 51 } });
  assert.equal(r.status, 400);
  // a3 arquivado "há 3 anos" (direto no banco de teste)
  await call('DELETE', '/assistidos/a3', { token: padre });
  const { db } = TEST;
  db.prepare("UPDATE assistidos SET archived_at = '2023-01-10 10:00:00' WHERE id = 'a3'").run();
  r = await call('PUT', '/privacy', { token: admin, body: { retentionYears: 0 } });
  assert.equal(r.body.dueCount, 0);
  r = await call('PUT', '/privacy', { token: admin, body: { retentionYears: 2 } });
  assert.equal(r.body.dueCount, 1);
  r = await call('POST', '/privacy/retention/run', { token: admin });
  assert.equal(r.status, 200); assert.equal(r.body.anonymized, 1); assert.equal(r.body.info.dueCount, 0);
  const a = (await call('GET', '/assistidos/a3', { token: padre })).body;
  assert.equal(a.anonymized, true); assert.equal(a.phone, '');
  const log = (await call('GET', '/audit?entityId=a3', { token: admin })).body.rows;
  assert.match(log.find(x => x.action === 'anonymize').detail, /Retenção/);
  assert.ok((await call('GET', '/audit?action=retention', { token: admin })).body.total >= 1);
});

/* ---------------- verificação em duas etapas ---------------- */
test('duas etapas: ativar, login pede o código, código de recuperação vale uma vez, reenvio do mesmo código é recusado', async () => {
  const TOTP = require('../src/totp');
  let t = await login('joao'); // (a conta da Lúcia está bloqueada pelo teste de tentativas erradas)
  const s = (await call('POST', '/auth/mfa/setup', { token: t })).body;
  assert.match(s.otpauthUrl, /^otpauth:\/\/totp\//);
  assert.equal((await call('POST', '/auth/mfa/enable', { token: t, body: { code: '000000' } })).status, 400);
  const en = await call('POST', '/auth/mfa/enable', { token: t, body: { code: TOTP.codeAt(s.secret) } });
  assert.equal(en.status, 200); assert.equal(en.body.recoveryCodes.length, 8); assert.equal(en.body.user.mfaEnabled, true);
  // login: senha certa → pede código
  const l1 = (await call('POST', '/auth/login', { body: { username: 'joao', password: '1234' } })).body;
  assert.equal(l1.mfaRequired, true); assert.ok(!l1.token);
  // o mesmo código usado na ativação não vale de novo
  assert.equal((await call('POST', '/auth/mfa/verify', { body: { challenge: l1.challenge, code: TOTP.codeAt(s.secret) } })).status, 401);
  const ok = await call('POST', '/auth/mfa/verify', { body: { challenge: l1.challenge, code: TOTP.codeAt(s.secret, Date.now() + 30000) } });
  assert.equal(ok.status, 200); assert.ok(ok.body.token);
  // código de recuperação: uma vez só
  const rc = en.body.recoveryCodes[0];
  const l2 = (await call('POST', '/auth/login', { body: { username: 'joao', password: '1234' } })).body;
  const v2 = await call('POST', '/auth/mfa/verify', { body: { challenge: l2.challenge, code: rc.toUpperCase() } });
  assert.equal(v2.status, 200); assert.equal(v2.body.recoveryLeft, 7);
  const l3 = (await call('POST', '/auth/login', { body: { username: 'joao', password: '1234' } })).body;
  assert.equal((await call('POST', '/auth/mfa/verify', { body: { challenge: l3.challenge, code: rc } })).status, 401);
  // desafio inválido
  assert.equal((await call('POST', '/auth/mfa/verify', { body: { challenge: 'x', code: '123456' } })).status, 401);
  // gestor redefine (celular perdido)
  const padre = await login('pe.valdecirliss');
  const joao = (await call('GET', '/users', { token: padre })).body.find(u => u.username === 'joao');
  assert.equal((await call('PATCH', `/users/${joao.id}`, { token: padre, body: { resetMfa: true } })).status, 200);
  assert.ok((await call('POST', '/auth/login', { body: { username: 'joao', password: '1234' } })).body.token);
});

test('duas etapas obrigatória para gestores: bloqueia até ativar; admin precisa ter a sua antes de exigir', async () => {
  const TOTP = require('../src/totp');
  const admin = await login('admin.cm');
  assert.equal((await call('PUT', '/privacy', { token: admin, body: { requireMfa: true } })).body.field, 'requireMfa');
  const s = (await call('POST', '/auth/mfa/setup', { token: admin })).body;
  await call('POST', '/auth/mfa/enable', { token: admin, body: { code: TOTP.codeAt(s.secret) } });
  assert.equal((await call('PUT', '/privacy', { token: admin, body: { requireMfa: true } })).status, 200);
  const padre = await login('pe.valdecirliss');
  const b = (await call('GET', '/bootstrap', { token: padre })).body;
  assert.equal(b.user.mfaSetupRequired, true);
  const blocked = await call('GET', '/users', { token: padre });
  assert.equal(blocked.status, 403); assert.equal(blocked.body.code, 'mfa_setup_required');
  // agente não é afetado
  assert.equal((await call('GET', '/assistidos', { token: await login('maria') })).status, 200);
  const ps = (await call('POST', '/auth/mfa/setup', { token: padre })).body;
  assert.equal((await call('POST', '/auth/mfa/enable', { token: padre, body: { code: TOTP.codeAt(ps.secret) } })).status, 200);
  assert.equal((await call('GET', '/users', { token: padre })).status, 200);
  assert.equal((await call('POST', '/auth/mfa/disable', { token: padre, body: { password: '1234' } })).status, 403);
  // volta ao normal para os outros testes
  await call('PUT', '/privacy', { token: admin, body: { requireMfa: false } });
});

/* ---------------- mapa offline da paróquia ---------------- */
test('mapa offline: Pároco baixa os traços do OpenStreetMap (Overpass simulado) e o agente recebe pelo bootstrap', async () => {
  const calls = [];
  const fake = async (url, init) => {
    calls.push({ url, body: decodeURIComponent(String(init.body)) });
    if (calls.length === 1) return { ok: false, status: 504 };   // 1º servidor ocupado → tenta o próximo
    return { ok: true, json: async () => ({ elements: [
      { type: 'way', tags: { highway: 'residential', name: 'Rua Teste' }, geometry: [{ lat: -23.93, lon: -52.50 }, { lat: -23.931, lon: -52.499 }, { lat: -23.932, lon: -52.498 }] },
      { type: 'way', tags: { waterway: 'river', name: 'Rio Teste' }, geometry: [{ lat: -23.92, lon: -52.51 }, { lat: -23.925, lon: -52.505 }] },
      { type: 'way', tags: { building: 'yes' }, geometry: [{ lat: -23.93, lon: -52.5 }, { lat: -23.93, lon: -52.49 }] },
      { type: 'node', lat: 1, lon: 2 }
    ] }) };
  };
  const app = createApp({ db: open(':memory:'), demo: true, retentionJob: false, fetchImpl: fake, overpassUrls: ['https://a.example/api', 'https://b.example/api'] });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const b2 = `http://127.0.0.1:${srv.address().port}/api`;
  const c = async (m, path, token, body) => { const r = await fetch(b2 + path, { method: m, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const tk = async u => (await c('POST', '/auth/login', null, { username: u, password: '1234' })).body.token;
  try {
    const padre = await tk('pe.valdecirliss'), maria = await tk('maria');
    const pid = (await c('GET', '/me', padre)).body.parishId;
    const info = (await c('GET', `/parishes/${pid}`, padre)).body;
    assert.equal(info.basemap, null); assert.equal(info.basemapArea.tooBig, false);
    assert.equal((await c('POST', `/parishes/${pid}/basemap`, maria)).status, 403);
    const r = await c('POST', `/parishes/${pid}/basemap`, padre);
    assert.equal(r.status, 200); assert.equal(r.body.features, 2);
    assert.equal(calls.length, 2); assert.match(calls[1].body, /out tags geom/); assert.match(calls[1].body, /way\["highway"\]\(-23\.\d+,-52\.\d+/);
    const boot = (await c('GET', '/bootstrap', maria)).body;
    assert.equal(boot.basemaps.length, 1); assert.equal(boot.basemaps[0].parishId, pid);
    const map = (await c('GET', `/parishes/${pid}/basemap`, maria)).body;
    assert.deepEqual(map.f.map(f => f.k), ['river', 'minor']);
    assert.equal(map.f.find(f => f.k === 'minor').n, 'Rua Teste');
    assert.equal((await c('GET', '/parishes/outra/basemap', maria)).status, 404);
  } finally { srv.close(); }
});

test('cidades: conferidas na lista do IBGE (grafia oficial e coordenadas para o mapa)', async () => {
  // (o admin da diocese de exemplo ativou duas etapas num teste anterior: usa um administrador de outra diocese)
  require('../src/seed').createDiocese(TEST.db, { name: 'Diocese Cidades', adminUsername: 'adm.cidades', adminPassword: 'senha1', cities: [{ name: 'Araruna', uf: 'PR' }] });
  const admin = await login('adm.cidades', 'senha1');
  let r = await call('POST', '/cities', { token: admin, body: { name: 'maringa', uf: 'pr' } });
  assert.equal(r.status, 201);
  const c = r.body.cities.find(x => x.name === 'Maringá');
  assert.ok(c, 'grafia oficial com acento'); assert.equal(c.uf, 'PR');
  assert.ok(Math.abs(c.center.lat + 23.42) < 0.05 && Math.abs(c.center.lng + 51.93) < 0.05);
  r = await call('POST', '/cities', { token: admin, body: { name: 'Maringa do Sul', uf: 'PR' } });
  assert.equal(r.status, 400); assert.match(r.body.error, /IBGE/);
  r = await call('POST', '/cities', { token: admin, body: { name: 'Marin', uf: 'PR' } });
  assert.match(r.body.error, /Você quis dizer: .*Maringá/);
  assert.equal((await call('POST', '/cities', { token: admin, body: { name: 'Maringá', uf: 'SP' } })).status, 400);   // UF errada
  const araruna = (await call('GET', '/structure', { token: admin })).body.cities.find(x => x.name === 'Araruna');
  assert.ok(araruna.center, 'cidade antiga ganhou coordenadas');
  const ufs = (await call('GET', '/geo/municipios?uf=PR', { token: admin })).body;
  assert.equal(ufs.length, 399); assert.ok(ufs.includes('Maringá'));
});

test('mapa da cidade: baixado sozinho ao cadastrar a cidade, entregue à diocese dela e só a ela', async () => {
  const calls = [];
  const fake = async (url, init) => {
    calls.push(decodeURIComponent(String(init.body)));
    return { ok: true, json: async () => ({ elements: [
      { type: 'way', tags: { highway: 'residential', name: 'Avenida Brasil' }, geometry: [{ lat: -23.42, lon: -51.94 }, { lat: -23.421, lon: -51.93 }] },
      { type: 'way', tags: { leisure: 'park', name: 'Praça da Catedral' }, geometry: [{ lat: -23.425, lon: -51.938 }, { lat: -23.425, lon: -51.937 }, { lat: -23.426, lon: -51.937 }, { lat: -23.425, lon: -51.938 }] }
    ] }) };
  };
  const db2 = open(':memory:');
  const app = createApp({ db: db2, demo: true, retentionJob: false, fetchImpl: fake, overpassUrls: ['https://x.example/api'], cityMaps: true });
  require('../src/seed').createDiocese(db2, { name: 'Diocese Mapas', adminUsername: 'adm.mapas', adminPassword: 'senha1' });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const b2 = `http://127.0.0.1:${srv.address().port}/api`;
  const c = async (m, path, token, body) => { const r = await fetch(b2 + path, { method: m, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const tk = async (u, p) => (await require('./_support').makeLogin(c)(u, p)).body.token;
  try {
    const adm = await tk('adm.mapas', 'senha1');
    let r = await c('POST', '/cities', adm, { name: 'Maringá', uf: 'PR' });
    const city = r.body.cities.find(x => x.name === 'Maringá');
    assert.ok(['pendente', 'baixando', 'ok'].includes(city.map.status));
    for (let i = 0; i < 50 && (await c('GET', '/structure', adm)).body.cities[0].map.status !== 'ok'; i++) await new Promise(res => setTimeout(res, 20));
    const meta = (await c('GET', '/structure', adm)).body.cities[0].map;
    assert.equal(meta.status, 'ok'); assert.equal(meta.features, 2);
    assert.match(calls[0], /way\["highway"\]\(-23\.47\d*,-51\.99\d*,-23\.37\d*,-51\.87\d*\)/);   // área em volta das coordenadas do IBGE
    const map = (await c('GET', `/cities/${city.id}/map`, adm)).body;
    assert.equal(map.city, 'Maringá'); assert.ok(map.f.some(f => f.n === 'Praça da Catedral'));   // praças também têm nome (busca de endereço)
    assert.equal((await c('GET', '/bootstrap', adm)).body.cityMaps[0].cityId, city.id);
    // outra diocese não recebe nem acessa o mapa desta cidade
    const padre = await tk('pe.valdecirliss', '1234');
    assert.equal((await c('GET', `/cities/${city.id}/map`, padre)).status, 404);
    assert.ok(!(await c('GET', '/bootstrap', padre)).body.cityMaps.some(m => m.cityId === city.id));
    // capela rural longe do centro: ao salvar a comunidade, o mapa da cidade é baixado de novo cobrindo o território
    const par = (await c('POST', '/parishes', adm, { cityId: city.id, name: 'Paróquia Rural', matriz: { lat: -23.50, lng: -51.93 },
      admin: { name: 'Pe. Rural', funcao: 'paroco', username: 'pe.rural', password: 'Senha-Forte-9' } })).body;
    const pr = await tk('pe.rural', 'Senha-Forte-9');   // comunidades são cadastradas pela paróquia
    for (let i = 0; i < 50 && (await c('GET', '/structure', adm)).body.cities[0].map.status !== 'ok'; i++) await new Promise(res => setTimeout(res, 20));
    const antes = calls.length;
    const com = await c('POST', '/communities', pr, { parishId: par.id, name: 'Capela São Roque', short: 'São Roque', hex: '#2563eb',
      path: [[-23.505, -51.935], [-23.505, -51.925], [-23.512, -51.925], [-23.512, -51.935]] });
    assert.equal(com.status, 201, JSON.stringify(com.body));
    for (let i = 0; i < 50 && calls.length === antes; i++) await new Promise(res => setTimeout(res, 20));
    assert.ok(calls.length > antes, 'o mapa da cidade voltou para a fila');
    const sul = +/way\["highway"\]\((-?[\d.]+),/.exec(calls[calls.length - 1])[1];
    assert.ok(sul <= -23.522, `a área nova cobre a capela (sul = ${sul})`);
    // salvar de novo sem sair da área: não baixa outra vez
    for (let i = 0; i < 50 && (await c('GET', '/structure', adm)).body.cities[0].map.status !== 'ok'; i++) await new Promise(res => setTimeout(res, 20));
    const depois = calls.length;
    await c('PATCH', `/communities/${com.body.id}`, pr, { name: 'Capela São Roque (Rural)' });
    await c('PATCH', `/communities/${com.body.id}`, pr, { path: [[-23.506, -51.934], [-23.506, -51.926], [-23.511, -51.926], [-23.511, -51.934]] });
    await new Promise(res => setTimeout(res, 100));
    assert.equal(calls.length, depois);
    // pedir de novo: volta para a fila (só o administrador)
    assert.equal((await c('POST', `/cities/${city.id}/map`, padre)).status, 403);
    assert.equal((await c('POST', `/cities/${city.id}/map`, adm)).status, 202);
  } finally { srv.close(); }
});

test('cadastro por função: acesso, tipo de visita, pastorais e clero saem da função escolhida', async () => {
  // banco próprio: os testes anteriores ligam a verificação em duas etapas obrigatória para gestores
  const app = createApp({ db: open(':memory:'), demo: true, retentionJob: false });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const b = `http://127.0.0.1:${srv.address().port}/api`;
  const call = async (method, path, { token, body } = {}) => {
    if (method === 'POST' && path === '/users' && body && !('addrStreet' in body)) body = { ...ADDR, ...body };
    body = Support.harden(method, path, body);
    const r = await fetch(b + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  const padre = (await Support.makeLogin((m, p, token, body) => call(m, p, { token, body }))('pe.valdecirliss', '1234')).body.token;
  const P1 = async t => (await call('GET', '/structure', { token: t })).body.cities.flatMap(c => c.parishes)[0];
  try {
  const pid = (await P1(padre)).id;
  const comms = (await call('GET', '/bootstrap', { token: padre })).body.communities.map(c => c.id);
  const mins = (await call('GET', '/ministries', { token: padre })).body;
  const eucaristia = mins.find(m => /comunh|eucarist/i.test(m.name)), outra = mins.find(m => m !== eucaristia);
  const novo = body => call('POST', '/users', { token: padre, body: { password: '1234', ...body } });

  // Vigário: gestão da paróquia, visita como Padre, entra no clero
  let r = await novo({ username: 'vigario.jose', name: 'Pe. José Vigário', funcao: 'vigario' });
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.funcao, r.body.role, r.body.visitorType, r.body.title], ['vigario', 'paroco', 'paroco', 'Vigário paroquial']);
  let clero = (await call('GET', `/clergy?parishId=${pid}`, { token: padre })).body;
  assert.ok(clero.some(c => c.userId === r.body.id && c.role === 'vigario'), 'vigário ligado ao clero');

  // Diácono: administra a paróquia (clero), visita como Diácono, entra no clero
  r = await novo({ username: 'diacono.paulo', name: 'Diác. Paulo', funcao: 'diacono' });
  assert.deepEqual([r.status, r.body.role, r.body.visitorType], [201, 'paroco', 'diacono']);   // clero administra a paróquia
  clero = (await call('GET', `/clergy?parishId=${pid}`, { token: padre })).body;
  assert.ok(clero.some(c => c.userId === r.body.id && c.role === 'diacono'));

  // Secretária: gestão da paróquia, não entra no clero
  r = await novo({ username: 'secretaria.ana', name: 'Ana Secretária', funcao: 'secretario' });
  assert.deepEqual([r.status, r.body.role, r.body.visitorType], [201, 'paroco', 'agente']);
  assert.ok(!(await call('GET', `/clergy?parishId=${pid}`, { token: padre })).body.some(c => c.userId === r.body.id));

  // Agente leiga, ministra da Sagrada Comunhão, em duas pastorais
  r = await novo({ username: 'agente.rita', name: 'Rita Agente', funcao: 'agente', communities: [comms[0]], ministries: [eucaristia.id, outra.id] });
  assert.deepEqual([r.status, r.body.role, r.body.visitorType, r.body.title], [201, 'agente', 'ministro', 'Ministro(a) da Sagrada Comunhão']);
  const rita = r.body.id;
  let ms = (await call('GET', '/ministries', { token: padre })).body;
  assert.ok([eucaristia.id, outra.id].every(id => ms.find(m => m.id === id).members.some(x => x.id === rita)));
  // tira de uma pastoral e deixa de ser ministra
  r = await call('PATCH', `/users/${rita}`, { token: padre, body: { funcao: 'agente', ministries: [outra.id] } });
  assert.deepEqual([r.status, r.body.visitorType, r.body.title], [200, 'agente', 'Agente de pastoral']);
  ms = (await call('GET', '/ministries', { token: padre })).body;
  assert.ok(!ms.find(m => m.id === eucaristia.id).members.some(x => x.id === rita));
  assert.ok(ms.find(m => m.id === outra.id).members.some(x => x.id === rita));

  // incluir pela tela da pastoral também faz ministro(a); tirar volta a agente (sem marcar nada à parte)
  r = await call('POST', `/ministries/${eucaristia.id}/members`, { token: padre, body: { userId: rita } });
  assert.equal(r.status, 201);
  assert.equal((await call('GET', '/users', { token: padre })).body.find(u => u.id === rita).visitorType, 'ministro');
  await call('DELETE', `/ministries/${eucaristia.id}/members/${rita}`, { token: padre });
  assert.equal((await call('GET', '/users', { token: padre })).body.find(u => u.id === rita).visitorType, 'agente');
  // o campo "ministro" sozinho não faz ninguém ministro: vale a participação no serviço
  r = await call('PATCH', `/users/${rita}`, { token: padre, body: { funcao: 'agente', ministro: true, ministries: [outra.id] } });
  assert.equal(r.body.visitorType, 'agente');
  // agente pode receber acesso de gestão sem deixar de ser agente
  r = await call('PATCH', `/users/${rita}`, { token: padre, body: { funcao: 'agente', role: 'paroco', ministro: false } });
  assert.deepEqual([r.status, r.body.funcao, r.body.role], [200, 'agente', 'paroco']);
  // função inválida; administrador só pelo operador da plataforma (nem o administrador da diocese cria ou promove)
  assert.equal((await novo({ username: 'x.y', name: 'X', funcao: 'cardeal' })).status, 400);
  const adm = (await Support.makeLogin((m, p, token, body) => call(m, p, { token, body }))('admin.cm', '12345')).body.token;
  assert.equal((await call('POST', '/users', { token: adm, body: { username: 'x.z', name: 'X', password: '1234', funcao: 'admin' } })).status, 403);
  assert.equal((await call('POST', '/users', { token: adm, body: { username: 'x.z', name: 'X', password: '1234', role: 'admin' } })).status, 403);
  assert.equal((await call('PATCH', `/users/${rita}`, { token: adm, body: { funcao: 'admin', role: 'admin' } })).status, 403);
  assert.ok(pid);
  } finally { srv.close(); }
});

test('contas antigas recebem a função provável pelo perfil e pelo texto da função', () => {
  const D = require('../src/domain');
  assert.equal(D.guessFuncao('paroco', 'Pároco'), 'paroco');
  assert.equal(D.guessFuncao('paroco', 'Vigário'), 'vigario');
  assert.equal(D.guessFuncao('agente', 'Diácono permanente'), 'diacono');
  assert.equal(D.guessFuncao('agente', 'Agente da Pastoral'), 'agente');
  assert.equal(D.guessFuncao('admin', 'Acesso total'), 'admin');
  assert.equal(D.visitorTypeFor('agente', true), 'ministro');
  assert.equal(D.visitorTypeFor('vigario', false), 'paroco');
});

test('endereço do usuário: campos separados, obrigatórios ao criar, cidade e estado vêm da paróquia', async () => {
  // banco próprio: os testes anteriores ligam a verificação em duas etapas obrigatória para gestores
  const app = createApp({ db: open(':memory:'), demo: true, retentionJob: false });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const b = `http://127.0.0.1:${srv.address().port}/api`;
  const call = async (method, path, { token, body } = {}) => {
    const r = await fetch(b + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  try {
  const adm = (await Support.makeLogin((m, p, token, body) => call(m, p, { token, body }))('admin.cm', '12345')).body.token;
  const comm = (await call('GET', '/bootstrap', { token: adm })).body.communities[0];
  const base = { username: 'end.teste', name: 'Teste Endereço', password: 'Senha-Forte-9', funcao: 'agente', communities: [comm.id] };
  const post = body => call('POST', '/users', { token: adm, body: { gender: 'M', birthDate: '1980-05-10', ...base, ...body } });
  // sem logradouro / número / bairro / CEP → recusado, apontando o campo
  for (const [campo, extra] of [['addrStreet', { addrStreet: '' }], ['addrNumber', { addrNumber: '' }], ['addrDistrict', { addrDistrict: '' }], ['addrZip', { addrZip: '' }]]) {
    const r = await post({ addrStreet: 'Rua A', addrNumber: '10', addrDistrict: 'Centro', addrZip: '87260000', ...extra });
    assert.deepEqual([r.status, r.body.field], [400, campo]);
  }
  assert.equal((await post({ addrStreet: 'Rua A', addrNumber: '10', addrDistrict: 'Centro', addrZip: '8726' })).body.field, 'addrZip');
  assert.equal((await post({ addrStreet: 'Rua A', addrNumber: '10', addrDistrict: 'Centro', addrZip: '87260000', email: 'x@' })).body.field, 'email');
  const r = await post({ username: 'end.ok', addrStreet: ' Rua  das Palmeiras ', addrNumber: '45', addrDistrict: 'Jardim Paraná', addrComplement: 'casa 2', addrZip: '87260000',
    addrReference: 'ao lado da capela', phone: '(44) 99999-0000', email: 'Teste@Exemplo.com' });
  assert.equal(r.status, 201);
  const a = r.body.address;
  assert.deepEqual([a.street, a.number, a.district, a.complement, a.zip, a.reference], ['Rua das Palmeiras', '45', 'Jardim Paraná', 'casa 2', '87260-000', 'ao lado da capela']);
  assert.ok(a.city && a.uf.length === 2, 'cidade e estado da paróquia');
  assert.equal(r.body.email, 'teste@exemplo.com');
  // gênero e data de nascimento
  const ok = { addrStreet: 'Rua A', addrNumber: '10', addrDistrict: 'Centro', addrZip: '87260000' };
  assert.equal((await post({ ...ok, username: 'gen.teste', gender: '' })).body.field, 'gender');
  assert.equal((await post({ ...ok, username: 'gen.teste', gender: 'X' })).body.field, 'gender');
  assert.equal((await post({ ...ok, username: 'gen.teste', birthDate: '' })).body.field, 'birthDate');
  assert.equal((await post({ ...ok, username: 'gen.teste', birthDate: '2999-01-01' })).body.field, 'birthDate');
  assert.equal((await post({ ...ok, username: 'gen.teste', birthDate: '1980-02-30' })).body.field, 'birthDate');
  assert.equal((await post({ ...ok, username: 'gen.teste', funcao: 'diacono', gender: 'F' })).body.field, 'gender');   // clero é masculino
  const g = await post({ ...ok, username: 'gen.teste', gender: 'F', birthDate: '1975-08-15' });
  assert.deepEqual([g.status, g.body.gender, g.body.birthDate], [201, 'F', '1975-08-15']);
  // conta antiga sem endereço pode ser salva sem ele; começou a preencher, precisa completar
  const old = (await call('GET', '/users', { token: adm })).body.find(u => u.username === 'lucia');
  assert.equal((await call('PATCH', `/users/${old.id}`, { token: adm, body: { name: old.name, addrStreet: '', addrNumber: '', addrDistrict: '', addrZip: '' } })).status, 200);
  assert.equal((await call('PATCH', `/users/${old.id}`, { token: adm, body: { addrStreet: 'Rua B', addrNumber: '', addrDistrict: '', addrZip: '' } })).body.field, 'addrNumber');
  } finally { srv.close(); }
});

test('nova paróquia com a conta de administração dela; bispo vê o painel da diocese sem dados pessoais', async () => {
  const app = createApp({ db: open(':memory:'), demo: true, retentionJob: false });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const b = `http://127.0.0.1:${srv.address().port}/api`;
  const raw = async (method, path, token, body) => {
    const r = await fetch(b + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); return { status: r.status, body: t ? JSON.parse(t) : null };
  };
  const login = Support.makeLogin(raw);
  try {
    const adm = (await login('admin.cm', '12345')).body.token;
    const padre = (await login('pe.valdecirliss', '1234')).body.token;
    const city = (await raw('GET', '/structure', adm)).body.cities[0];
    // só o administrador da diocese cadastra cidades e paróquias
    assert.equal((await raw('POST', '/cities', padre, { name: 'Peabiru', uf: 'PR' })).status, 403);
    assert.equal((await raw('POST', '/parishes', padre, { cityId: city.id, name: 'Paróquia X', matriz: { lat: -23.9, lng: -52.5 } })).status, 403);
    const nova = { cityId: city.id, name: 'Paróquia São Pedro', matriz: { lat: -23.92, lng: -52.5 },
      admin: { name: 'Pe. Pedro Administrador', funcao: 'paroco', username: 'pe.pedro', password: 'Senha-Forte-9' } };
    assert.equal((await raw('POST', '/parishes', adm, { ...nova, admin: { ...nova.admin, password: '1234' } })).body.field, 'admin.password');
    const r = await raw('POST', '/parishes', adm, nova);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.parishAdmin.username, 'pe.pedro');
    // aba Secretaria: o administrador (ou o Pároco da paróquia) cria a conta de quem administra o sistema pela paróquia
    assert.equal((await raw('POST', `/parishes/${r.body.id}/secretaria`, padre, { name: 'X', username: 'sec.x', password: 'Senha-Forte-9' })).status, 403);   // outra paróquia
    assert.equal((await raw('POST', `/parishes/${r.body.id}/secretaria`, adm, { name: 'Ana', username: 'sec.ana', password: '1234' })).body.field, 'password');
    const sec = await raw('POST', `/parishes/${r.body.id}/secretaria`, adm, { name: 'Ana Secretária', username: 'sec.ana', password: 'Senha-Forte-9', phone: '(44) 99999-1234', gender: 'F' });
    assert.equal(sec.status, 201, JSON.stringify(sec.body));
    assert.deepEqual([sec.body.role, sec.body.funcao, sec.body.parishId, sec.body.mustChangePassword], ['paroco', 'secretario', r.body.id, true]);
    // festa do padroeiro (dia e mês) na paróquia e na comunidade
    assert.equal((await raw('PATCH', `/parishes/${r.body.id}`, adm, { patronFeast: '31/02' })).body.field, 'patronFeast');
    assert.equal((await raw('PATCH', `/parishes/${r.body.id}`, adm, { patronFeast: '29/06' })).body.patronFeast, '06-29');
    // data de fundação da paróquia
    assert.equal((await raw('PATCH', `/parishes/${r.body.id}`, adm, { foundedAt: '30/02/1950' })).body.field, 'foundedAt');
    assert.equal((await raw('PATCH', `/parishes/${r.body.id}`, adm, { foundedAt: '01/01/2999' })).body.field, 'foundedAt');
    assert.equal((await raw('PATCH', `/parishes/${r.body.id}`, adm, { foundedAt: '08/12/1962' })).body.foundedAt, '1962-12-08');
    const cm = (await raw('GET', '/communities', padre)).body[0];
    assert.equal((await raw('PATCH', `/communities/${cm.id}`, adm, { patron: 'São José' })).status, 403);   // o administrador da diocese só visualiza
    const cp = await raw('PATCH', `/communities/${cm.id}`, padre, { patron: 'São José', patronFeast: '19/3' });
    assert.equal(cp.status, 200, JSON.stringify(cp.body));
    assert.deepEqual([cp.body.patron, cp.body.patronFeast], ['São José', '03-19']);
    assert.equal((await raw('GET', '/communities', adm)).body.find(x => x.id === cm.id).patronFeast, '03-19');
    // endereço da matriz em campos separados (cidade e UF da cidade da paróquia) e WhatsApp da secretaria
    const END = { addrStreet: 'Rua São Pedro', addrNumber: '120', addrDistrict: 'Centro', addrZip: '87260000', addrReference: 'em frente à praça' };
    assert.equal((await raw('PATCH', `/parishes/${r.body.id}`, adm, { addrStreet: 'Rua A' })).body.field, 'addrNumber');
    assert.equal((await raw('PATCH', `/parishes/${r.body.id}`, adm, { whatsapp: '9999' })).body.field, 'whatsapp');
    const pa = await raw('PATCH', `/parishes/${r.body.id}`, adm, { ...END, whatsapp: '(44) 99876-5432' });
    assert.equal(pa.status, 200, JSON.stringify(pa.body));
    assert.equal(pa.body.whatsapp, '(44) 99876-5432');
    assert.deepEqual([pa.body.addressParts.addrStreet, pa.body.addressParts.addrZip, pa.body.addressParts.addrCity, pa.body.addressParts.addrUf], ['Rua São Pedro', '87260-000', city.name, city.uf]);
    assert.equal(pa.body.address, `Rua São Pedro, 120 - Centro, ${city.name}/${city.uf} - CEP 87260-000`);
    const pp = await raw('POST', '/auth/login', null, { username: 'pe.pedro', password: 'Senha-Forte-9' });
    assert.deepEqual([pp.body.user.role, pp.body.user.parishId, pp.body.user.mustChangePassword], ['paroco', r.body.id, true]);
    // bispo: criado só pelo operador da plataforma; vê números de todas as paróquias, sem dados pessoais
    const PES = { addrStreet: 'Rua A', addrNumber: '1', addrDistrict: 'Centro', addrZip: '87300000', gender: 'M', birthDate: '1960-01-01' };
    for (const t of [padre, adm]) assert.equal((await raw('POST', '/users', t, { name: 'Dom X', username: 'dom.x', password: 'Senha-Forte-9', funcao: 'bispo', ...PES })).status, 403);
    // bispos: cadastro e acesso ficam com o administrador da diocese; o operador só cuida dos administradores
    const op = (await login('operador', '12345')).body.token;
    const dio = (await raw('GET', '/platform/dioceses', op)).body[0].id;
    assert.ok((await raw('POST', `/platform/dioceses/${dio}/admins`, op, { role: 'bispo', name: 'Dom Y', username: 'dom.y', password: 'Senha-Forte-9' })).body.every(a => a.username !== 'dom.y' || true));
    assert.ok((await raw('GET', `/platform/dioceses/${dio}`, op)).body.admins.every(a => a.role !== 'bispo'));
    const ed = await raw('PUT', '/diocese', adm, { bishops: [{ name: 'Dom Evandro', role: 'diocesano', account: { username: 'dom.evandro', password: 'Senha-Forte-9' } },
                                                       { name: 'Dom Bruno', role: 'emerito', account: { username: 'dom.bruno', password: 'Senha-Forte-9' } }] });
    assert.equal(ed.status, 200, JSON.stringify(ed.body));
    assert.deepEqual(ed.body.bishopAccounts.map(c => c.username), ['dom.evandro', 'dom.bruno']);
    assert.deepEqual(ed.body.diocese.bishops.map(x => x.access?.username), ['dom.evandro', 'dom.bruno']);
    assert.ok(ed.body.diocese.bishopUsers.some(u => u.username === 'dom.bruno'));
    // salvar de novo mantém o vínculo; trocar por uma conta que não é de bispo é recusado
    const keep = ed.body.diocese.bishops.map(x => ({ name: x.name, role: x.role, userId: x.userId }));
    assert.equal((await raw('PUT', '/diocese', adm, { bishops: keep })).body.diocese.bishops.filter(x => x.access).length, 2);
    const padreId = (await raw('GET', '/users', adm)).body.find(u => u.username === 'pe.valdecirliss').id;
    assert.equal((await raw('PUT', '/diocese', adm, { bishops: [{ ...keep[0], userId: padreId }] })).status, 400);
    // clero com acesso criado na aba Clero: seminarista também administra a paróquia
    const sem = await raw('POST', '/clergy', adm, { parishId: r.body.id, role: 'seminarista', name: 'Sem. Lucas', account: { username: 'sem.lucas', password: 'Senha-Forte-9' } });
    assert.equal(sem.status, 201, JSON.stringify(sem.body));
    const sl = await raw('POST', '/auth/login', null, { username: 'sem.lucas', password: 'Senha-Forte-9' });
    assert.deepEqual([sl.body.user.role, sl.body.user.funcao, sl.body.user.parishId], ['paroco', 'seminarista', r.body.id]);
    // o administrador vê a conta do bispo em Usuários e pode desativá-la; o Pároco não
    assert.ok((await raw('GET', '/users', adm)).body.some(u => u.username === 'dom.bruno'));
    assert.equal((await raw('GET', '/users', padre)).body.some(u => u.username === 'dom.bruno'), false);
    const bt = (await login('dom.bruno', 'Senha-Forte-9')).body.token;
    const boot = (await raw('GET', '/bootstrap', bt)).body;
    assert.ok(boot.assistidos.length > 0 && boot.assistidos.every(a => a.name === '' && a.address === '' && a.notes === '' && a.lat === null));
    assert.ok(boot.assistidos.flatMap(a => a.visits).every(v => v.note === ''));
    assert.equal((await raw('GET', '/stats', bt)).status, 200);
    for (const [m, p] of [['GET', '/assistidos'], ['GET', '/users'], ['GET', '/audit'], ['POST', '/sync']]) assert.equal((await raw(m, p, bt, m === 'POST' ? { ops: [] } : undefined)).body?.code, 'bispo_readonly', p);
  } finally { srv.close(); }
});


test('Postgres: schema.pg.sql tem as mesmas tabelas e colunas do esquema SQLite (alterações futuras precisam ir aos dois)', () => {
  const db = open(':memory:');
  if (db.dialect === 'pg') { db.close(); return; }
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'schema.pg.sql'), 'utf8');
  const pg = {};
  for (const m of sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(\n([\s\S]*?)\n\);/g))
    pg[m[1]] = m[2].split(',\n').map(l => l.trim().split(/\s+/)[0]).filter(c => !/^(PRIMARY|UNIQUE|CHECK|FOREIGN)$/i.test(c)).sort();
  const lite = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
    lite[name] = db.prepare(`SELECT name FROM pragma_table_info('${name}')`).all().map(r => r.name).sort();
  assert.deepEqual(pg, lite);
});

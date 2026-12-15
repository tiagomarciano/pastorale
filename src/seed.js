'use strict';
/**
 * Dados iniciais: comunidades (setores pastorais), usuários e — em modo demonstração —
 * os mesmos assistidos/visitas/alertas fictícios do protótipo.
 */
const crypto = require('node:crypto');
const { daysAgoISO, centroid, CONSENT_PURPOSE } = require('./domain');
const { hashPassword } = require('./auth');
const { fillDiocese, firstDioceseId } = require('./db');

const uid = p => p + crypto.randomBytes(5).toString('hex');

const COMMUNITIES = [
  { id: 'c1', name: 'Matriz Santo Antônio (Centro)', short: 'Matriz · Centro', hex: '#2563eb',
    path: [[-23.9286, -52.5030], [-23.9282, -52.4960], [-23.9288, -52.4900], [-23.9320, -52.4895], [-23.9360, -52.4902], [-23.9364, -52.4970], [-23.9360, -52.5035], [-23.9320, -52.5040]] },
  { id: 'c2', name: 'Capela Nossa Senhora das Graças', short: 'N. Sra. das Graças', hex: '#059669',
    path: [[-23.9170, -52.5230], [-23.9168, -52.5110], [-23.9195, -52.5040], [-23.9286, -52.5040], [-23.9290, -52.5120], [-23.9275, -52.5225]] },
  { id: 'c3', name: 'Comunidade Setor Sul', short: 'Setor Sul', hex: '#9333ea',
    path: [[-23.9364, -52.5060], [-23.9362, -52.4960], [-23.9362, -52.4880], [-23.9420, -52.4870], [-23.9455, -52.4950], [-23.9450, -52.5050]] },
  { id: 'c4', name: 'Comunidade Setor Norte', short: 'Setor Norte', hex: '#d97706',
    path: [[-23.9195, -52.5030], [-23.9190, -52.4950], [-23.9200, -52.4870], [-23.9282, -52.4880], [-23.9282, -52.4960], [-23.9286, -52.5030]] },
  { id: 'c5', name: 'Capela Nossa Senhora de Fátima (rural)', short: 'N. Sra. de Fátima', hex: '#0891b2', rural: true,
    path: Array.from({ length: 12 }, (_, i) => { const t = i / 12 * Math.PI * 2; return [+(-23.9317 + Math.sin(t) * 0.011).toFixed(5), +(-52.5514 + Math.cos(t) * 0.012).toFixed(5)]; }) }
];

// Usuários de exemplo — criados apenas no modo demonstração
const USERS = [
  { id: 'u1', username: 'pe.valdecirliss', name: 'Padre Responsável',    role: 'paroco', title: 'Pároco',                 communities: [],                       visitorType: 'paroco' },
  { id: 'u2', username: 'maria', name: 'Maria Aparecida Lima', role: 'agente', title: 'Agente da Pastoral',     communities: ['c1', 'c2'],             visitorType: 'agente' },
  { id: 'u3', username: 'joao',  name: 'João Batista Souza',   role: 'agente', title: 'Ministro da Eucaristia', communities: ['c3'],                   visitorType: 'ministro' },
  { id: 'u4', username: 'lucia', name: 'Lúcia Fernandes',      role: 'agente', title: 'Agente da Pastoral',     communities: ['c4', 'c5'],             visitorType: 'agente' }
];

const AGENT_BY_COMMUNITY = { c1: 'Maria Aparecida Lima', c2: 'Maria Aparecida Lima', c3: 'Cláudia Moraes', c4: 'Lúcia Fernandes', c5: 'Lúcia Fernandes' };
const MINISTER_BY_COMMUNITY = { c1: 'Min. Ana Paula Rocha', c2: 'Min. Ana Paula Rocha', c3: 'João Batista Souza', c4: 'Min. Pedro Henrique Alves', c5: 'Min. Pedro Henrique Alves' };
const byFor = (cid, t) => t === 'paroco' ? 'Padre Responsável' : t === 'ministro' ? MINISTER_BY_COMMUNITY[cid] : AGENT_BY_COMMUNITY[cid];

// [id, nome, idade, telefone, endereço (fictício), comunidade, condições, observações, lat, lng, cadastrado há (dias), visitas[[diasAtrás, tipo, serviços, obs]]]
const RAW = [
  ['a1', 'Dona Benedita Alves dos Santos', 87, '(44) 99812-4410', 'Rua das Acácias, 120', 'c1', ['Acamado(a)', 'Diabetes'],
    'Filha Rosângela cuida pela manhã. Gosta de rezar o terço junto. Insulina às 7h.', -23.9301, -52.4982, 400,
    [[3, 'ministro', 'comunhao,escuta', 'Recebeu a comunhão com muita alegria.'], [17, 'agente', 'escuta', 'Pressão controlada, família presente.'], [33, 'ministro', 'comunhao', '']]],
  ['a2', 'Sr. Joaquim Pereira', 79, '(44) 99734-1182', 'Rua dos Ipês, 45', 'c1', ['Idoso(a) sozinho(a)', 'Cardiopata'],
    'Mora sozinho, viúvo há 2 anos. Vizinha (Dona Célia) tem a chave. Sente muita solidão.', -23.9338, -52.4941, 380,
    [[24, 'agente', 'escuta', 'Conversamos bastante; pediu que voltássemos logo.'], [52, 'agente', 'escuta,comunhao', '']]],
  ['a3', 'Dona Conceição Ramos', 91, '(44) 3921-5507', 'Travessa Esperança, 8', 'c1', ['Acamado(a)', 'Cuidados paliativos'],
    'Em cuidados paliativos domiciliares. Visitas curtas. Neto Felipe acompanha à tarde.', -23.9347, -52.5003, 420,
    [[38, 'paroco', 'uncao,comunhao', 'Recebeu a Unção dos Enfermos.'], [61, 'agente', 'escuta', '']]],
  ['a4', 'Antônio Carlos Mendes', 63, '(44) 98155-3020', 'Rua das Acácias, 310', 'c1', ['Pós-operatório', 'Cadeirante'],
    'Amputação recente (pé diabético). Esposa Sônia é a cuidadora. Casa com rampa lateral.', -23.9296, -52.4925, 45,
    [[9, 'agente', 'escuta', 'Recuperação boa, já faz fisioterapia.'], [40, 'agente', 'escuta', 'Primeira visita após a cirurgia.']]],
  ['a5', 'Dona Rosa Maria da Silva', 84, '(44) 99620-7781', 'Rua Rouxinol, 112', 'c2', ['Idoso(a) sozinho(a)', 'Deficiência visual'],
    'Cegueira por glaucoma. Chamar pelo nome ao chegar. Muito devota de Nossa Senhora das Graças.', -23.9209, -52.5141, 500,
    [[6, 'ministro', 'comunhao', ''], [27, 'ministro', 'comunhao', ''], [55, 'agente', 'escuta', '']]],
  ['a6', 'Sr. Sebastião Nunes', 88, '(44) 3922-1044', 'Rua Rouxinol, 210', 'c2', ['Acamado(a)', 'Alzheimer / demência'],
    'Alzheimer avançado. Esposa Dona Lurdes (82) também precisa de apoio. Família pede a Unção.', -23.9236, -52.5182, 460,
    [[45, 'agente', 'escuta', 'Esposa muito cansada; avaliar rede de apoio.'], [80, 'ministro', 'comunhao', '']]],
  ['a7', 'Helena Duarte', 72, '(44) 98877-6512', 'Rua do Trabalho, 233', 'c2', ['Doença crônica', 'Hemodiálise'],
    'Hemodiálise seg/qua/sex de manhã — visitar às terças ou quintas.', -23.9248, -52.5121, 40,
    [[22, 'agente', 'escuta,comunhao', 'Pediu oração pela filha.']]],
  ['a8', 'José Ribamar Costa', 69, '(44) 99101-2290', 'Rua Rouxinol, 15', 'c2', ['Pós-AVC', 'Cadeirante'],
    'Cadastrado a pedido da família após AVC. Aguardando a primeira visita.', 70, 28, 5, []],
  ['a9', 'Dona Terezinha Gomes', 93, '(44) 3923-8800', 'Rua Santa Rita, 50', 'c3', ['Acamado(a)', 'Cuidados paliativos'],
    'Lúcida, ama cantar. Pede sempre a bênção de Santo Antônio.', -23.9381, -52.4952, 520,
    [[2, 'paroco', 'uncao,comunhao,escuta', 'Unção dos Enfermos e Comunhão.'], [12, 'ministro', 'comunhao', ''], [26, 'ministro', 'comunhao', '']]],
  ['a10', 'Sr. Francisco Assunção', 81, '(44) 99555-0193', 'Rua das Rosas, 402', 'c3', ['Idoso(a) sozinho(a)'],
    'Ex-ministro da Eucaristia. Anda com andador. Filhos moram em outra cidade.', -23.9402, -52.5018, 360,
    [[29, 'ministro', 'comunhao,escuta', ''], [58, 'ministro', 'comunhao', '']]],
  ['a11', 'Marta Oliveira', 58, '(44) 98240-3311', 'Rua Cássia, 19', 'c3', ['Oncológico'],
    'Em quimioterapia. Imunidade baixa: usar máscara e higienizar as mãos.', -23.9394, -52.4911, 12,
    [[8, 'agente', 'escuta', 'Primeira visita. Muito acolhedora.']]],
  ['a12', 'Dona Aparecida Moreira', 86, '(44) 3924-6620', 'Rua São Francisco, 600', 'c4', ['Acamado(a)', 'Doença crônica'],
    'Hipertensa e com escaras. Neta Juliana mora junto.', -23.9262, -52.496, 440,
    [[35, 'agente', 'escuta', ''], [70, 'agente', 'escuta,comunhao', '']]],
  ['a13', 'Sr. Geraldo Batista', 77, '(44) 99380-4471', 'Rua da Paz, 88', 'c4', ['Idoso(a) sozinho(a)', 'Diabetes'],
    'Gosta de conversar sobre futebol. Ajuda com leitura de receitas médicas.', -23.9241, -52.4905, 410,
    [[14, 'agente', 'escuta', ''], [44, 'paroco', 'uncao', 'Confissão e Unção.']]],
  ['a14', 'Dona Irene Campos', 90, '(44) 3925-1177', 'Estrada rural, lote 12 (próx. Capela de Fátima)', 'c5', ['Acamado(a)', 'Deficiência auditiva'],
    'Falar alto e de frente. Cuidadora: Dona Neide (seg a sex).', -23.933, -52.549, 390,
    [[23, 'ministro', 'comunhao', ''], [50, 'agente', 'escuta', '']]],
  ['a15', 'Manoel Ferreira', 74, '(44) 98612-9050', 'Rua da Paz, 230', 'c4', ['Pós-operatório'],
    'Cirurgia de quadril. Recuperação prevista de 60 dias.', -23.927, -52.5005, 3,
    [[1, 'agente', 'escuta', 'Cadastro e primeira visita de acolhimento.']]]
];

function demoAssistidos() {
  return RAW.map(([id, name, age, phone, address, communityId, conditions, notes, lat, lng, created, visits], i) => {
    const vs = visits.map(([d, t, s, n]) => ({ id: uid('v'), date: daysAgoISO(d), visitorType: t, services: s.split(','), note: n, by: byFor(communityId, t) }));
    if (created > 150) { // histórico mais antigo, para os gráficos de 6 meses
      let d = (visits.length ? Math.max(...visits.map(v => v[0])) : 0) + 18 + (i % 9);
      let k = 0;
      while (d <= 178) {
        const t = ['agente', 'ministro', 'agente', 'ministro', 'paroco'][(i + k) % 5];
        const services = t === 'ministro' ? ['comunhao'] : t === 'paroco' ? ['uncao', 'comunhao'] : ['escuta'];
        vs.push({ id: uid('v'), date: daysAgoISO(d), visitorType: t, services, note: '', by: byFor(communityId, t) });
        d += 16 + ((i * 7 + k * 5) % 13);
        k++;
      }
    }
    return { id, name, age, phone, address, communityId, conditions, notes, lat, lng, createdAt: daysAgoISO(created), visits: vs };
  });
}

const demoAlerts = () => [
  { id: uid('al'), assistidoId: 'a6', date: daysAgoISO(1), by: 'Maria Aparecida Lima', note: 'Família pede a Unção dos Enfermos. Piora no quadro de saúde.' },
  { id: uid('al'), assistidoId: 'a12', date: daysAgoISO(4), by: 'Lúcia Fernandes', note: 'Pediu Confissão antes do Natal.' }
];

/**
 * Garante as comunidades e a conta de administrador (idempotente).
 * Se o login do administrador já existir, a senha dele NÃO é alterada.
 */
function seedBase(db, { adminUsername = 'admin.cm', adminPassword = '12345', announce = false } = {}) {
  // Comunidades iniciais: só na primeira execução. Depois disso o cadastro é da paróquia
  // (uma comunidade apagada não pode voltar sozinha ao reiniciar o servidor).
  if (!db.prepare("SELECT 1 FROM meta WHERE key = 'communities_seeded'").get()) {
    if (!db.prepare('SELECT 1 FROM communities LIMIT 1').get()) {
      const insC = db.prepare('INSERT INTO communities (id, name, short, hex, rural, path, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
      COMMUNITIES.forEach((c, i) => insC.run(c.id, c.name, c.short, c.hex, c.rural ? 1 : 0, JSON.stringify(c.path), i));
    }
    db.prepare("INSERT INTO meta (key, value) VALUES ('communities_seeded', datetime('now'))").run();
  }
  // O login do administrador inicial mudou (admin → admin.cm): a conta existente é renomeada, com a mesma senha,
  // histórico e auditoria. Só troca o login padrão antigo; um login já personalizado fica como está.
  const legacy = db.prepare("SELECT username FROM users WHERE id = 'admin'").get();
  if (legacy && legacy.username === 'admin' && adminUsername !== 'admin' && !db.prepare('SELECT 1 FROM users WHERE username = ?').get(adminUsername)) {
    db.prepare("UPDATE users SET username = ? WHERE id = 'admin'").run(adminUsername);
    db.prepare("INSERT INTO meta (key, value) VALUES ('admin_renamed_from', 'admin') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run();
  }
  const exists = db.prepare("SELECT 1 FROM users WHERE username = ? OR id = 'admin'").get(adminUsername);
  if (!exists) {
    db.prepare(`INSERT INTO users (id, username, name, role, title, visitor_type, password_hash, must_change_password)
                VALUES ('admin', ?, 'Administrador', 'admin', 'Administrador do sistema', 'agente', ?, 1)`)
      .run(adminUsername, hashPassword(adminPassword));
    if (announce) console.log(`\n  Conta do administrador criada → usuário: ${adminUsername}  senha provisória: ${adminPassword}\n  (troca obrigatória no primeiro acesso)\n`);
  }
}

/**
 * Garante a estrutura mínima (diocese, uma cidade e uma paróquia) e liga à primeira paróquia tudo o que
 * ainda não tem paróquia: comunidades, clero, pastorais e contas de Pároco. Bancos da versão de paróquia
 * única aproveitam a identificação que estava salva (meta 'parish').
 */
function ensureStructure(db, D) {
  // a diocese já foi criada na abertura do banco (db.js: ensureFirstDiocese)
  if (!db.prepare('SELECT 1 FROM parishes LIMIT 1').get()) {
    let old = {};
    try { old = JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'parish'").get()?.value || '{}'); } catch { old = {}; }
    const p = { ...D.PARISH_DEFAULTS, ...old, matriz: { ...D.PARISH_DEFAULTS.matriz, ...(old.matriz || {}) } };
    const dio = firstDioceseId(db);
    let city = db.prepare('SELECT id FROM cities WHERE name = ? AND uf = ? AND diocese_id = ?').get(p.city, p.uf, dio);
    if (!city) {
      const m = require('./municipios').find(p.city, p.uf);   // coordenadas do IBGE, se a cidade existir
      city = { id: uid('cid') };
      db.prepare('INSERT INTO cities (id, diocese_id, name, uf, lat, lng) VALUES (?, ?, ?, ?, ?, ?)').run(city.id, dio, p.city, p.uf, m?.lat ?? null, m?.lng ?? null);
    }
    db.prepare('INSERT INTO parishes (id, city_id, name, patron, address, phone, email, lat, lng) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(uid('p'), city.id, p.parish, p.patron || '', p.address || '', p.phone || '', p.email || '', p.matriz.lat, p.matriz.lng);
  }
  assignOrphans(db);
  fillDiocese(db);
}

/**
 * Cria uma diocese nova com o primeiro administrador (senha provisória) — implantação de uma diocese.
 * Na etapa 2 do plano, a tela do operador da plataforma usa esta função.
 */
function createDiocese(db, { name, bishop = '', address = '', phone = '', email = '', adminUsername, adminName = 'Administrador diocesano', adminPassword, cities = [] }) {
  const id = uid('d');
  db.tx(() => {
    db.prepare('INSERT INTO dioceses (id, name, bishop, address, phone, email) VALUES (?, ?, ?, ?, ?, ?)').run(id, name, bishop, address, phone, email);
    if (bishop) db.prepare("INSERT INTO bishops (id, diocese_id, name, role) VALUES (?, ?, ?, 'diocesano')").run(uid('b'), id, bishop);
    db.prepare(`INSERT INTO users (id, username, name, role, title, visitor_type, password_hash, must_change_password, diocese_id)
                VALUES (?, ?, ?, 'admin', 'Administrador diocesano', 'agente', ?, 1, ?)`)
      .run(uid('u'), adminUsername, adminName, hashPassword(adminPassword), id);
    const insCity = db.prepare('INSERT INTO cities (id, diocese_id, name, uf, lat, lng) VALUES (?, ?, ?, ?, ?, ?)');
    for (const c of cities) {
      const m = c.lat != null ? c : require('./municipios').find(c.name, c.uf);   // coordenadas do IBGE
      insCity.run(uid('cid'), id, m?.name || c.name, m?.uf || c.uf, m?.lat ?? null, m?.lng ?? null);
    }
  });
  return id;
}

/** Conta do operador da plataforma (sem diocese). Criada na primeira execução, com senha provisória. */
function seedOperator(db, { username = 'operador', password = '12345', announce = false } = {}) {
  if (db.prepare("SELECT 1 FROM users WHERE role = 'operador' LIMIT 1").get()) return;
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    console.warn(`Aviso: o usuário "${username}" já existe numa diocese; a conta do operador da plataforma não foi criada (defina PLATFORM_USERNAME).`);
    return;
  }
  db.prepare(`INSERT INTO users (id, username, name, role, title, visitor_type, password_hash, must_change_password, diocese_id)
              VALUES (?, ?, 'Operador da plataforma', 'operador', 'Equipe da plataforma', 'agente', ?, 1, NULL)`)
    .run(uid('op'), username, hashPassword(password));
  if (announce) console.log(`\n  Conta do operador da plataforma criada → usuário: ${username}  senha provisória: ${password}\n  (troca obrigatória no primeiro acesso)\n`);
}

/** Liga à primeira paróquia o que estiver sem paróquia (comunidades, clero, pastorais, contas de Pároco). */
function assignOrphans(db) {
  const first = db.prepare('SELECT id FROM parishes WHERE diocese_id IS NULL OR diocese_id = ? ORDER BY created_at, id LIMIT 1').get(firstDioceseId(db));
  if (!first) return;
  for (const t of ['communities', 'clergy', 'ministries']) db.prepare(`UPDATE ${t} SET parish_id = ? WHERE parish_id IS NULL`).run(first.id);
  db.prepare("UPDATE users SET parish_id = ? WHERE role = 'paroco' AND parish_id IS NULL").run(first.id);
}

/** Clero de exemplo do modo demonstração (só se a paróquia ainda não tiver clero cadastrado). */
function seedDemoClergy(db) {
  if (db.prepare('SELECT 1 FROM clergy LIMIT 1').get()) return;
  const ins = db.prepare('INSERT INTO clergy (id, role, name, phone, email, since, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const hasU1 = db.prepare("SELECT 1 FROM users WHERE id = 'u1'").get();
  ins.run(uid('cl'), 'paroco', 'Padre Responsável', '(44) 3555-0100', 'paroquia@exemplo.org', daysAgoISO(900), hasU1 ? 'u1' : null);
  ins.run(uid('cl'), 'vigario', 'Pe. Marcos Vinícius Ribeiro', '(44) 99800-1122', '', daysAgoISO(300), null);
  ins.run(uid('cl'), 'diacono', 'Diác. José Carlos Mendonça', '(44) 99800-3344', '', daysAgoISO(1500), null);
}

/** Pastorais e serviços de exemplo do modo demonstração (só se ainda não houver nenhum cadastrado). */
function seedDemoMinistries(db) {
  if (db.prepare('SELECT 1 FROM ministries LIMIT 1').get()) return;
  const ins = db.prepare('INSERT INTO ministries (id, name, kind, audience, description, hex, coordinator_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const mem = db.prepare('INSERT OR IGNORE INTO ministry_members (ministry_id, user_id, since) VALUES (?, ?, ?)');
  const has = id => !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id);
  const data = [
    ['Pastoral da Saúde', 'pastoral', 'Enfermos, idosos e acamados', 'Visita aos enfermos em casa e no hospital, escuta, oração e encaminhamento dos pedidos de sacramentos ao Pároco.', '#059669', 'u2', ['u2', 'u4']],
    ['Ministros Extraordinários da Sagrada Comunhão', 'servico', 'Enfermos e pessoas impossibilitadas de ir à missa', 'Levam a Eucaristia aos enfermos e auxiliam na distribuição da Comunhão nas celebrações.', '#c9a227', 'u3', ['u3']],
    ['Pastoral da Criança', 'pastoral', 'Crianças de 0 a 6 anos e gestantes', 'Acompanhamento do desenvolvimento das crianças e orientação às famílias e gestantes nas visitas domiciliares.', '#db2777', null, ['u2']]
  ];
  for (const [name, kind, audience, description, hex, coord, members] of data) {
    const id = uid('m');
    ins.run(id, name, kind, audience, description, hex, coord && has(coord) ? coord : null);
    members.filter(has).forEach((u, i) => mem.run(id, u, daysAgoISO(400 - i * 90)));
  }
}

/** Usuários de exemplo do modo demonstração (idempotente). */
function seedDemoUsers(db, password = '1234') {
  const insU = db.prepare('INSERT OR IGNORE INTO users (id, username, name, role, title, visitor_type, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insUC = db.prepare('INSERT OR IGNORE INTO user_communities (user_id, community_id) VALUES (?, ?)');
  for (const u of USERS) {
    const r = insU.run(u.id, u.username, u.name, u.role, u.title, u.visitorType, hashPassword(password));
    if (r.changes) u.communities.forEach(c => insUC.run(u.id, c));
  }
}

/** IDs dos assistidos fictícios (a1…a15) — usados para inserir sem duplicar e para remover depois. */
const DEMO_ASSISTIDO_IDS = RAW.map(r => r[0]);

/**
 * Insere os assistidos fictícios com visitas e alertas. Os que já existem (mesmo id) são pulados.
 * @returns {{ assistidos: number, visitas: number, alertas: number, pulados: number }}
 */
function insertDemoAssistidos(db) {
  const insC = db.prepare('INSERT OR IGNORE INTO communities (id, name, short, hex, rural, path, sort) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort), -1) AS m FROM communities').get().m;
  COMMUNITIES.forEach((c, i) => insC.run(c.id, c.name, c.short, c.hex, c.rural ? 1 : 0, JSON.stringify(c.path), maxSort + 1 + i));
  const exists = db.prepare('SELECT 1 FROM assistidos WHERE id = ?');
  const insA = db.prepare(`INSERT INTO assistidos (id, name, age, phone, address, community_id, conditions, notes, lat, lng, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insV = db.prepare('INSERT INTO visits (id, assistido_id, date, visitor_type, services, note, by_label) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insAl = db.prepare('INSERT INTO alerts (id, assistido_id, date, by_label, note) VALUES (?, ?, ?, ?, ?)');
  const out = { assistidos: 0, visitas: 0, alertas: 0, pulados: 0 };
  const added = new Set();
  for (const a of demoAssistidos()) {
    if (exists.get(a.id)) { out.pulados++; continue; }
    // a8 no protótipo tem coordenadas inválidas (70, 28) — usa o centro da comunidade
    const okGeo = a.lat < 0 && a.lat > -90 && a.lng < 0;
    const geo = okGeo ? { lat: a.lat, lng: a.lng } : centroid(COMMUNITIES.find(c => c.id === a.communityId).path);
    insA.run(a.id, a.name, a.age, a.phone, a.address, a.communityId, JSON.stringify(a.conditions), a.notes, geo.lat, geo.lng, a.createdAt);
    a.visits.forEach(v => { insV.run(v.id, a.id, v.date, v.visitorType, JSON.stringify(v.services), v.note, v.by); out.visitas++; });
    added.add(a.id); out.assistidos++;
  }
  for (const al of demoAlerts()) if (added.has(al.assistidoId)) { insAl.run(al.id, al.assistidoId, al.date, al.by, al.note); out.alertas++; }
  // LGPD: consentimento dos exemplos (dois ficam pendentes, para mostrar o aviso na ficha)
  const insCs = db.prepare(`INSERT INTO consents (id, assistido_id, granted_by, responsible_name, relationship, method, date, purpose)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const PENDENTES = new Set(['a7', 'a14']);
  for (const a of demoAssistidos()) {
    if (!added.has(a.id) || PENDENTES.has(a.id)) continue;
    const resp = (a.age || 0) >= 85;
    insCs.run(uid('cs'), a.id, resp ? 'responsavel' : 'titular', resp ? 'Familiar responsável' : '', resp ? 'Filho(a)' : '',
              resp ? 'papel' : 'verbal', a.createdAt, CONSENT_PURPOSE);
  }
  assignOrphans(db);   // comunidades de exemplo recriadas ficam na primeira paróquia
  fillDiocese(db);     // e na primeira diocese
  return out;
}

/** Remove os assistidos fictícios (visitas e alertas saem junto, em cascata). */
function removeDemoAssistidos(db) {
  const ph = DEMO_ASSISTIDO_IDS.map(() => '?').join(',');
  return db.prepare(`DELETE FROM assistidos WHERE id IN (${ph})`).run(...DEMO_ASSISTIDO_IDS).changes;
}

/** Apaga assistidos/visitas/alertas e recria os dados fictícios de demonstração. */
function seedDemoData(db) {
  // só os dados da primeira diocese (a dos exemplos); as outras dioceses não são tocadas
  const dio = firstDioceseId(db);
  for (const t of ['alerts', 'visits', 'consents', 'assistidos']) db.prepare(`DELETE FROM ${t} WHERE diocese_id = ? OR diocese_id IS NULL`).run(dio);
  insertDemoAssistidos(db);
}

module.exports = { createDiocese, seedOperator, COMMUNITIES, USERS, DEMO_ASSISTIDO_IDS, ensureStructure, assignOrphans, seedBase, seedDemoUsers, seedDemoClergy, seedDemoMinistries, seedDemoData, insertDemoAssistidos, removeDemoAssistidos, uid };

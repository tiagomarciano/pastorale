'use strict';
const path = require('node:path');
const express = require('express');
const D = require('./domain');
const Auth = require('./auth');
const TOTP = require('./totp');
const Basemap = require('./basemap');
const Municipios = require('./municipios');
const { createRepo } = require('./repo');
const { firstDioceseId } = require('./db');
const { createDiocese, seedOperator } = require('./seed');
const { ensureStructure, seedBase, seedDemoUsers, seedDemoClergy, seedDemoMinistries, seedDemoData, USERS: DEMO_USERS, uid } = require('./seed');

/**
 * Cria o app Express.
 * @param {object} opts
 * @param {import('node:sqlite').DatabaseSync} opts.db
 * @param {boolean} [opts.demo]       modo demonstração (troca de perfil sem PIN + restaurar dados)
 * @param {string}  [opts.adminUsername]  login do administrador padrão (criado se não existir)
 * @param {string}  [opts.adminPassword]  senha inicial do administrador padrão
 * @param {string}  [opts.demoPassword]   senha dos usuários de exemplo (modo demonstração)
 * @param {string}  [opts.publicDir]  pasta com o frontend
 */
function createApp({ db, demo = false, adminUsername = 'admin.cm', adminPassword = '12345', demoPassword = '1234', publicDir = path.join(__dirname, '..', 'public'),
                     retentionJob = true, overpassUrls = null, fetchImpl = null, platformUsername = 'operador', platformPassword = '12345', cityMaps = false, announceCredentials = false }) {
  const repo = createRepo(db);
  seedBase(db, { adminUsername, adminPassword, announce: announceCredentials });
  seedOperator(db, { username: platformUsername, password: platformPassword, announce: announceCredentials });   // equipe da plataforma (sem diocese)
  if (demo) { seedDemoUsers(db, demoPassword); seedDemoClergy(db); seedDemoMinistries(db); }
  ensureStructure(db, D);   // diocese → cidades → paróquias; o que estiver sem paróquia vai para a primeira

  /* ---------- Estrutura: diocese, cidades e paróquias ---------- */
  // Cada conta pertence a uma diocese: toda consulta abaixo recebe a diocese de quem pede (u.dioceseId)
  const dioceseRow = dio => db.prepare('SELECT * FROM dioceses WHERE id = ?').get(dio || '');
  // Endereço da cúria em partes (campos separados, como o do usuário)
  const addrParts = r => Object.fromEntries(Object.entries(D.ADDRESS_FIELDS).map(([k, col]) => [k, r?.[col] || '']));
  const findCity = (name, uf) => Municipios.find(name, uf);
  /** Lê o endereço do corpo (se veio algum campo dele) e devolve { parts, text } ou null (não mexer). */
  const dioceseAddress = body => Object.keys(D.ADDRESS_FIELDS).some(k => k in (body || {}))
    ? (p => ({ parts: p, text: D.composeAddress(p) }))(D.validateFullAddress(body, { findCity })) : null;
  const saveDioceseAddress = (dio, a) => {
    if (!a) return;
    for (const [k, col] of Object.entries(D.ADDRESS_FIELDS)) db.prepare(`UPDATE dioceses SET ${col} = ? WHERE id = ?`).run(a.parts[k], dio);
    db.prepare('UPDATE dioceses SET address = ? WHERE id = ?').run(a.text, dio);
  };
  const getDiocese = dio => {
    const r = dioceseRow(dio) || {};
    return { ...D.DIOCESE_DEFAULTS, name: r.name || D.DIOCESE_DEFAULTS.name, bishop: r.bishop || '', bishops: bishopsOf(dio), address: r.address || '', addressParts: addrParts(r), phone: r.phone || '', whatsapp: r.whatsapp || '', email: r.email || '' };
  };
  // Bispos da diocese (lista) — dioceses.bishop guarda só o nome principal, para resumos
  const bishopsOf = dio => db.prepare(`SELECT * FROM bishops WHERE diocese_id = ? ORDER BY CASE role WHEN 'diocesano' THEN 0 WHEN 'administrador' THEN 1
      WHEN 'coadjutor' THEN 2 WHEN 'auxiliar' THEN 3 ELSE 4 END, sort, name`).all(dio || '')
    .map(b => {
      const u = b.user_id ? db.prepare("SELECT username, active, must_change_password FROM users WHERE id = ? AND role = 'bispo'").get(b.user_id) : null;
      return { id: b.id, name: b.name, role: b.role, roleLabel: D.BISHOP_ROLES[b.role], since: b.since || '',
               birthDate: b.birth_date || '', priestlyOrdination: b.priestly_ordination || '', episcopalOrdination: b.episcopal_ordination || '',
               userId: u ? b.user_id : '', access: u ? { username: u.username, active: !!u.active, mustChangePassword: !!u.must_change_password } : null };
    });
  // Conta de bispo: painel analítico da diocese, só leitura (criada pelo operador da plataforma)
  function createBispoUser(dio, a) {
    const nid = uid('u');
    db.prepare(`INSERT INTO users (id, username, name, role, title, visitor_type, password_hash, must_change_password, diocese_id)
                VALUES (?, ?, ?, 'bispo', 'Bispo', 'agente', ?, 1, ?)`).run(nid, a.username, a.name, Auth.hashPassword(a.password), dio);
    db.prepare("UPDATE users SET funcao = 'bispo', gender = 'M' WHERE id = ?").run(nid);
    return nid;
  }
  // Grava a lista de bispos (cadastro do administrador da diocese). Acesso ao painel: cria (account) ou associa (userId) uma conta de bispo. Devolve as contas criadas (para mostrar a senha provisória uma vez).
  function setBishops(dio, list, { manage = true } = {}) {
    const prev = new Set(db.prepare('SELECT user_id FROM bishops WHERE diocese_id = ? AND user_id IS NOT NULL').all(dio).map(r => r.user_id));
    const created = [], used = new Set();
    for (const b of list) {
      if (!manage) { b.userId = prev.has(b.userId) ? b.userId : ''; b.account = null; }
      if (b.account) {
        let a;
        try { a = newAdminData({ ...b.account, name: b.name }); }
        catch (e) { throw fail(e.status || 400, `Acesso de ${b.name}: ${e.message}`, 'bishops'); }
        if (created.some(c => c.username === a.username)) throw fail(409, `Acesso de ${b.name}: esse nome de usuário já está em uso.`, 'bishops');
        b.userId = createBispoUser(dio, a);
        created.push({ name: b.name, username: a.username, password: a.password });
      } else if (b.userId) {
        if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND diocese_id = ? AND role = 'bispo'").get(b.userId, dio)) throw fail(400, `Acesso de ${b.name}: conta não encontrada.`, 'bishops');
        if (manage) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(b.name, b.userId);   // a conta acompanha o nome do cadastro
      }
      if (b.userId && used.has(b.userId)) throw fail(400, `A mesma conta de acesso foi escolhida para dois bispos.`, 'bishops');
      if (b.userId) used.add(b.userId);
    }
    db.prepare('DELETE FROM bishops WHERE diocese_id = ?').run(dio);
    const ins = db.prepare('INSERT INTO bishops (id, diocese_id, name, role, since, sort, birth_date, priestly_ordination, episcopal_ordination, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    list.forEach((b, i) => ins.run(uid('b'), dio, b.name, b.role, b.since || '', i, b.birthDate || '', b.priestlyOrdination || '', b.episcopalOrdination || '', b.userId || null));
    db.prepare('UPDATE dioceses SET bishop = ? WHERE id = ?').run(D.mainBishop(list), dio);
    return created;
  }
  const bishopsText = list => list.map(b => `${b.name} (${D.BISHOP_ROLES[b.role].toLowerCase()})`).join('; ') || 'nenhum';
  const dioSettings = dio => { try { return JSON.parse(dioceseRow(dio)?.settings || '{}'); } catch { return {}; } };
  const saveDioSettings = (dio, patch) => db.prepare('UPDATE dioceses SET settings = ? WHERE id = ?').run(JSON.stringify({ ...dioSettings(dio), ...patch }), dio);
  const PARISH_ADDR = { addrStreet: 'addr_street', addrNumber: 'addr_number', addrDistrict: 'addr_district', addrComplement: 'addr_complement', addrZip: 'addr_zip', addrReference: 'addr_reference' };
  const parishFromRow = r => r && ({ id: r.id, cityId: r.city_id, city: r.city_name, uf: r.uf, name: r.name, patron: r.patron, address: r.address,
                                     phone: r.phone, whatsapp: r.whatsapp || '', email: r.email, matriz: { lat: r.lat, lng: r.lng }, patronFeast: r.patron_feast || '', foundedAt: r.founded_at || '',
                                     addressParts: { ...Object.fromEntries(Object.entries(PARISH_ADDR).map(([k, col]) => [k, r[col] || ''])), addrCity: r.city_name, addrUf: r.uf } });
  // Endereço da matriz em campos separados: cidade e UF são as da cidade da paróquia. Devolve { parts, text } ou null (não veio no corpo).
  function parishAddress(body, cityId, dio) {
    if (!Object.keys(PARISH_ADDR).some(k => k in (body || {}))) return null;
    const c = db.prepare('SELECT name, uf FROM cities WHERE id = ? AND diocese_id = ?').get(cityId || '', dio || '');
    let parts;
    try { parts = D.validateFullAddress({ ...body, addrCity: c?.name || '', addrUf: c?.uf || '' }); }
    catch (e) { throw fail(400, e.message, e.field); }
    return { parts, text: D.composeAddress(parts) };
  }
  function saveParishAddress(pid, a) {
    if (!a) return;
    for (const [k, col] of Object.entries(PARISH_ADDR)) db.prepare(`UPDATE parishes SET ${col} = ? WHERE id = ?`).run(a.parts[k] || '', pid);
    db.prepare('UPDATE parishes SET address = ? WHERE id = ?').run(a.text, pid);
  }
  const PARISH_SQL = 'SELECT p.*, c.name AS city_name, c.uf FROM parishes p JOIN cities c ON c.id = p.city_id';
  // paróquia só é encontrada dentro da diocese informada
  const parish = (id, dio) => parishFromRow(db.prepare(`${PARISH_SQL} WHERE p.id = ? AND p.diocese_id = ?`).get(id || '', dio || ''));
  const parishesAll = dio => db.prepare(`${PARISH_SQL} WHERE p.diocese_id = ? ORDER BY c.name, p.name`).all(dio || '').map(parishFromRow);
  const canManageParish = (u, pid) => !!pid && (u.role === 'admin' ? u.parishIds.includes(pid) : u.role === 'paroco' && u.parishId === pid);
  const workAreaFor = (pid, dio) => D.areaAround((parish(pid, dio) || parishesAll(dio)[0]).matriz);
  // Paróquia de um cadastro novo: o Pároco usa a sua; o administrador informa (ou a única existente)
  function targetParish(u, bodyPid) {
    if (u.role === 'paroco') { if (!u.parishId) throw fail(400, 'Sua conta de Pároco não está ligada a uma paróquia. Fale com o administrador.'); return u.parishId; }
    const all = parishesAll(u.dioceseId);
    const pid = bodyPid || (all.length === 1 ? all[0].id : null);
    if (!pid || !parish(pid, u.dioceseId)) throw fail(400, 'Escolha a paróquia.', 'parishId');
    return pid;
  }
  // Conta de outra pessoa, só se for da mesma diocese (senão: "não encontrado")
  const sameDioUser = (u, id) => { const x = repo.user(id || ''); return x && x.dioceseId === u.dioceseId ? x : null; };
  function structure(u) {
    const dio = u.dioceseId;
    const counts = db.prepare('SELECT parish_id AS id, COUNT(*) AS n FROM communities WHERE diocese_id = ? GROUP BY parish_id').all(dio);
    const assist = db.prepare('SELECT c.parish_id AS id, COUNT(*) AS n FROM assistidos a JOIN communities c ON c.id = a.community_id WHERE a.active = 1 AND a.diocese_id = ? GROUP BY c.parish_id').all(dio);
    const parocos = db.prepare("SELECT parish_id AS id, name FROM clergy WHERE role = 'paroco' AND active = 1 AND diocese_id = ?").all(dio);
    const by = (rows, id) => rows.find(r => r.id === id);
    const parishes = parishesAll(dio).map(p => ({ ...p, communities: by(counts, p.id)?.n || 0, assistidos: by(assist, p.id)?.n || 0, paroco: by(parocos, p.id)?.name || '',
                                                  mine: u.parishIds.includes(p.id), canManage: canManageParish(u, p.id) }));
    const cities = db.prepare('SELECT * FROM cities WHERE diocese_id = ? ORDER BY name').all(dio).map(c => ({ id: c.id, name: c.name, uf: c.uf,
      center: c.lat != null ? { lat: c.lat, lng: c.lng } : null, map: cityMapMeta(c.id), parishes: parishes.filter(p => p.cityId === c.id) }));
    const diocese = { id: dio, ...getDiocese(dio) };
    // administrador: contas de bispo da diocese, para associar no cadastro de bispos
    if (u.role === 'admin') diocese.bishopUsers = db.prepare("SELECT id, username, name, active FROM users WHERE diocese_id = ? AND role = 'bispo' ORDER BY name").all(dio)
      .map(x => ({ id: x.id, username: x.username, name: x.name, active: !!x.active }));
    return { diocese, cities };
  }

  /* ---------- Pastorais e serviços ---------- */
  function ministriesList(parishIds = null) {
    const members = db.prepare(`SELECT mm.ministry_id, mm.since, u.id, u.name, u.username, u.role, u.title, u.active
                                FROM ministry_members mm JOIN users u ON u.id = mm.user_id ORDER BY u.active DESC, u.name`).all();
    return db.prepare('SELECT * FROM ministries ORDER BY active DESC, name').all()
      .filter(m => !parishIds || parishIds.includes(m.parish_id)).map(m => ({
      id: m.id, parishId: m.parish_id, name: m.name, kind: m.kind, kindLabel: D.MINISTRY_KINDS[m.kind], audience: m.audience, description: m.description,
      hex: m.hex, coordinatorId: m.coordinator_id, active: !!m.active,
      members: members.filter(x => x.ministry_id === m.id).map(x => ({ id: x.id, name: x.name, username: x.username, role: x.role, title: x.title, active: !!x.active, since: x.since }))
    }));
  }
  const ministry = (id, parishIds) => ministriesList(parishIds).find(m => m.id === id) || null;

  const clergyFromRow = r => ({ id: r.id, parishId: r.parish_id, role: r.role, roleLabel: D.CLERGY_ROLES[r.role], name: r.name, phone: r.phone, email: r.email,
                                since: r.since, ordainedAt: r.ordained_at || null, notes: r.notes, userId: r.user_id, active: !!r.active });
  const clergyList = (parishId, { includeInactive = true } = {}) => db.prepare(`SELECT * FROM clergy WHERE parish_id = ? ${includeInactive ? '' : 'AND active = 1'}
      ORDER BY active DESC, CASE role WHEN 'paroco' THEN 0 WHEN 'vigario' THEN 1 ELSE 2 END, name`).all(parishId || '').map(clergyFromRow);
  const isEmpty = !db.prepare('SELECT 1 FROM assistidos LIMIT 1').get();
  if (demo && isEmpty && !db.prepare("SELECT 1 FROM meta WHERE key = 'demo_seeded'").get()) {
    db.tx(() => { seedDemoData(db); db.prepare("INSERT INTO meta (key, value) VALUES ('demo_seeded', datetime('now')) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(); });
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1' || !!process.env.VERCEL);   // na Vercel há sempre um proxy na frente
  app.use(express.json({ limit: '200kb' }));
  // Política de segurança de conteúdo: scripts só do próprio sistema (public/vendor) e os blocos da página, pelo hash.
  // Mapas (imagens) e serviços de endereço/OSM (fetch) podem vir de qualquer https; nada de plugins, nem de outro site embutindo o app.
  const CSP = (() => {
    let html = ''; try { html = require('node:fs').readFileSync(path.join(publicDir, 'index.html'), 'utf8'); } catch { /* sem frontend (testes) */ }
    const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => `'sha256-${require('node:crypto').createHash('sha256').update(m[1]).digest('base64')}'`);
    return [`default-src 'self'`, `script-src 'self' ${hashes.join(' ')} https://maps.googleapis.com https://maps.gstatic.com`,
      `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`, `font-src 'self' https://fonts.gstatic.com data:`,
      `img-src 'self' data: blob: https:`, `connect-src 'self' https:`, `worker-src 'self'`, `manifest-src 'self'`,
      `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'`].join('; ');
  })();
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN',
              'Content-Security-Policy': CSP, 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self)', 'Cross-Origin-Opener-Policy': 'same-origin' });
    // HTTPS (direto ou atrás de proxy com TRUST_PROXY=1): o navegador passa a recusar http neste endereço
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  const api = express.Router();
  const baseAuth = Auth.requireAuth(db, id => repo.user(id));
  // Política da diocese: Pároco/admin sem verificação em duas etapas só podem ativá-la (ou sair)
  const MFA_SETUP_PATHS = ['/me', '/bootstrap', '/auth/logout', '/auth/password', '/auth/mfa/setup', '/auth/mfa/enable'];
  const PASSWORD_PATHS = ['/me', '/bootstrap', '/auth/logout', '/auth/password'];
  // Bispo: só o painel analítico da diocese (números), a própria conta e a estrutura (nomes de cidades e paróquias)
  // Administrador da diocese: configura as paróquias e acompanha o painel analítico; assistidos, visitas e pedidos ficam na paróquia
  const ADMIN_BLOCKED = /^\/(assistidos|alerts|visits|sync)(\/|$)/;
  const ADMIN_SO_ANALITICO = 'O administrador da diocese configura as paróquias e acompanha os números no painel; assistidos, visitas e pedidos ficam com a paróquia.';
  const BISPO_PATHS = ['/me', '/bootstrap', '/auth/logout', '/auth/password', '/auth/mfa/setup', '/auth/mfa/enable', '/auth/mfa/disable', '/auth/mfa/recovery', '/structure', '/stats', '/geo/municipios'];
  // Operador da plataforma: só a área da plataforma e a própria conta (nunca dados das dioceses).
  // Contas de diocese: nunca a área da plataforma; diocese suspensa ou encerrada não entra.
  const isPlatformPath = p => p === '/platform' || p.startsWith('/platform/');
  const OPERATOR_PATHS = ['/geo/municipios', '/me', '/bootstrap', '/auth/logout', '/auth/password', '/auth/mfa/setup', '/auth/mfa/enable', '/auth/mfa/disable', '/auth/mfa/recovery'];
  const dioceseStatus = dio => dioceseRow(dio)?.status || 'encerrada';
  const SUSPENDED_MSG = { suspensa: 'O acesso desta diocese está suspenso. Fale com a administração da diocese.', encerrada: 'O acesso desta diocese foi encerrado.' };
  const auth = (req, res, next) => baseAuth(req, res, err => {
    if (err) return next(err);
    if (req.user.role === 'operador') {
      if (!isPlatformPath(req.path) && !OPERATOR_PATHS.includes(req.path))
        return res.status(403).json({ error: 'A conta da plataforma não acessa os dados das dioceses.', code: 'platform_only' });
    } else {
      if (isPlatformPath(req.path)) return res.status(403).json({ error: 'Apenas o operador da plataforma pode fazer isso.' });
      const st = dioceseStatus(req.user.dioceseId);
      if (st !== 'ativa' && req.path !== '/auth/logout') return res.status(403).json({ error: SUSPENDED_MSG[st] || SUSPENDED_MSG.encerrada, code: 'diocese_suspended' });
    }
    if (req.user.role === 'bispo' && !BISPO_PATHS.includes(req.path))
      return res.status(403).json({ error: 'A conta do bispo acompanha o painel analítico da diocese; os cadastros ficam com as paróquias.', code: 'bispo_readonly' });
    // Senha provisória: só dá para trocar a senha (ou sair) antes de usar o sistema
    if (req.user.mustChangePassword && !PASSWORD_PATHS.includes(req.path))
      return res.status(403).json({ error: 'Troque a senha provisória para continuar.', code: 'password_change_required' });
    if (mfaSetupRequired(req.user) && !MFA_SETUP_PATHS.includes(req.path))
      return res.status(403).json({ error: 'Ative a verificação em duas etapas para continuar (exigência da diocese).', code: 'mfa_setup_required' });
    if (req.user.role === 'admin' && ADMIN_BLOCKED.test(req.path))
      return res.status(403).json({ error: ADMIN_SO_ANALITICO, code: 'admin_analytics' });
    next();
  });
  const wrap = fn => (req, res, next) => { try { const r = fn(req, res, next); if (r && r.catch) r.catch(next); } catch (e) { next(e); } };
  const fail = (status, msg, field) => Object.assign(new Error(msg), { status, field });

  /* ---------- escopo: cada agente só enxerga as próprias comunidades ---------- */
  const scope = u => u.communities;
  function getScopedAssistido(req, id) {
    const a = repo.assistido(id);
    if (!a || !scope(req.user).includes(a.communityId)) throw fail(404, 'Assistido não encontrado.');
    return a;
  }
  const scopedAssistido = (u, id) => { const a = repo.assistido(id); if (!a || !scope(u).includes(a.communityId)) throw fail(404, 'Assistido não encontrado.'); return a; };

  /* ---------- LGPD: trilha de auditoria ---------- */
  const nowISO = () => new Date().toISOString();
  const ctxOf = req => ({ user: req.user, ip: req.ip || '' });
  // Assistidos são cadastrados e acompanhados pela paróquia (secretaria, clero, coordenadores e agentes).
  // O administrador da diocese só visualiza: não cadastra, não altera, não registra visitas nem consentimentos.
  const ASSISTIDOS_SO_LEITURA = 'O administrador da diocese só visualiza os assistidos. Cadastros, visitas e alterações são feitos pela paróquia (secretaria, clero, coordenadores e agentes).';
  const assertAssistidosEdit = u => { if (u?.role === 'admin') throw fail(403, ASSISTIDOS_SO_LEITURA); };
  // Comunidades e pastorais (e seus coordenadores, membros e agentes) ficam no nível da paróquia: clero e secretaria.
  // O administrador da diocese só visualiza (exceção: transferir uma comunidade para outra paróquia).
  const PAROQUIA_SO = 'Comunidades e pastorais são cadastradas pela paróquia (clero ou secretaria), que também associa os coordenadores. O administrador da diocese só visualiza.';
  const assertParishLevel = u => { if (u?.role === 'admin') throw fail(403, PAROQUIA_SO); };
  function audit(ctx, action, entity, entityId, { label = '', detail = '', parishId = null, at = null, offline = false } = {}) {
    const u = ctx.user;
    repo.insertAudit({ id: uid('lg'), at: at || ctx.at || nowISO(), userId: u?.id, userName: u?.name || '', action, entity, entityId, label, detail,
                       parishId: parishId || u?.parishId || u?.parishIds?.[0] || null, ip: ctx.ip || '', offline: offline || ctx.offline,
                       dioceseId: ctx.dioceseId || u?.dioceseId });
  }
  const auditA = (ctx, action, a, detail = '', opts = {}) =>
    audit(ctx, action, 'assistido', a.id, { label: a.name, detail, parishId: repo.community(a.communityId)?.parishId, ...opts });

  /* ---------- LGPD: regras de privacidade (retenção, auditoria, 2 etapas) ---------- */
  const getPrivacy = dio => ({ ...D.PRIVACY_DEFAULTS, ...(dioSettings(dio).privacy || {}) });
  const mfaSetupRequired = u => !!u && isGestor(u) && !u.mfaEnabled && getPrivacy(u.dioceseId).requireMfa;

  const publicUser = u => ({ mfaEnabled: !!u.mfaEnabled, mfaSetupRequired: mfaSetupRequired(u), id: u.id, username: u.username, name: u.name, role: u.role, funcao: u.funcao, title: u.title, visitorType: u.visitorType,
                             communities: u.communities, parishId: u.parishId, parishIds: u.parishIds, mustChangePassword: u.mustChangePassword });
  const isGestor = Auth.isGestor;

  /* ================= SISTEMA ================= */
  api.get('/health', (req, res) => res.json({ ok: true, today: D.todayISO(), tz: D.TZ, demo }));

  /* ================= AUTENTICAÇÃO ================= */
  // Contas de exemplo exibidas na tela de login (somente no modo demonstração)
  api.get('/auth/demo-accounts', (req, res) => {
    if (!demo) return res.json([]);
    res.json([
      { username: adminUsername, name: 'Administrador', title: 'Acesso total', password: null },
      { username: platformUsername, name: 'Operador da plataforma', title: 'Cadastro de dioceses', password: null },
      ...DEMO_USERS.map(u => ({ username: u.username, name: u.name, title: u.title, password: demoPassword }))
    ]);
  });

  api.post('/auth/login', wrap((req, res) => {
    const username = Auth.normalizeUsername(req.body?.username);
    const password = String(req.body?.password ?? '');
    if (!username || !password) throw fail(400, 'Informe o usuário e a senha.');
    const key = `${username}|${req.ip}`;
    const wait = Auth.checkLock(key);
    if (wait) throw fail(429, `Muitas tentativas erradas. Tente de novo em ${Math.ceil(wait / 60)} min.`);
    const row = repo.userRowByUsername(username);
    // login antigo do administrador (admin → admin.cm): avisa o novo login em vez de "usuário incorreto"
    if (!row && username === 'admin' && db.prepare("SELECT 1 FROM meta WHERE key = 'admin_renamed_from'").get())
      throw fail(401, 'O login do Administrador mudou. Peça o novo login a quem cuida do sistema (a senha continua a mesma).', 'username');
    if (!row || !Auth.verifyPassword(password, row.password_hash)) {
      if (!row) Auth.burnTime(password);   // mesmo tempo de resposta com ou sem usuário
      const left = Auth.registerFail(key);
      throw fail(401, left > 0 && left < 3 ? `Usuário ou senha incorretos. Restam ${left} tentativa(s).` : 'Usuário ou senha incorretos.');
    }
    if (!row.active) throw fail(403, 'Esta conta está desativada. Fale com o administrador.');
    if (row.role !== 'operador' && dioceseStatus(row.diocese_id) !== 'ativa') throw fail(403, SUSPENDED_MSG[dioceseStatus(row.diocese_id)] || SUSPENDED_MSG.encerrada);
    Auth.clearFails(key);
    // senha vinda da prévia (formato mais fraco): regrava em scrypt agora que a senha digitada foi conferida
    if (Auth.needsRehash(row.password_hash)) db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(Auth.hashPassword(password), row.id);
    const u = repo.user(row.id);
    // Segunda etapa: a senha confere, falta o código do aplicativo autenticador
    if (row.totp_enabled) {
      const challenge = newChallenge(u.id, key);
      return res.json({ mfaRequired: true, challenge, name: u.name });
    }
    const token = Auth.createSession(db, row.id);
    audit({ user: u, ip: req.ip }, 'login', 'usuario', u.id, { label: u.name });
    res.json({ token, user: publicUser(u) });
  }));

  /* ---------- Verificação em duas etapas ---------- */
  const challenges = new Map();   // desafio → { userId, key, until, tries } (5 minutos, 5 tentativas)
  function newChallenge(userId, key) {
    const now = Date.now();
    for (const [k, c] of challenges) if (c.until < now) challenges.delete(k);
    const id = require('node:crypto').randomBytes(24).toString('base64url');
    challenges.set(id, { userId, key, until: now + 5 * 60 * 1000, tries: 0 });
    return id;
  }
  /** Confere código do autenticador (6 dígitos) ou de recuperação (xxxxx-xxxxx); grava o uso. */
  function checkSecondFactor(row, code) {
    const st = TOTP.verify(row.totp_secret, code, row.totp_last_step);
    if (st !== null) { db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(st, row.id); return 'app'; }
    let hashes = []; try { hashes = JSON.parse(row.totp_recovery || '[]'); } catch { hashes = []; }
    const rest = TOTP.useRecoveryCode(hashes, code);
    if (rest) { db.prepare('UPDATE users SET totp_recovery = ? WHERE id = ?').run(JSON.stringify(rest), row.id); return 'recovery'; }
    return null;
  }
  api.post('/auth/mfa/verify', wrap((req, res) => {
    const c = challenges.get(String(req.body?.challenge || ''));
    if (!c || c.until < Date.now()) throw fail(401, 'O tempo para digitar o código acabou. Entre de novo com usuário e senha.');
    const wait = Auth.checkLock(c.key);
    if (wait) throw fail(429, `Muitas tentativas erradas. Tente de novo em ${Math.ceil(wait / 60)} min.`);
    const row = repo.userRow(c.userId);
    if (!row || !row.active) throw fail(401, 'Conta indisponível.');
    const how = checkSecondFactor(row, req.body?.code);
    if (!how) {
      Auth.registerFail(c.key);
      if (++c.tries >= 5) challenges.delete(req.body.challenge);
      throw fail(401, 'Código incorreto. Confira o aplicativo autenticador (o código muda a cada 30 segundos).', 'code');
    }
    challenges.delete(req.body.challenge);
    Auth.clearFails(c.key);
    const u = repo.user(row.id);
    const left = how === 'recovery' ? JSON.parse(repo.userRow(row.id).totp_recovery).length : null;
    audit({ user: u, ip: req.ip }, 'login', 'usuario', u.id, { label: u.name, detail: how === 'recovery' ? `Com código de recuperação (restam ${left})` : 'Com verificação em duas etapas' });
    res.json({ token: Auth.createSession(db, row.id), user: publicUser(u), recoveryLeft: left });
  }));
  // 1) gera um segredo novo (ainda não vale) e o endereço para o QR code
  api.post('/auth/mfa/setup', auth, wrap((req, res) => {
    const row = repo.userRow(req.user.id);
    if (row.totp_enabled) throw fail(409, 'A verificação em duas etapas já está ativa.');
    const secret = TOTP.newSecret();
    db.prepare('UPDATE users SET totp_secret = ?, totp_last_step = 0 WHERE id = ?').run(secret, row.id);
    res.json({ secret, otpauthUrl: TOTP.otpauthUrl(secret, `${row.username} · ${getDiocese(req.user.dioceseId).name}`) });
  }));
  // 2) confirma com o primeiro código do aplicativo: ativa e entrega os códigos de recuperação (uma única vez)
  api.post('/auth/mfa/enable', auth, wrap((req, res) => {
    const row = repo.userRow(req.user.id);
    if (row.totp_enabled) throw fail(409, 'A verificação em duas etapas já está ativa.');
    if (!row.totp_secret) throw fail(400, 'Comece pela leitura do QR code.');
    const st = TOTP.verify(row.totp_secret, req.body?.code, 0);
    if (st === null) throw fail(400, 'Código incorreto. Confira se o relógio do celular está certo e digite o código atual.', 'code');
    const { codes, hashes } = TOTP.newRecoveryCodes();
    db.prepare('UPDATE users SET totp_enabled = 1, totp_last_step = ?, totp_recovery = ? WHERE id = ?').run(st, JSON.stringify(hashes), row.id);
    Auth.destroyUserSessions(db, row.id, req.token);   // outras sessões abertas precisam entrar de novo
    audit(ctxOf(req), 'mfa_on', 'usuario', row.id, { label: row.name });
    res.json({ user: publicUser(repo.user(row.id)), recoveryCodes: codes });
  }));
  api.post('/auth/mfa/disable', auth, wrap((req, res) => {
    const row = repo.userRow(req.user.id);
    if (!row.totp_enabled) throw fail(409, 'A verificação em duas etapas não está ativa.');
    if (!Auth.verifyPassword(String(req.body?.password ?? ''), row.password_hash)) throw fail(400, 'Senha incorreta.', 'password');
    if (isGestor(req.user) && getPrivacy(req.user.dioceseId).requireMfa) throw fail(403, 'A diocese exige a verificação em duas etapas para Párocos e administradores.');
    db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_recovery = '[]', totp_last_step = 0 WHERE id = ?").run(row.id);
    audit(ctxOf(req), 'mfa_off', 'usuario', row.id, { label: row.name });
    res.json(publicUser(repo.user(row.id)));
  }));
  api.post('/auth/mfa/recovery', auth, wrap((req, res) => {   // gerar novos códigos (os antigos deixam de valer)
    const row = repo.userRow(req.user.id);
    if (!row.totp_enabled) throw fail(409, 'A verificação em duas etapas não está ativa.');
    if (!Auth.verifyPassword(String(req.body?.password ?? ''), row.password_hash)) throw fail(400, 'Senha incorreta.', 'password');
    const { codes, hashes } = TOTP.newRecoveryCodes();
    db.prepare('UPDATE users SET totp_recovery = ? WHERE id = ?').run(JSON.stringify(hashes), row.id);
    res.json({ recoveryCodes: codes });
  }));

  // Modo demonstração: troca de perfil sem senha (como no protótipo)
  api.post('/auth/demo-login', auth, wrap((req, res) => {
    if (!demo) throw fail(404, 'Indisponível.');
    const u = sameDioUser(req.user, String(req.body?.userId || ''));
    if (!u || !u.active) throw fail(404, 'Usuário não encontrado.');
    Auth.destroySession(db, req.token);
    res.json({ token: Auth.createSession(db, u.id), user: publicUser(u) });
  }));

  api.post('/auth/logout', auth, (req, res) => { Auth.destroySession(db, req.token); res.status(204).end(); });

  // Troca da própria senha; encerra as outras sessões abertas desta conta
  api.put('/auth/password', auth, wrap((req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!Auth.verifyPassword(String(currentPassword ?? ''), repo.userRow(req.user.id).password_hash)) throw fail(400, 'A senha atual está incorreta.', 'currentPassword');
    const err = Auth.passwordError(newPassword, { username: req.user.username });
    if (err) throw fail(400, err, 'newPassword');
    if (String(newPassword) === String(currentPassword)) throw fail(400, 'A nova senha precisa ser diferente da atual.', 'newPassword');
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(Auth.hashPassword(newPassword), req.user.id);
    Auth.destroyUserSessions(db, req.user.id, req.token);
    res.json(publicUser(repo.user(req.user.id)));
  }));

  api.get('/me', auth, (req, res) => res.json(publicUser(req.user)));

  // Sacramentos ministrados pelo padre nos últimos 90 dias: Unção dos Enfermos e Confissão, por padre (só números)
  function sacramentsOf(pid) {
    const since = D.daysAgoISO(90);
    const rows = db.prepare(`SELECT v.services, v.by_label, COALESCE(ua.name, uc.name) AS uname, COALESCE(v.agent_id, v.created_by) AS uid
                             FROM visits v JOIN assistidos a ON a.id = v.assistido_id JOIN communities c ON c.id = a.community_id
                             LEFT JOIN users ua ON ua.id = v.agent_id LEFT JOIN users uc ON uc.id = v.created_by
                             WHERE c.parish_id = ? AND v.visitor_type = 'paroco' AND v.date >= ?`).all(pid, since);
    const out = { uncao: 0, confissao: 0, visitas: 0, byPriest: [] }, by = new Map();
    for (const r of rows) {
      let sv = []; try { sv = JSON.parse(r.services) || []; } catch {}
      const u = sv.includes('uncao'), cf = sv.includes('confissao');
      if (!u && !cf) continue;
      out.visitas++; if (u) out.uncao++; if (cf) out.confissao++;
      const name = r.uname || r.by_label || 'Padre', key = name.trim().toLowerCase();   // registros antigos só têm o nome
      const x = by.get(key) || { name, uncao: 0, confissao: 0, visitas: 0 };
      x.visitas++; if (u) x.uncao++; if (cf) x.confissao++; by.set(key, x);
    }
    out.byPriest = [...by.values()].sort((a, b) => b.visitas - a.visitas);
    return out;
  }

  // Painel do bispo e do administrador da diocese: números agregados de cada paróquia (sem nomes de assistidos nem anotações)
  function parishPanel(dio) {
    const n = (sql, ...a) => db.prepare(sql).get(...a)?.n || 0;
    return parishesAll(dio).map(p => {
      const open = db.prepare(`SELECT MIN(al.date) AS oldest, COUNT(*) AS n FROM alerts al JOIN assistidos a ON a.id = al.assistido_id JOIN communities c ON c.id = a.community_id
                               WHERE al.resolved = 0 AND a.active = 1 AND c.parish_id = ?`).get(p.id);
      const clergy = db.prepare('SELECT role, name FROM clergy WHERE parish_id = ? AND active = 1').all(p.id);
      const gestao = db.prepare("SELECT MAX(last_login_at) AS last, COUNT(*) AS n FROM users WHERE role = 'paroco' AND active = 1 AND parish_id = ?").get(p.id);
      return {
        id: p.id,
        openRequests: open?.n || 0, oldestRequest: open?.oldest || null,
        agents: n(`SELECT COUNT(DISTINCT u.id) AS n FROM users u JOIN user_communities uc ON uc.user_id = u.id JOIN communities c ON c.id = uc.community_id
                   WHERE u.role = 'agente' AND u.active = 1 AND c.parish_id = ?`, p.id),
        communitiesNoAgent: n(`SELECT COUNT(*) AS n FROM communities c WHERE c.parish_id = ? AND NOT EXISTS (SELECT 1 FROM user_communities uc JOIN users u ON u.id = uc.user_id
                               WHERE uc.community_id = c.id AND u.role = 'agente' AND u.active = 1)`, p.id),
        paroco: clergy.find(c => c.role === 'paroco')?.name || '',
        clergy: { vigario: clergy.filter(c => c.role === 'vigario').length, diacono: clergy.filter(c => c.role === 'diacono').length, seminarista: clergy.filter(c => c.role === 'seminarista').length },
        gestaoAccounts: gestao?.n || 0, gestaoLastLogin: gestao?.last || null,
        sacraments: sacramentsOf(p.id)
      };
    });
  }

  /* ================= CARGA INICIAL ================= */
  api.get('/bootstrap', auth, (req, res) => {
    // conta da plataforma: nada de dados de diocese
    if (req.user.role === 'operador') return res.json({ user: publicUser(req.user), users: [publicUser(req.user)], communities: [], assistidos: [], alerts: [], agents: [],
      ministries: [], basemaps: [], structure: null, clergy: [], config: { demo, platform: true, today: D.todayISO(), tz: D.TZ, conditions: D.CONDITIONS, privacy: null } });
    // Senha provisória ou duas etapas pendentes: só o necessário para a tela de troca/ativação (nenhum dado pessoal)
    if (req.user.mustChangePassword || mfaSetupRequired(req.user)) return res.json({ user: publicUser(req.user), users: [publicUser(req.user)],
      communities: [], assistidos: [], alerts: [], agents: [], ministries: [], basemaps: [], cityMaps: [], structure: structure(req.user), clergy: [],
      config: { demo, locked: true, today: D.todayISO(), tz: D.TZ, conditions: D.CONDITIONS, privacy: null } });
    const comms = scope(req.user);
    // Bispo e administrador da diocese: números da diocese inteira, sem dados pessoais dos assistidos (nome, endereço, contato, saúde e anotações não saem do servidor)
    const anonimos = () => repo.assistidos(comms).map(a => ({ id: a.id, communityId: a.communityId, active: a.active, createdAt: a.createdAt, name: '', address: '', phone: '', notes: '',
        age: null, conditions: [], lat: null, lng: null, consent: { status: a.consent?.status },
        visits: (a.visits || []).map(v => ({ id: v.id, date: v.date, visitorType: v.visitorType, services: v.services, note: '', by: '' })) }));
    if (req.user.role === 'bispo') return res.json({ user: publicUser(req.user), users: [publicUser(req.user)],
      communities: repo.communities(req.user.dioceseId).filter(c => req.user.parishIds.includes(c.parishId)),
      assistidos: anonimos(),
      alerts: [], agents: [], ministries: [], basemaps: [], cityMaps: [], structure: structure(req.user), clergy: [], parishPanel: parishPanel(req.user.dioceseId),
      config: { demo, bispo: true, today: D.todayISO(), tz: D.TZ, conditions: D.CONDITIONS, privacy: null } });
    res.json({
      user: publicUser(req.user),
      users: demo ? repo.users({ dioceseId: req.user.dioceseId }).map(publicUser) : [publicUser(req.user)],  // em demo: para a troca rápida de perfil
      communities: repo.communities(req.user.dioceseId).filter(c => req.user.parishIds.includes(c.parishId)),
      assistidos: req.user.role === 'admin' ? anonimos() : repo.assistidos(comms),
      alerts: req.user.role === 'admin' ? [] : repo.alerts(comms),
      agents: req.user.role === 'admin' ? [] : repo.agentsFor(comms),
      ...(req.user.role === 'admin' ? { parishPanel: parishPanel(req.user.dioceseId), adminAnalytics: true } : {}),   // para o campo "Agente que visitou"
      ministries: ministriesList(req.user.parishIds).map(m => ({ id: m.id, parishId: m.parishId, name: m.name, kind: m.kind, hex: m.hex, active: m.active, coordinatorId: m.coordinatorId, memberIds: m.members.map(x => x.id) })),
      basemaps: req.user.parishIds.map(basemapMeta).filter(Boolean),   // mapas offline disponíveis (o app baixa os novos)
      cityMaps: db.prepare(`SELECT m.city_id, m.updated_at, c.name, c.uf FROM city_maps m JOIN cities c ON c.id = m.city_id
                            WHERE m.status = 'ok' AND m.diocese_id = ? AND (? = 'admin' OR c.id IN (SELECT city_id FROM parishes WHERE id IN (${req.user.parishIds.map(() => '?').join(',') || "''"})))`)
        .all(req.user.dioceseId, req.user.role, ...req.user.parishIds).map(r => ({ cityId: r.city_id, updatedAt: r.updated_at, city: r.name, uf: r.uf })),
      structure: structure(req.user),   // diocese → cidades → paróquias (o menu, os mapas e as buscas usam a paróquia em foco)
      chapels: chapelsOf(req.user.parishIds, { includeInactive: false }),   // capelas: aparecem no mapa como igrejas
      clergy: req.user.parishIds.flatMap(pid => clergyList(pid, { includeInactive: false })).map(c => ({ id: c.id, parishId: c.parishId, role: c.role, roleLabel: c.roleLabel, name: c.name })),
      config: { demo, today: D.todayISO(), tz: D.TZ, conditions: D.CONDITIONS, privacy: { retentionYears: getPrivacy(req.user.dioceseId).retentionYears, requireMfa: getPrivacy(req.user.dioceseId).requireMfa } }
    });
  });

  /* ================= COMUNIDADES (cadastro e território) ================= */
  // Lista com números de uso: assistidos ativos, arquivados e agentes vinculados
  api.get('/communities', auth, (req, res) => {
    const dio = req.user.dioceseId;
    const count = db.prepare(`SELECT community_id AS id, SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS ativos, SUM(CASE WHEN active = 1 THEN 0 ELSE 1 END) AS arquivados
                              FROM assistidos WHERE diocese_id = ? GROUP BY community_id`).all(dio);
    const agents = db.prepare(`SELECT uc.community_id AS id, COUNT(*) AS n FROM user_communities uc JOIN users u ON u.id = uc.user_id
                               WHERE u.active = 1 AND u.role = 'agente' AND u.diocese_id = ? GROUP BY uc.community_id`).all(dio);
    const by = (rows, id, k) => Number(rows.find(r => r.id === id)?.[k] || 0);
    const coords = db.prepare('SELECT * FROM community_coordinators WHERE diocese_id = ? AND end_date IS NULL ORDER BY start_date, name').all(dio);
    const coordTotals = db.prepare('SELECT community_id AS id, COUNT(*) AS n FROM community_coordinators WHERE diocese_id = ? GROUP BY community_id').all(dio);
    res.json(repo.communities(dio).filter(c => req.user.parishIds.includes(c.parishId)).map(c => ({
      ...c,
      coordinators: coords.filter(r => r.community_id === c.id).map(coordRow),
      coordinator: (r => r ? coordRow(r) : null)(coords.find(r => r.community_id === c.id)),   // o mais antigo (compatibilidade)
      coordinatorsTotal: coordTotals.find(r => r.id === c.id)?.n || 0,
      areaKm2: Math.round(D.polygonAreaKm2(c.path) * 100) / 100,
      assistidos: by(count, c.id, 'ativos'), arquivados: by(count, c.id, 'arquivados'), agentes: by(agents, c.id, 'n')
    })));
  });

  const nameTaken = (name, parishId, exceptId) =>
    !!db.prepare('SELECT 1 FROM communities WHERE lower(name) = lower(?) AND parish_id = ? AND id <> ?').get(name, parishId, exceptId || '');
  // Comunidade que o usuário pode administrar (Pároco: só da sua paróquia)
  function managedCommunity(req, id) {
    const c = repo.community(id);
    if (!c || !req.user.parishIds.includes(c.parishId)) throw fail(404, 'Comunidade não encontrada.');
    if (!canManageParish(req.user, c.parishId)) throw fail(403, 'Esta comunidade é de outra paróquia.');
    return c;
  }

  api.post('/communities', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const pid = targetParish(req.user, req.body?.parishId);
    const c = D.validateCommunity(req.body || {}, { area: workAreaFor(pid, req.user.dioceseId), city: parish(pid, req.user.dioceseId).city });
    if (nameTaken(c.name, pid)) throw fail(409, 'Já existe uma comunidade com esse nome nesta paróquia.', 'name');
    const id = uid('c');
    const sort = db.prepare('SELECT COALESCE(MAX(sort), -1) + 1 AS s FROM communities').get().s;
    db.prepare(`INSERT INTO communities (id, name, short, hex, rural, path, sort, parish_id, diocese_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT diocese_id FROM parishes WHERE id = ?))`)
      .run(id, c.name, c.short, c.hex, c.rural ? 1 : 0, JSON.stringify(c.path), sort, pid, pid);
    db.prepare('UPDATE communities SET patron = ?, patron_feast = ? WHERE id = ?').run(c.patron || '', c.patronFeast || '', id);
    const first = req.body?.coordinator;
    if (first && String(first.name || '').trim()) {
      try { addCoordinator(req, repo.community(id), first); }
      catch (e) { db.prepare('DELETE FROM communities WHERE id = ?').run(id); throw e; }   // dado inválido: não deixa a comunidade pela metade
    }
    ensureCityMapCovers(pid);
    res.status(201).json(repo.community(id));
  }));

  api.patch('/communities/:id', auth, Auth.requireGestor, wrap((req, res) => {
    if (req.user.role === 'admin' && Object.keys(req.body || {}).some(k => k !== 'parishId'))
      throw fail(403, PAROQUIA_SO + ' Ele pode apenas transferir a comunidade para outra paróquia.');
    const cur = managedCommunity(req, req.params.id);
    // só o administrador transfere uma comunidade para outra paróquia
    let pid = cur.parishId;
    if (req.body?.parishId && req.body.parishId !== cur.parishId) {
      if (req.user.role !== 'admin') throw fail(403, 'Só o administrador transfere uma comunidade para outra paróquia.');
      if (!parish(req.body.parishId, req.user.dioceseId)) throw fail(400, 'Paróquia não encontrada.', 'parishId');
      pid = req.body.parishId;
    }
    const c = D.validateCommunity(req.body || {}, { partial: true, area: workAreaFor(pid, req.user.dioceseId), city: parish(pid, req.user.dioceseId).city });
    if (c.name && nameTaken(c.name, pid, cur.id)) throw fail(409, 'Já existe uma comunidade com esse nome nesta paróquia.', 'name');
    if (pid !== cur.parishId) c.parishId = pid;
    const cols = { name: 'name', short: 'short', hex: 'hex', rural: 'rural', path: 'path', parishId: 'parish_id', patron: 'patron', patronFeast: 'patron_feast' };
    db.tx(() => {
      for (const [k, col] of Object.entries(cols)) {
        if (!(k in c)) continue;
        const v = k === 'path' ? JSON.stringify(c.path) : k === 'rural' ? (c.rural ? 1 : 0) : c[k];
        db.prepare(`UPDATE communities SET ${col} = ? WHERE id = ?`).run(v, cur.id);
      }
    });
    if ('path' in c || c.parishId) ensureCityMapCovers(pid);   // território novo ou outra paróquia: o mapa da cidade cobre?
    res.json(repo.community(cur.id));
  }));

  /* ================= COORDENADORES DA COMUNIDADE (vários, com histórico) ================= */
  // Uma comunidade pode ter vários coordenadores ao mesmo tempo. "Substituir" encerra o período de um deles no dia em que
  // o novo assume; quem saiu fica no histórico. A mesma pessoa não pode ter dois períodos que se cruzam.
  const coordRow = r => ({ id: r.id, communityId: r.community_id, name: r.name, phone: r.phone, userId: r.user_id || null,
    username: r.user_id ? (db.prepare('SELECT username FROM users WHERE id = ?').get(r.user_id)?.username || null) : null,
    startDate: r.start_date, endDate: r.end_date || null, notes: r.notes, current: !r.end_date, createdAt: r.created_at });
  const coordsOf = cid => db.prepare('SELECT * FROM community_coordinators WHERE community_id = ? ORDER BY (CASE WHEN end_date IS NULL THEN 0 ELSE 1 END), start_date DESC, created_at DESC')
    .all(cid).map(coordRow);
  const coordFmt = d => d ? d.split('-').reverse().join('/') : 'hoje';
  function coordLink(req, v) {   // pessoa que também tem conta: precisa ser da mesma diocese
    if (!v.userId) return null;
    const u = sameDioUser(req.user, v.userId);
    if (!u) throw fail(400, 'Usuário não encontrado.', 'userId');
    return u;
  }
  // Mesma pessoa (mesmo nome ou mesma conta) não pode ter períodos que se cruzam; pessoas diferentes podem coordenar juntas
  const samePerson = (a, b) => (a.userId && b.userId && a.userId === b.userId) || D.normName(a.name) === D.normName(b.name);
  function checkPeriods(cid, period, exceptId = '') {
    if (period.endDate && period.endDate < period.startDate) throw fail(400, 'O término não pode ser antes do início.', 'endDate');
    const clash = coordsOf(cid).filter(o => o.id !== exceptId && samePerson(o, period)).find(o => D.periodsOverlap(period, o));
    if (clash) throw fail(409, clash.current ? `${clash.name} já coordena esta comunidade desde ${coordFmt(clash.startDate)}.`
                                             : `${clash.name} já tem um período que coincide com este (${coordFmt(clash.startDate)} a ${coordFmt(clash.endDate)}).`, 'startDate');
  }
  function addCoordinator(req, c, body) {
    body = { ...(body || {}) };
    if (body.userId && !String(body.name || '').trim()) body.name = sameDioUser(req.user, String(body.userId))?.name || '';   // só a conta: usa o nome dela
    const v = D.validateCoordinator(body, {});
    const u = coordLink(req, v);
    const past = !!(body && body.endDate);                       // registro de um coordenador anterior (histórico)
    const period = { startDate: v.startDate, endDate: past ? D.validateCoordinator({ endDate: body.endDate }, { partial: true }).endDate : null,
                     name: v.name || u?.name, userId: u?.id || null };
    // Substituir: o coordenador indicado sai no dia em que o novo assume (os demais continuam)
    let cur = null;
    if (body.replaceId) {
      cur = coordsOf(c.id).find(o => o.id === String(body.replaceId));
      if (!cur || !cur.current) throw fail(404, 'O coordenador a substituir não está mais na coordenação.', 'replaceId');
      if (past) throw fail(400, 'Para substituir, informe só a data em que o novo coordenador assume.', 'endDate');
    }
    db.tx(() => {
      if (cur) {
        if (v.startDate < cur.startDate) throw fail(409, `${cur.name} assumiu em ${coordFmt(cur.startDate)}: quem substitui precisa começar depois.`, 'startDate');
        db.prepare('UPDATE community_coordinators SET end_date = ? WHERE id = ?').run(v.startDate, cur.id);
      }
      checkPeriods(c.id, period);
      const id = uid('cc');
      db.prepare(`INSERT INTO community_coordinators (id, diocese_id, community_id, name, phone, user_id, start_date, end_date, notes, created_by)
                  VALUES (?, (SELECT diocese_id FROM communities WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, c.id, c.id, v.name || u?.name, v.phone, u?.id || null, period.startDate, period.endDate, v.notes, req.user.id);
      audit(ctxOf(req), 'coordinator', 'community', c.id, { label: c.name, parishId: c.parishId,
        detail: past ? `Registrou coordenador anterior: ${v.name} (${coordFmt(period.startDate)} a ${coordFmt(period.endDate)})`
                     : cur ? `Substituiu ${cur.name} por ${v.name}, desde ${coordFmt(v.startDate)}` : `Adicionou ${v.name} à coordenação, desde ${coordFmt(v.startDate)}` });
    });
  }
  api.get('/communities/:id/coordinators', auth, Auth.requireGestor, wrap((req, res) => res.json(coordsOf(managedCommunity(req, req.params.id).id))));
  api.post('/communities/:id/coordinators', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const c = managedCommunity(req, req.params.id);
    addCoordinator(req, c, req.body);
    res.status(201).json(coordsOf(c.id));
  }));
  // Corrigir dados de um período, ou encerrar o atual (endDate) sem indicar substituto
  api.patch('/communities/:id/coordinators/:cid', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const c = managedCommunity(req, req.params.id);
    const cur = coordsOf(c.id).find(o => o.id === req.params.cid);
    if (!cur) throw fail(404, 'Registro não encontrado.');
    const v = D.validateCoordinator(req.body || {}, { partial: true });
    const u = 'userId' in v ? coordLink(req, v) : undefined;
    const period = { startDate: v.startDate || cur.startDate, endDate: 'endDate' in v ? v.endDate : cur.endDate,
                     name: v.name ?? cur.name, userId: u === undefined ? cur.userId : (u?.id || null) };
    checkPeriods(c.id, period, cur.id);
    db.tx(() => {
      db.prepare(`UPDATE community_coordinators SET name = ?, phone = ?, user_id = ?, start_date = ?, end_date = ?, notes = ? WHERE id = ?`)
        .run(v.name ?? cur.name, v.phone ?? cur.phone, u === undefined ? cur.userId : (u?.id || null), period.startDate, period.endDate, v.notes ?? cur.notes, cur.id);
      audit(ctxOf(req), 'coordinator', 'community', c.id, { label: c.name, parishId: c.parishId,
        detail: cur.current && period.endDate ? `Encerrou a coordenação de ${cur.name} em ${coordFmt(period.endDate)}` : `Corrigiu o registro de ${v.name ?? cur.name}` });
    });
    res.json(coordsOf(c.id));
  }));
  // Apagar um registro feito por engano (o histórico verdadeiro não deve ser apagado)
  api.delete('/communities/:id/coordinators/:cid', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const c = managedCommunity(req, req.params.id);
    const cur = coordsOf(c.id).find(o => o.id === req.params.cid);
    if (!cur) throw fail(404, 'Registro não encontrado.');
    db.tx(() => {
      db.prepare('DELETE FROM community_coordinators WHERE id = ?').run(cur.id);
      audit(ctxOf(req), 'coordinator', 'community', c.id, { label: c.name, parishId: c.parishId, detail: `Apagou o registro de ${cur.name} (${coordFmt(cur.startDate)} a ${coordFmt(cur.endDate)})` });
    });
    res.json(coordsOf(c.id));
  }));

  /* ================= PASTORAIS E SERVIÇOS ================= */
  api.get('/ministries', auth, (req, res) => res.json(ministriesList(req.user.parishIds)));
  function managedMinistry(req, id) {
    const m = ministry(id, req.user.parishIds);
    if (!m || !req.user.parishIds.includes(m.parishId)) throw fail(404, 'Pastoral ou serviço não encontrado.');
    if (!canManageParish(req.user, m.parishId)) throw fail(403, 'Esta pastoral é de outra paróquia.');
    return m;
  }

  function checkCoordinator(viewer, id) {
    if (!id) return null;
    const u = sameDioUser(viewer, id);
    if (!u || !u.active) throw fail(400, 'Coordenador(a) não encontrado(a) ou com a conta desativada.', 'coordinatorId');
    return u;
  }
  const ministryNameTaken = (name, parishId, exceptId) => !!db.prepare('SELECT 1 FROM ministries WHERE lower(name) = lower(?) AND parish_id = ? AND id <> ?').get(name, parishId, exceptId || '');
  // quem coordena também é membro
  const ensureMember = (mid, uid) => db.prepare('INSERT OR IGNORE INTO ministry_members (ministry_id, user_id) VALUES (?, ?)').run(mid, uid);
  // Quem participa do serviço dos Ministros da Sagrada Comunhão registra as visitas como "Ministro da Eucaristia";
  // padres e diáconos têm o tipo fixo pela função. Recalculado sempre que a participação nas pastorais muda.
  function refreshVisitor(userIds) {
    const eucIds = new Set(db.prepare('SELECT id, name FROM ministries WHERE active = 1').all().filter(m => D.isEucharistMinistry(m.name)).map(m => m.id));
    for (const id of new Set([].concat(userIds).filter(Boolean))) {
      const r = db.prepare('SELECT id, funcao, visitor_type FROM users WHERE id = ?').get(id);
      if (!r) continue;
      const ministro = db.prepare('SELECT ministry_id FROM ministry_members WHERE user_id = ?').all(id).some(x => eucIds.has(x.ministry_id));
      const vt = D.visitorTypeFor(r.funcao || 'agente', ministro);
      if (vt !== r.visitor_type) db.prepare('UPDATE users SET visitor_type = ?, title = ? WHERE id = ?').run(vt, D.funcaoTitle(r.funcao || 'agente', vt), id);
    }
  }
  const membersOf = mid => db.prepare('SELECT user_id FROM ministry_members WHERE ministry_id = ?').all(mid).map(x => x.user_id);

  api.post('/ministries', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const pid = targetParish(req.user, req.body?.parishId);
    const m = D.validateMinistry(req.body || {});
    if (ministryNameTaken(m.name, pid)) throw fail(409, 'Já existe uma pastoral ou serviço com esse nome nesta paróquia.', 'name');
    checkCoordinator(req.user, m.coordinatorId);
    const id = uid('m');
    db.tx(() => {
      db.prepare(`INSERT INTO ministries (id, name, kind, audience, description, hex, coordinator_id, parish_id, diocese_id)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT diocese_id FROM parishes WHERE id = ?))`)
        .run(id, m.name, m.kind, m.audience, m.description, m.hex, m.coordinatorId, pid, pid);
      if (m.coordinatorId) ensureMember(id, m.coordinatorId);
      refreshVisitor(m.coordinatorId);
    });
    res.status(201).json(ministry(id, req.user.parishIds));
  }));

  api.patch('/ministries/:id', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const cur = managedMinistry(req, req.params.id);
    const m = D.validateMinistry(req.body || {}, { partial: true });
    if (m.name && ministryNameTaken(m.name, cur.parishId, cur.id)) throw fail(409, 'Já existe uma pastoral ou serviço com esse nome nesta paróquia.', 'name');
    if ('coordinatorId' in m) checkCoordinator(req.user, m.coordinatorId);
    const cols = { name: 'name', kind: 'kind', audience: 'audience', description: 'description', hex: 'hex', coordinatorId: 'coordinator_id', active: 'active' };
    db.tx(() => {
      for (const [k, col] of Object.entries(cols)) if (k in m) db.prepare(`UPDATE ministries SET ${col} = ? WHERE id = ?`).run(k === 'active' ? (m[k] ? 1 : 0) : m[k], cur.id);
      if (m.coordinatorId) ensureMember(cur.id, m.coordinatorId);
      refreshVisitor(membersOf(cur.id));   // nome ou situação mudou: quem participa pode virar (ou deixar de ser) ministro
    });
    res.json(ministry(cur.id, req.user.parishIds));
  }));

  api.delete('/ministries/:id', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const cur = managedMinistry(req, req.params.id);
    const mem = membersOf(cur.id);
    db.prepare('DELETE FROM ministries WHERE id = ?').run(cur.id);
    refreshVisitor(mem);
    res.status(204).end();
  }));

  api.post('/ministries/:id/members', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const cur = managedMinistry(req, req.params.id);
    const u = sameDioUser(req.user, String(req.body?.userId || ''));
    if (!u) throw fail(404, 'Usuário não encontrado.');
    if (!u.active) throw fail(400, `A conta de ${u.name} está desativada. Reative em Usuários antes de incluir.`);
    if (cur.members.some(x => x.id === u.id)) throw fail(409, `${u.name} já participa de ${cur.name}.`);
    db.prepare('INSERT INTO ministry_members (ministry_id, user_id) VALUES (?, ?)').run(cur.id, u.id);
    refreshVisitor(u.id);
    res.status(201).json(ministry(cur.id, req.user.parishIds));
  }));

  api.delete('/ministries/:id/members/:userId', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const cur = managedMinistry(req, req.params.id);
    if (cur.coordinatorId === req.params.userId) throw fail(409, 'Esta pessoa coordena a pastoral. Troque a coordenação antes de removê-la dos membros.');
    if (!db.prepare('DELETE FROM ministry_members WHERE ministry_id = ? AND user_id = ?').run(cur.id, req.params.userId).changes) throw fail(404, 'Esta pessoa não participa desta pastoral.');
    refreshVisitor(req.params.userId);
    res.json(ministry(cur.id, req.user.parishIds));
  }));

  /* ================= MUNICÍPIOS (IBGE) ================= */
  // nomes oficiais de uma UF, para o campo de cidade sugerir enquanto digita
  api.get('/geo/municipios', auth, (req, res) => res.set('Cache-Control', 'max-age=86400').json(Municipios.namesOf(req.query.uf)));

  /* ================= ESTRUTURA: DIOCESE, CIDADES E PARÓQUIAS ================= */
  api.get('/structure', auth, (req, res) => res.json(structure(req.user)));

  api.put('/diocese', auth, Auth.requireAdmin, wrap((req, res) => {
    const d = D.validateDiocese(req.body || {}, getDiocese(req.user.dioceseId));
    const bishops = D.validateBishops(req.body || {});
    let addr; try { addr = dioceseAddress(req.body); } catch (e) { throw fail(400, e.message, e.field); }
    let bishopAccounts = [];
    db.tx(() => {
      db.prepare('UPDATE dioceses SET name = ?, address = ?, phone = ?, email = ? WHERE id = ?')
        .run(d.name, d.address || '', d.phone || '', d.email || '', req.user.dioceseId);
      saveDioceseAddress(req.user.dioceseId, addr);
      if ('whatsapp' in d) db.prepare('UPDATE dioceses SET whatsapp = ? WHERE id = ?').run(d.whatsapp, req.user.dioceseId);
      if (bishops) bishopAccounts = setBishops(req.user.dioceseId, bishops);
    });
    for (const c of bishopAccounts) audit(req, 'create', 'user', c.username, { label: c.name, detail: `Acesso de bispo @${c.username} criado no cadastro de bispos` });
    res.json({ ...structure(req.user), bishopAccounts: bishopAccounts.map(({ name, username }) => ({ name, username })) });
  }));

  // cidade única dentro da diocese (a mesma cidade pode existir em outra diocese)
  const cityTaken = (dio, c, exceptId) => !!db.prepare('SELECT 1 FROM cities WHERE diocese_id = ? AND lower(name) = lower(?) AND uf = ? AND id <> ?').get(dio, c.name, c.uf, exceptId || '');
  const cityOf = (dio, id) => db.prepare('SELECT * FROM cities WHERE id = ? AND diocese_id = ?').get(id || '', dio || '');
  api.post('/cities', auth, Auth.requireAdmin, wrap((req, res) => {
    const c = D.validateCity(req.body || {});
    if (cityTaken(req.user.dioceseId, c)) throw fail(409, `${c.name} (${c.uf}) já está cadastrada.`, 'name');
    const cid = uid('cid');
    db.prepare('INSERT INTO cities (id, diocese_id, name, uf, lat, lng) VALUES (?, ?, ?, ?, ?, ?)').run(cid, req.user.dioceseId, c.name, c.uf, c.lat, c.lng);
    if (cityMaps) queueCityMap(cid);   // o mapa da cidade é baixado em segundo plano
    res.status(201).json(structure(req.user));
  }));
  api.patch('/cities/:id', auth, Auth.requireAdmin, wrap((req, res) => {
    const cur = cityOf(req.user.dioceseId, req.params.id);
    if (!cur) throw fail(404, 'Cidade não encontrada.');
    const c = { name: cur.name, uf: cur.uf, lat: cur.lat, lng: cur.lng, ...D.validateCity(req.body || {}, { partial: true, current: cur }) };
    if (cityTaken(req.user.dioceseId, c, cur.id)) throw fail(409, `${c.name} (${c.uf}) já está cadastrada.`, 'name');
    db.prepare('UPDATE cities SET name = ?, uf = ?, lat = ?, lng = ? WHERE id = ?').run(c.name, c.uf, c.lat, c.lng, cur.id);
    if (cityMaps && (c.lat !== cur.lat || c.lng !== cur.lng)) queueCityMap(cur.id);   // mudou de cidade: mapa novo
    res.json(structure(req.user));
  }));
  api.delete('/cities/:id', auth, Auth.requireAdmin, wrap((req, res) => {
    const cur = cityOf(req.user.dioceseId, req.params.id);
    if (!cur) throw fail(404, 'Cidade não encontrada.');
    const n = db.prepare('SELECT COUNT(*) AS n FROM parishes WHERE city_id = ?').get(cur.id).n;
    if (n) throw fail(409, `Esta cidade tem ${n} paróquia(s). Exclua ou transfira as paróquias antes.`);
    db.prepare('DELETE FROM cities WHERE id = ?').run(cur.id);
    res.json(structure(req.user));
  }));

  const cityExists = (dio, id) => !!cityOf(dio, id);
  // Mapa da cidade (para o celular guardar) e novo download a pedido do administrador
  api.get('/cities/:id/map', auth, wrap((req, res) => {
    if (!cityOf(req.user.dioceseId, req.params.id)) throw fail(404, 'Cidade não encontrada.');
    const r = db.prepare("SELECT data, updated_at FROM city_maps WHERE city_id = ? AND status = 'ok'").get(req.params.id);
    if (!r) throw fail(404, 'O mapa desta cidade ainda não foi baixado.');
    res.set('Cache-Control', 'no-cache').json({ cityId: req.params.id, updatedAt: r.updated_at, ...JSON.parse(r.data) });
  }));
  api.post('/cities/:id/map', auth, Auth.requireAdmin, wrap((req, res) => {
    if (!cityOf(req.user.dioceseId, req.params.id)) throw fail(404, 'Cidade não encontrada.');
    if (!cityMaps && !fetchImpl) throw fail(400, 'O download de mapas está desligado neste servidor (CITY_MAPS=0).');
    queueCityMap(req.params.id);
    res.status(202).json(cityMapMeta(req.params.id));
  }));
  api.get('/parishes/:id', auth, wrap((req, res) => {
    const p = parish(req.params.id, req.user.dioceseId);
    if (!p) throw fail(404, 'Paróquia não encontrada.');
    res.json({ ...p, canManage: canManageParish(req.user, p.id), clergy: clergyList(p.id, { includeInactive: false }), chapels: chapelsOf([p.id]), basemap: basemapMeta(p.id), basemapArea: basemapArea(p.id, req.user.dioceseId) });
  }));

  /* ---------- Mapa offline da paróquia ---------- */
  const basemapMeta = pid => { const r = db.prepare('SELECT parish_id, bbox, features, size, updated_at FROM basemaps WHERE parish_id = ?').get(pid);
    return r ? { parishId: r.parish_id, bbox: JSON.parse(r.bbox), features: r.features, size: r.size, updatedAt: r.updated_at } : null; };
  function basemapArea(pid, dio) {
    const p = parish(pid, dio);
    const pts = [[p.matriz.lat, p.matriz.lng]];
    for (const c of repo.communities(dio).filter(c => c.parishId === pid)) pts.push(...c.path);
    const bbox = Basemap.bboxFor(pts.length > 1 ? pts : [[p.matriz.lat - 0.02, p.matriz.lng - 0.025], [p.matriz.lat + 0.02, p.matriz.lng + 0.025]]);
    return { bbox, km2: Math.round(Basemap.bboxArea(bbox) * 111 * 111 * Math.cos(p.matriz.lat * Math.PI / 180)), tooBig: Basemap.bboxArea(bbox) > Basemap.MAX_AREA };
  }
  const OVERPASS = (process.env.OVERPASS_URL ? process.env.OVERPASS_URL.split(',')
    : ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']);
  /** Baixa os traços do OpenStreetMap de uma área (tenta os servidores Overpass em ordem). */
  async function fetchOverpass(bbox) {
    const doFetch = fetchImpl || fetch;
    const query = Basemap.overpassQuery(bbox);
    let lastErr = null;
    for (const url of (overpassUrls || OVERPASS)) {
      try {
        const r = await doFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'pastoral-saude/1.0 (mapa offline)' },
                                       body: 'data=' + encodeURIComponent(query), signal: AbortSignal.timeout ? AbortSignal.timeout(120000) : undefined });
        if (!r.ok) { lastErr = new Error(`HTTP ${r.status}`); continue; }
        return await r.json();
      } catch (e) { lastErr = e; }
    }
    throw fail(502, `Não foi possível baixar o mapa agora (servidor do OpenStreetMap ocupado ou sem acesso: ${lastErr?.message || 'erro'}). Tente de novo em alguns minutos.`);
  }

  /* ---------- Mapa de cada cidade: baixado sozinho ao cadastrar a cidade (um de cada vez) ---------- */
  // Área do mapa da cidade: ≈ 11 × 12 km em volta do centro (IBGE), ampliada para cobrir as matrizes e os territórios
  // das comunidades das paróquias da cidade (1 km de margem) — capelas rurais longe do centro também ficam no mapa offline.
  function cityMapBbox(c) {
    const b = { s: c.lat - 0.05, w: c.lng - 0.06, n: c.lat + 0.05, e: c.lng + 0.06 };
    const pts = [];
    for (const p of db.prepare('SELECT id, lat, lng FROM parishes WHERE city_id = ?').all(c.id)) {
      if (Number.isFinite(p.lat) && Number.isFinite(p.lng)) pts.push([p.lat, p.lng]);
      for (const r of db.prepare('SELECT path FROM communities WHERE parish_id = ?').all(p.id)) { try { pts.push(...JSON.parse(r.path || '[]')); } catch (e) { /* território inválido */ } }
    }
    const M = 0.01;   // ≈ 1 km
    const big = { ...b };
    for (const [lat, lng] of pts) { big.s = Math.min(big.s, lat - M); big.n = Math.max(big.n, lat + M); big.w = Math.min(big.w, lng - M); big.e = Math.max(big.e, lng + M); }
    const out = Basemap.bboxArea(big) <= Basemap.MAX_AREA ? big : b;   // área grande demais para os servidores públicos: fica no padrão
    return { s: +out.s.toFixed(4), w: +out.w.toFixed(4), n: +out.n.toFixed(4), e: +out.e.toFixed(4) };
  }
  // Depois de salvar uma comunidade ou mudar a matriz: se o território saiu da área já baixada, o mapa da cidade volta para a fila
  function ensureCityMapCovers(parishId) {
    if (!cityMaps) return;
    const c = db.prepare('SELECT c.* FROM parishes p JOIN cities c ON c.id = p.city_id WHERE p.id = ?').get(parishId || '');
    if (!c || c.lat == null) return;
    const m = db.prepare('SELECT status, bbox FROM city_maps WHERE city_id = ?').get(c.id);
    if (m && ['pendente', 'baixando'].includes(m.status)) return;   // já vai baixar (a área é calculada na hora do download)
    let have = null; try { have = m?.bbox ? JSON.parse(m.bbox) : null; } catch (e) {}
    const need = cityMapBbox(c);
    if (!have || need.s < have.s || need.w < have.w || need.n > have.n || need.e > have.e) queueCityMap(c.id);
  }
  let cityMapQueue = Promise.resolve();
  function queueCityMap(cityId) {
    const c = db.prepare('SELECT * FROM cities WHERE id = ?').get(cityId);
    if (!c || c.lat == null) return;
    db.prepare(`INSERT INTO city_maps (city_id, diocese_id, status, updated_at) VALUES (?, ?, 'pendente', ?)
                ON CONFLICT (city_id) DO UPDATE SET status = 'pendente', error = ''`).run(c.id, c.diocese_id, nowISO());
    cityMapQueue = cityMapQueue.then(async () => {
      if (!db.prepare('SELECT 1 FROM city_maps WHERE city_id = ?').get(c.id)) return;   // cidade excluída enquanto esperava
      db.prepare("UPDATE city_maps SET status = 'baixando' WHERE city_id = ?").run(c.id);
      try {
        const bbox = cityMapBbox(c);
        const data = Basemap.fromOverpass(await fetchOverpass(bbox), bbox);
        if (!data.f.length) throw new Error('O OpenStreetMap não devolveu ruas para esta cidade.');
        const txt = JSON.stringify({ ...data, city: c.name, uf: c.uf });
        db.prepare("UPDATE city_maps SET status = 'ok', bbox = ?, data = ?, features = ?, size = ?, error = '', updated_at = ? WHERE city_id = ?")
          .run(JSON.stringify(bbox), txt, data.f.length, new TextEncoder().encode(txt).length, nowISO(), c.id);
      } catch (e) {
        try { db.prepare("UPDATE city_maps SET status = 'erro', error = ?, updated_at = ? WHERE city_id = ?").run(String(e.message || e).slice(0, 300), nowISO(), c.id); } catch (e2) { /* banco fechado */ }
      }
    }).catch(() => {});
  }
  const cityMapMeta = cityId => {
    const r = db.prepare('SELECT status, features, size, error, updated_at FROM city_maps WHERE city_id = ?').get(cityId);
    return r ? { status: r.status, features: r.features, size: r.size, error: r.error || '', updatedAt: r.updated_at } : { status: 'nenhum' };
  };
  // Cidades já cadastradas sem mapa: entram na fila ao iniciar o servidor
  if (cityMaps) setTimeout(() => {
    for (const c of db.prepare("SELECT c.id FROM cities c LEFT JOIN city_maps m ON m.city_id = c.id WHERE c.lat IS NOT NULL AND (m.city_id IS NULL OR m.status IN ('pendente','baixando'))").all()) queueCityMap(c.id);
  }, 5000).unref?.();
  api.get('/parishes/:id/basemap', auth, wrap((req, res) => {
    if (!req.user.parishIds.includes(req.params.id)) throw fail(404, 'Paróquia não encontrada.');
    const r = db.prepare('SELECT data, updated_at FROM basemaps WHERE parish_id = ?').get(req.params.id);
    if (!r) throw fail(404, 'Esta paróquia ainda não tem mapa offline.');
    res.set('Cache-Control', 'no-cache').json({ parishId: req.params.id, updatedAt: r.updated_at, ...JSON.parse(r.data) });
  }));
  // Baixa (uma vez, e de novo só quando pedirem) os traços do OpenStreetMap da área da paróquia
  api.post('/parishes/:id/basemap', auth, Auth.requireGestor, wrap(async (req, res) => {
    const p = parish(req.params.id, req.user.dioceseId);
    if (!p || !canManageParish(req.user, p.id)) throw fail(404, 'Paróquia não encontrada.');
    const area = basemapArea(p.id, req.user.dioceseId);
    if (area.tooBig) throw fail(400, `A área das comunidades é grande demais para o mapa offline (${area.km2} km²). Confira os territórios desenhados.`);
    const data = Basemap.fromOverpass(await fetchOverpass(area.bbox), area.bbox);
    if (!data.f.length) throw fail(502, 'O OpenStreetMap não devolveu ruas para esta área.');
    const txt = JSON.stringify(data);
    db.prepare(`INSERT INTO basemaps (parish_id, bbox, data, features, size, updated_at, updated_by, diocese_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (parish_id) DO UPDATE SET bbox = excluded.bbox, data = excluded.data, features = excluded.features, size = excluded.size,
                updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(p.id, JSON.stringify(area.bbox), txt, data.f.length, new TextEncoder().encode(txt).length, nowISO(), req.user.id, req.user.dioceseId);
    res.json(basemapMeta(p.id));
  }));
  api.post('/parishes', auth, Auth.requireAdmin, wrap((req, res) => {
    const p = D.validateParishRow(req.body || {});
    if (!cityExists(req.user.dioceseId, p.cityId)) throw fail(400, 'Cidade não encontrada.', 'cityId');
    const addr = parishAddress(req.body, p.cityId, req.user.dioceseId);
    // Conta de administração da paróquia (opcional, criada junto): Pároco, Vigário ou Secretário(a), com senha provisória
    const ab = req.body?.admin, padm = ab && (String(ab.username || '').trim() || String(ab.name || '').trim()) ? (() => {
      const name = String(ab.name || '').trim().slice(0, 120);
      if (!name) throw fail(400, 'Informe o nome de quem vai administrar a paróquia.', 'admin.name');
      const funcao = ['paroco', 'vigario', 'secretario'].includes(ab.funcao) ? ab.funcao : 'paroco';
      const username = Auth.normalizeUsername(ab.username);
      if (!Auth.validUsername(username)) throw fail(400, 'Usuário (login): de 3 a 32 caracteres (letras minúsculas, números, ponto, hífen ou sublinhado).', 'admin.username');
      if (usernameTaken(username)) throw fail(409, 'Esse nome de usuário já está em uso.', 'admin.username');
      const perr = Auth.passwordError(ab.password, { username });
      if (perr) throw fail(400, perr, 'admin.password');
      return { name, funcao, username, password: String(ab.password) };
    })() : null;
    const id = uid('p');
    let adminId = null;
    db.tx(() => {
      db.prepare('INSERT INTO parishes (id, city_id, name, patron, address, phone, email, lat, lng, diocese_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, p.cityId, p.name, p.patron, p.address, p.phone, p.email, p.lat, p.lng, req.user.dioceseId);
      db.prepare('UPDATE parishes SET whatsapp = ?, patron_feast = ?, founded_at = ? WHERE id = ?').run(p.whatsapp || '', p.patronFeast || '', p.foundedAt || '', id);
      saveParishAddress(id, addr);
      if (padm) {
        adminId = uid('u');
        const vt = D.visitorTypeFor(padm.funcao, false);
        db.prepare(`INSERT INTO users (id, username, name, role, title, visitor_type, password_hash, must_change_password, parish_id, diocese_id)
                    VALUES (?, ?, ?, 'paroco', ?, ?, ?, 1, ?, ?)`).run(adminId, padm.username, padm.name, D.funcaoTitle(padm.funcao, vt), vt, Auth.hashPassword(padm.password), id, req.user.dioceseId);
        db.prepare('UPDATE users SET funcao = ? WHERE id = ?').run(padm.funcao, adminId);
        syncClergy(adminId);
      }
    });
    ensureCityMapCovers(id);   // matriz longe do centro: o mapa da cidade passa a cobri-la
    res.status(201).json({ ...parish(id, req.user.dioceseId), parishAdmin: padm ? { id: adminId, name: padm.name, username: padm.username, funcao: padm.funcao } : null });
  }));
  api.patch('/parishes/:id', auth, Auth.requireGestor, wrap((req, res) => {
    const cur = parish(req.params.id, req.user.dioceseId);
    if (!cur) throw fail(404, 'Paróquia não encontrada.');
    if (!canManageParish(req.user, cur.id)) throw fail(403, 'Você só pode alterar a sua paróquia.');
    const p = D.validateParishRow(req.body || {}, { partial: true });
    if (p.cityId && p.cityId !== cur.cityId) {
      if (req.user.role !== 'admin') throw fail(403, 'Só o administrador muda a cidade de uma paróquia.', 'cityId');
      if (!cityExists(req.user.dioceseId, p.cityId)) throw fail(400, 'Cidade não encontrada.', 'cityId');
    }
    const addr = parishAddress(req.body, p.cityId || cur.cityId, req.user.dioceseId);
    if (addr) delete p.address;   // o texto passa a ser montado dos campos separados
    const cols = { cityId: 'city_id', name: 'name', patron: 'patron', patronFeast: 'patron_feast', foundedAt: 'founded_at', address: 'address', phone: 'phone', whatsapp: 'whatsapp', email: 'email', lat: 'lat', lng: 'lng' };
    db.tx(() => {
      for (const [k, col] of Object.entries(cols)) if (k in p) db.prepare(`UPDATE parishes SET ${col} = ? WHERE id = ?`).run(p[k], cur.id);
      saveParishAddress(cur.id, addr);
    });
    if ('lat' in p) ensureCityMapCovers(cur.id);   // matriz movida: o mapa da cidade cobre?
    res.json(parish(cur.id, req.user.dioceseId));
  }));
  // Secretaria da paróquia: conta de quem administra o sistema pela paróquia (função Secretário(a), acesso de gestão).
  // Criada pelo administrador da diocese ou pelo Pároco da própria paróquia, com senha provisória.
  api.post('/parishes/:id/secretaria', auth, Auth.requireGestor, wrap((req, res) => {
    const cur = parish(req.params.id, req.user.dioceseId);
    if (!cur) throw fail(404, 'Paróquia não encontrada.');
    if (!canManageParish(req.user, cur.id) || !canManageGestao(req.user)) throw fail(403, GESTAO_ONLY);
    const b = req.body || {};
    const name = String(b.name || '').trim().slice(0, 120);
    if (!name) throw fail(400, 'Informe o nome.', 'name');
    const username = Auth.normalizeUsername(b.username);
    if (!Auth.validUsername(username)) throw fail(400, 'Usuário (login): de 3 a 32 caracteres (letras minúsculas, números, ponto, hífen ou sublinhado).', 'username');
    if (usernameTaken(username)) throw fail(409, 'Esse nome de usuário já está em uso.', 'username');
    const perr = Auth.passwordError(b.password, { username });
    if (perr) throw fail(400, perr, 'password');
    const phone = String(b.phone || '').trim().slice(0, 40), email = String(b.email || '').trim().toLowerCase().slice(0, 120);
    if (phone && phone.replace(/\D/g, '').length < 10) throw fail(400, 'Telefone incompleto: informe com DDD.', 'phone');
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, 'E-mail inválido.', 'email');
    const gender = ['M', 'F'].includes(String(b.gender || '').toUpperCase()) ? String(b.gender).toUpperCase() : '';
    const id = uid('u');
    db.tx(() => {
      db.prepare(`INSERT INTO users (id, username, name, role, title, visitor_type, password_hash, must_change_password, parish_id, diocese_id)
                  VALUES (?, ?, ?, 'paroco', ?, 'agente', ?, 1, ?, ?)`).run(id, username, name, D.funcaoTitle('secretario', 'agente'), Auth.hashPassword(String(b.password)), cur.id, req.user.dioceseId);
      db.prepare("UPDATE users SET funcao = 'secretario', phone = ?, email = ?, gender = ? WHERE id = ?").run(phone, email, gender, id);
    });
    audit(req, 'create', 'user', id, { label: name, detail: `Conta da secretaria @${username} (${cur.name})`, parishId: cur.id });
    res.status(201).json(repo.user(id));
  }));
  api.delete('/parishes/:id', auth, Auth.requireAdmin, wrap((req, res) => {
    const cur = parish(req.params.id, req.user.dioceseId);
    if (!cur) throw fail(404, 'Paróquia não encontrada.');
    const n = db.prepare('SELECT COUNT(*) AS n FROM communities WHERE parish_id = ?').get(cur.id).n;
    if (n) throw fail(409, `Esta paróquia tem ${n} comunidade(s). Transfira ou exclua as comunidades antes.`);
    if (db.prepare('SELECT COUNT(*) AS n FROM parishes WHERE diocese_id = ?').get(req.user.dioceseId).n <= 1) throw fail(400, 'A diocese precisa ter pelo menos uma paróquia.');
    db.tx(() => {
      db.prepare('DELETE FROM clergy WHERE parish_id = ?').run(cur.id);
      db.prepare('DELETE FROM ministries WHERE parish_id = ?').run(cur.id);
      db.prepare('UPDATE users SET parish_id = NULL WHERE parish_id = ?').run(cur.id);
      db.prepare('DELETE FROM parishes WHERE id = ?').run(cur.id);
    });
    res.json(structure(req.user));
  }));

  /* ================= CLERO (por paróquia) ================= */
  function managedParishId(req, pid) {
    const id = pid || req.user.parishId || req.user.parishIds[0];
    if (!parish(id, req.user.dioceseId)) throw fail(404, 'Paróquia não encontrada.');
    if (!canManageParish(req.user, id)) throw fail(403, 'Você só pode gerenciar o clero da sua paróquia.');
    return id;
  }
  api.get('/clergy', auth, Auth.requireGestor, wrap((req, res) => res.json(clergyList(managedParishId(req, req.query.parishId)))));

  function checkClergy(viewer, c, parishId, exceptId) {
    if (c.userId && !sameDioUser(viewer, c.userId)) throw fail(400, 'Conta de usuário não encontrada.', 'userId');
    if (c.role === 'paroco' && c.active !== false) {
      const other = db.prepare("SELECT name FROM clergy WHERE role = 'paroco' AND active = 1 AND parish_id = ? AND id <> ?").get(parishId, exceptId || '');
      if (other) throw fail(409, `${other.name} já é o pároco ativo desta paróquia. Encerre o período dele (desmarque "Em atividade") antes de cadastrar outro pároco.`, 'role');
    }
  }
  const managedClergy = (req, id) => {
    const row = db.prepare('SELECT * FROM clergy WHERE id = ?').get(id);
    if (!row) throw fail(404, 'Registro não encontrado.');
    managedParishId(req, row.parish_id);
    return row;
  };

  // Acesso ao sistema criado no próprio Clero (Pároco, Vigário, Diácono, Seminarista): usuário + senha provisória.
  // Pároco e Vigário administram a paróquia; Diácono e Seminarista atendem as comunidades da paróquia.
  function clergyAccountData(viewer, body, role) {
    const ab = body?.account;
    if (!ab || !(String(ab.username || '').trim() || String(ab.password || '').trim())) return null;
    const access = D.FUNCOES[role]?.access || 'agente';
    if (access === 'paroco' && !canManageGestao(viewer)) throw fail(403, GESTAO_ONLY, 'account.username');
    const username = Auth.normalizeUsername(ab.username);
    if (!Auth.validUsername(username)) throw fail(400, 'Usuário (login): de 3 a 32 caracteres (letras minúsculas, números, ponto, hífen ou sublinhado).', 'account.username');
    if (usernameTaken(username)) throw fail(409, 'Esse nome de usuário já está em uso.', 'account.username');
    const perr = Auth.passwordError(ab.password, { username });
    if (perr) throw fail(400, perr, 'account.password');
    return { username, password: String(ab.password), access };
  }
  function createClergyAccount(viewer, pid, c, acc) {
    const id = uid('u'), vt = D.visitorTypeFor(c.role, false);
    db.prepare(`INSERT INTO users (id, username, name, role, title, visitor_type, password_hash, must_change_password, parish_id, diocese_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
      .run(id, acc.username, c.name, acc.access, D.funcaoTitle(c.role, vt), vt, Auth.hashPassword(acc.password), acc.access === 'paroco' ? pid : null, viewer.dioceseId);
    db.prepare("UPDATE users SET funcao = ?, gender = 'M', phone = ?, email = ? WHERE id = ?").run(c.role, c.phone || '', (c.email || '').toLowerCase(), id);
    if (acc.access === 'agente')   // atende todas as comunidades da paróquia (ajustável depois em Usuários)
      repo.setUserCommunities(id, db.prepare('SELECT id FROM communities WHERE parish_id = ?').all(pid).map(r => r.id));
    return id;
  }

  api.post('/clergy', auth, Auth.requireGestor, wrap((req, res) => {
    const pid = managedParishId(req, req.body?.parishId);
    const c = D.validateClergy(req.body || {});
    checkClergy(req.user, c, pid);
    const acc = clergyAccountData(req.user, req.body, c.role);
    if (acc && c.userId) throw fail(400, 'Escolha uma conta existente ou crie um acesso novo, não os dois.', 'userId');
    let account = null;
    db.tx(() => {
      const userId = acc ? createClergyAccount(req.user, pid, c, acc) : c.userId;
      db.prepare('INSERT INTO clergy (id, parish_id, role, name, phone, email, since, notes, user_id, active, diocese_id, ordained_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(uid('cl'), pid, c.role, c.name, c.phone, c.email, c.since, c.notes, userId, c.active === false ? 0 : 1, req.user.dioceseId, c.role === 'seminarista' ? null : c.ordainedAt);
      if (acc) account = { id: userId, username: acc.username };
    });
    res.status(201).json(account ? { clergy: clergyList(pid), account } : clergyList(pid));   // com acesso novo: lista + login criado
  }));

  api.patch('/clergy/:id', auth, Auth.requireGestor, wrap((req, res) => {
    const row = managedClergy(req, req.params.id);
    const c = D.validateClergy(req.body || {}, { partial: true });
    const merged = { ...clergyFromRow(row), ...c };
    checkClergy(req.user, merged, row.parish_id, row.id);
    const acc = clergyAccountData(req.user, req.body, merged.role);
    if (acc && merged.userId) throw fail(400, 'Esta pessoa já tem conta no sistema.', 'userId');
    let account = null;
    db.tx(() => {
      if (acc) { merged.userId = createClergyAccount(req.user, row.parish_id, merged, acc); account = { id: merged.userId, username: acc.username }; }
      db.prepare('UPDATE clergy SET role = ?, name = ?, phone = ?, email = ?, since = ?, notes = ?, user_id = ?, active = ?, ordained_at = ? WHERE id = ?')
        .run(merged.role, merged.name, merged.phone, merged.email, merged.since, merged.notes, merged.userId, merged.active ? 1 : 0, merged.role === 'seminarista' ? null : (merged.ordainedAt || null), row.id);
    });
    const list = clergyList(row.parish_id);
    res.json(account ? { clergy: list, account } : list);
  }));

  api.delete('/clergy/:id', auth, Auth.requireGestor, wrap((req, res) => {
    const row = managedClergy(req, req.params.id);
    db.prepare('DELETE FROM clergy WHERE id = ?').run(row.id);
    res.json(clergyList(row.parish_id));
  }));

  /* ================= CAPELAS (por paróquia) ================= */
  const chapelFromRow = r => ({ id: r.id, parishId: r.parish_id, name: r.name, patron: r.patron, patronFeast: r.patron_feast || '', communityId: r.community_id || null,
    address: r.address, lat: r.lat, lng: r.lng, notes: r.notes, active: !!r.active });
  const chapelsOf = (pids, { includeInactive = true } = {}) => pids.length ? db.prepare(`SELECT * FROM chapels WHERE parish_id IN (${pids.map(() => '?').join(',')})
      ${includeInactive ? '' : 'AND active = 1'} ORDER BY active DESC, name`).all(...pids).map(chapelFromRow) : [];
  function checkChapelCommunity(c, pid) {
    if (c.communityId && !db.prepare('SELECT 1 FROM communities WHERE id = ? AND parish_id = ?').get(c.communityId, pid))
      throw fail(400, 'Escolha uma comunidade desta paróquia.', 'communityId');
  }
  const managedChapel = (req, id) => {
    const row = db.prepare('SELECT * FROM chapels WHERE id = ?').get(id);
    if (!row || !parish(row.parish_id, req.user.dioceseId)) throw fail(404, 'Capela não encontrada.');
    if (!canManageParish(req.user, row.parish_id)) throw fail(403, 'Você só pode cadastrar as capelas da sua paróquia.');
    return row;
  };
  const chapelParish = (req, pid) => {
    if (!parish(pid, req.user.dioceseId)) throw fail(404, 'Paróquia não encontrada.');
    if (!canManageParish(req.user, pid)) throw fail(403, 'Você só pode cadastrar as capelas da sua paróquia.');
    return pid;
  };
  api.get('/parishes/:id/chapels', auth, wrap((req, res) => {
    if (!parish(req.params.id, req.user.dioceseId) || !req.user.parishIds.includes(req.params.id)) throw fail(404, 'Paróquia não encontrada.');
    res.json(chapelsOf([req.params.id]));
  }));
  api.post('/parishes/:id/chapels', auth, Auth.requireGestor, wrap((req, res) => {
    const pid = chapelParish(req, req.params.id);
    const c = D.validateChapel(req.body || {});
    checkChapelCommunity(c, pid);
    const id = uid('ch');
    db.prepare(`INSERT INTO chapels (id, parish_id, diocese_id, name, patron, patron_feast, community_id, address, lat, lng, notes, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, pid, req.user.dioceseId, c.name, c.patron, c.patronFeast || null, c.communityId, c.address, c.lat, c.lng, c.notes, c.active === false ? 0 : 1);
    audit(req, 'create', 'chapel', id, { label: c.name, detail: 'Capela cadastrada', parishId: pid });
    res.status(201).json(chapelsOf([pid]));
  }));
  api.patch('/chapels/:id', auth, Auth.requireGestor, wrap((req, res) => {
    const row = managedChapel(req, req.params.id);
    const c = { ...chapelFromRow(row), ...D.validateChapel(req.body || {}, { partial: true }) };
    checkChapelCommunity(c, row.parish_id);
    db.prepare('UPDATE chapels SET name = ?, patron = ?, patron_feast = ?, community_id = ?, address = ?, lat = ?, lng = ?, notes = ?, active = ? WHERE id = ?')
      .run(c.name, c.patron, c.patronFeast || null, c.communityId, c.address, c.lat, c.lng, c.notes, c.active ? 1 : 0, row.id);
    audit(req, 'update', 'chapel', row.id, { label: c.name, detail: 'Capela alterada', parishId: row.parish_id });
    res.json(chapelsOf([row.parish_id]));
  }));
  api.delete('/chapels/:id', auth, Auth.requireGestor, wrap((req, res) => {
    const row = managedChapel(req, req.params.id);
    db.prepare('DELETE FROM chapels WHERE id = ?').run(row.id);
    audit(req, 'delete', 'chapel', row.id, { label: row.name, detail: 'Capela removida', parishId: row.parish_id });
    res.json(chapelsOf([row.parish_id]));
  }));

  /* ---------- Agentes de uma comunidade ---------- */
  const agentsOf = cid => db.prepare(`SELECT u.id FROM users u JOIN user_communities uc ON uc.user_id = u.id
                                      WHERE uc.community_id = ? AND u.role = 'agente' ORDER BY u.active DESC, u.name`).all(cid).map(r => repo.user(r.id));

  api.get('/communities/:id/agents', auth, Auth.requireGestor, wrap((req, res) => {
    managedCommunity(req, req.params.id);
    res.json(agentsOf(req.params.id));
  }));

  // Vincular um agente existente à comunidade
  api.post('/communities/:id/agents', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const c = managedCommunity(req, req.params.id);
    const u = sameDioUser(req.user, String(req.body?.userId || ''));
    if (!u) throw fail(404, 'Usuário não encontrado.');
    if (u.role !== 'agente') throw fail(400, `${u.name} é ${u.role === 'paroco' ? 'Pároco' : 'administrador'} e já atende todas as comunidades.`);
    if (!u.active) throw fail(400, `A conta de ${u.name} está desativada. Reative em Usuários antes de vincular.`);
    if (u.communities.includes(c.id)) throw fail(409, `${u.name} já atende esta comunidade.`);
    db.prepare('INSERT INTO user_communities (user_id, community_id) VALUES (?, ?)').run(u.id, c.id);
    res.status(201).json(agentsOf(c.id));
  }));

  // Desvincular (a conta continua existindo). Não deixa um agente ativo sem nenhuma comunidade.
  api.delete('/communities/:id/agents/:userId', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const c = managedCommunity(req, req.params.id);
    const u = sameDioUser(req.user, req.params.userId);
    if (!u || u.role !== 'agente' || !u.communities.includes(c.id)) throw fail(404, 'Este agente não está vinculado a esta comunidade.');
    if (u.active && u.communities.length === 1)
      throw fail(409, `${c.name} é a única comunidade de ${u.name}. Vincule a pessoa a outra comunidade antes, ou desative a conta em Usuários.`);
    db.prepare('DELETE FROM user_communities WHERE user_id = ? AND community_id = ?').run(u.id, c.id);
    res.json(agentsOf(c.id));
  }));

  // Excluir só comunidade sem assistidos (inclusive arquivados): o histórico de visitas fica ligado a ela
  api.delete('/communities/:id', auth, Auth.requireGestor, wrap((req, res) => {
    assertParishLevel(req.user);
    const cur = managedCommunity(req, req.params.id);
    const n = db.prepare('SELECT COUNT(*) AS n FROM assistidos WHERE community_id = ?').get(cur.id).n;
    if (n) throw fail(409, `Esta comunidade tem ${n} assistido(s) cadastrado(s). Transfira-os para outra comunidade antes de excluir.`);
    const orphans = db.prepare(`SELECT u.name FROM users u JOIN user_communities uc ON uc.user_id = u.id
                                WHERE uc.community_id = ? AND u.role = 'agente' AND u.active = 1
                                AND (SELECT COUNT(*) FROM user_communities x WHERE x.user_id = u.id) = 1`).all(cur.id).map(r => r.name);
    db.prepare('DELETE FROM communities WHERE id = ?').run(cur.id);   // vínculos de agentes saem em cascata
    res.json({ deleted: cur.id, agentesSemComunidade: orphans });
  }));

  /* ================= ASSISTIDOS ================= */
  api.get('/assistidos', auth, wrap((req, res) => {
    const { community, status, q } = req.query;
    let list = repo.assistidos(scope(req.user), { includeInactive: req.query.inactive === '1' && isGestor(req.user) });
    if (community && community !== 'all') list = list.filter(a => a.communityId === community);
    if (status && status !== 'all') list = list.filter(a => D.statusOf(a.visits[0] ? D.daysBetween(a.visits[0].date) : null) === status);
    if (q) {
      const n = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      const t = n(q);
      list = list.filter(a => n(a.name).includes(t) || n(a.address).includes(t) || a.conditions.some(c => n(c).includes(t)));
    }
    res.json(list);
  }));

  // Abrir a ficha (?view=1) fica registrado na auditoria
  api.get('/assistidos/:id', auth, wrap((req, res) => {
    const a = getScopedAssistido(req, req.params.id);
    if (req.query.view === '1') auditA(ctxOf(req), 'view', a);
    res.json(a);
  }));

  /** Cadastro de assistido (pela tela ou enviado pelo aparelho depois de um período sem internet). */
  // id gerado no aparelho: reenviar o mesmo cadastro devolve o que já foi gravado
  function reuseId(id, prefix, table) {
    if (!id) return null;
    if (!D.validClientId(id, prefix)) throw fail(400, 'Identificador inválido.');
    const sql = { assistidos: 'SELECT created_by, id AS aid FROM assistidos WHERE id = ?',
                  visits: 'SELECT created_by, assistido_id AS aid FROM visits WHERE id = ?',
                  consents: 'SELECT recorded_by AS created_by, assistido_id AS aid FROM consents WHERE id = ?' }[table];
    return db.prepare(sql).get(id) || null;
  }
  function createAssistido(ctx, body, { id = null } = {}) {
    assertAssistidosEdit(ctx.user);
    const u = ctx.user;
    const ex = reuseId(id, 'a', 'assistidos');
    if (ex) { if (ex.created_by === u.id) return repo.assistido(id); throw fail(409, 'Identificador já usado.'); }
    const data = D.validateAssistido(body || {});
    const consent = D.validateConsent(body?.consent);
    const comms = scope(u);
    const communityId = data.communityId || comms[0];
    if (!comms.includes(communityId)) throw fail(403, 'Você não atende essa comunidade.');
    const c = repo.community(communityId);
    const geo = (data.lat != null && data.lng != null) ? { lat: data.lat, lng: data.lng } : D.centroid(c.path);
    const a = { id: id || uid('a'), ...data, communityId, lat: geo.lat, lng: geo.lng, createdAt: D.todayISO(), createdBy: u.id };
    db.tx(() => {
      repo.insertAssistido(a);
      repo.insertConsent(uid('cs'), a.id, consent, u.id);
      auditA(ctx, 'create', a, `Consentimento: ${D.CONSENT_GRANTORS[consent.grantedBy].toLowerCase()} — ${D.CONSENT_METHODS[consent.method].toLowerCase()}`);
    });
    return repo.assistido(a.id);
  }
  api.post('/assistidos', auth, wrap((req, res) => res.status(201).json(createAssistido(ctxOf(req), req.body, { id: req.body?.id || null }))));

  const FIELD_LABELS = { name: 'nome', age: 'idade', phone: 'telefone', address: 'endereço', communityId: 'comunidade', conditions: 'condições',
                         notes: 'observações', lat: 'localização', lng: 'localização' };
  // Edição da ficha (dados, comunidade e localização no mapa). Também usada pela fila do modo offline.
  function updateAssistido(ctx, id, body = {}) {
    assertAssistidosEdit(ctx.user);
    const a = scopedAssistido(ctx.user, id);
    if (a.anonymized) throw fail(409, 'Ficha anonimizada: não pode mais ser alterada.');
    const patch = D.validateAssistido(body, { partial: true });
    if (patch.communityId && !scope(ctx.user).includes(patch.communityId)) throw fail(403, 'Você não atende essa comunidade.');
    if (('lat' in patch) !== ('lng' in patch)) throw fail(400, 'Envie latitude e longitude juntas.');
    if ('active' in body) {
      if (!isGestor(ctx.user)) throw fail(403, 'Apenas o Pároco ou um administrador pode arquivar ou reativar cadastros.');
      patch.active = !!body.active;
      if (patch.active && a.consent.status !== 'ok') throw fail(409, 'Registre um novo consentimento antes de reativar este cadastro.');
    } else if (!a.active && Object.keys(patch).length) throw fail(409, 'Cadastro arquivado: reative antes de editar.');
    const same = (k, v) => (k === 'lat' || k === 'lng') ? a[k] != null && Math.abs(Number(a[k]) - v) < 1e-7 : JSON.stringify(v) === JSON.stringify(a[k] === '—' ? null : a[k]);
    const changedKeys = Object.keys(patch).filter(k => k !== 'active' && !same(k, patch[k]));
    const changed = [...new Set(changedKeys.map(k => FIELD_LABELS[k] || k))];
    db.tx(() => {
      repo.updateAssistido(a.id, patch);
      if (changed.length) auditA(ctx, 'update', a, `Alterou: ${changed.join(', ')}`, ctx.at ? { at: ctx.at } : {});
      if ('active' in patch && patch.active !== a.active) auditA(ctx, patch.active ? 'reactivate' : 'archive', a);
    });
    return repo.assistido(a.id);
  }
  api.patch('/assistidos/:id', auth, wrap((req, res) => res.json(updateAssistido(ctxOf(req), req.params.id, req.body || {}))));

  // Arquivar (exclusão lógica — o histórico é preservado)
  api.delete('/assistidos/:id', auth, Auth.requireGestor, wrap((req, res) => {
    assertAssistidosEdit(req.user);
    const a = getScopedAssistido(req, req.params.id);
    db.tx(() => { repo.updateAssistido(a.id, { active: false }); if (a.active) auditA(ctxOf(req), 'archive', a); });
    res.status(204).end();
  }));

  /* ================= LGPD: consentimento, exportação e anonimização ================= */
  api.get('/assistidos/:id/consents', auth, wrap((req, res) => res.json(repo.consents(getScopedAssistido(req, req.params.id).id))));

  function addConsent(ctx, assistidoId, body, { id = null } = {}) {
    assertAssistidosEdit(ctx.user);
    const a = scopedAssistido(ctx.user, assistidoId);
    if (reuseId(id, 'cs', 'consents')) return repo.assistido(a.id);
    if (a.anonymized) throw fail(409, 'Ficha anonimizada.');
    const c = D.validateConsent(body);
    db.tx(() => {
      repo.insertConsent(id || uid('cs'), a.id, c, ctx.user.id);
      auditA(ctx, 'consent', a, `${D.CONSENT_GRANTORS[c.grantedBy]}${c.responsibleName ? ` (${c.responsibleName}${c.relationship ? `, ${c.relationship}` : ''})` : ''} — ${D.CONSENT_METHODS[c.method].toLowerCase()}`);
    });
    return repo.assistido(a.id);
  }
  api.post('/assistidos/:id/consent', auth, wrap((req, res) => res.status(201).json(addConsent(ctxOf(req), req.params.id, req.body, { id: req.body?.id || null }))));

  // Revogação a pedido do titular: o cadastro é arquivado e deixa de receber visitas
  api.post('/assistidos/:id/consent/revoke', auth, wrap((req, res) => {
    assertAssistidosEdit(req.user);
    const a = getScopedAssistido(req, req.params.id);
    if (a.consent.status !== 'ok') throw fail(409, 'Não há consentimento ativo para revogar.');
    const reason = String(req.body?.reason ?? '').trim().slice(0, 500);
    db.tx(() => {
      repo.revokeConsent(a.id, req.user.id, reason);
      repo.updateAssistido(a.id, { active: false });
      auditA(ctxOf(req), 'consent_revoke', a, reason ? `Motivo: ${reason}` : '');
    });
    res.json(repo.assistido(a.id));
  }));

  // Exportação da ficha completa (direito de acesso do titular)
  api.get('/assistidos/:id/export', auth, Auth.requireGestor, wrap((req, res) => {
    const a = getScopedAssistido(req, req.params.id);
    const c = repo.community(a.communityId);
    const p = parish(c?.parishId, req.user.dioceseId);
    const { visits, consent, ...dados } = a;
    const data = {
      documento: 'Ficha do assistido — Pastoral da Saúde',
      geradoEm: nowISO(), geradoPor: req.user.name,
      controlador: { diocese: getDiocese(req.user.dioceseId).name, paroquia: p?.name || '', cidade: p ? `${p.city}/${p.uf}` : '', contato: [p?.phone, p?.email].filter(Boolean).join(' · ') },
      finalidade: D.CONSENT_PURPOSE,
      assistido: { ...dados, comunidade: c?.name || '' },
      consentimentos: repo.consents(a.id).map(x => ({ ...x, quemAutorizou: D.CONSENT_GRANTORS[x.grantedBy], forma: D.CONSENT_METHODS[x.method] })),
      visitas: visits,
      pedidosAoParoco: repo.alerts([a.communityId], { resolvedLimit: 1000 }).filter(x => x.assistidoId === a.id),
      acessos: repo.audit({ dioceseId: req.user.dioceseId, entityId: a.id, limit: 1000 }).rows.map(r => ({ quando: r.at, quem: r.userName, acao: r.action, detalhe: r.detail }))
    };
    auditA(ctxOf(req), 'export', a);
    res.set('Content-Disposition', `attachment; filename="ficha-${a.id}.json"`).json(data);
  }));

  // Anonimização (direito de exclusão): apaga o que identifica a pessoa; datas e tipos de atendimento ficam para as estatísticas
  api.post('/assistidos/:id/anonymize', auth, Auth.requireGestor, wrap((req, res) => {
    assertAssistidosEdit(req.user);
    const a = getScopedAssistido(req, req.params.id);
    if (a.anonymized) throw fail(409, 'Esta ficha já foi anonimizada.');
    if (req.body?.confirm !== true) throw fail(400, 'Confirme a anonimização: ela não pode ser desfeita.');
    db.tx(() => anonymizeAssistido(ctxOf(req), a));
    res.json(repo.assistido(a.id));
  }));
  function anonymizeAssistido(ctx, a, detail = '') {
    const label = `Assistido anonimizado ${a.id.slice(-4).toUpperCase()}`;
    db.prepare(`UPDATE assistidos SET name = ?, age = NULL, phone = '', address = '', notes = '', lat = NULL, lng = NULL, active = 0,
                anonymized_at = ?, archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(label, nowISO(), a.id);
    db.prepare("UPDATE visits SET note = '' WHERE assistido_id = ?").run(a.id);
    db.prepare("UPDATE alerts SET note = '' WHERE assistido_id = ?").run(a.id);
    db.prepare("UPDATE consents SET responsible_name = '', relationship = '' WHERE assistido_id = ?").run(a.id);
    // a própria trilha deixa de guardar o nome da pessoa
    db.prepare("UPDATE audit_log SET label = ?, detail = CASE WHEN action IN ('consent', 'consent_revoke', 'update') THEN '' ELSE detail END WHERE entity = 'assistido' AND entity_id = ?").run(label, a.id);
    audit(ctx, 'anonymize', 'assistido', a.id, { label, detail, parishId: repo.community(a.communityId)?.parishId });
  }

  /* ================= LGPD: regras de privacidade e retenção automática ================= */
  // Data limite: arquivados antes dela são anonimizados (prazo em anos; 0 = desligado)
  const yearsAgo = (n, now = new Date()) => { const d = new Date(now); d.setUTCFullYear(d.getUTCFullYear() - n); return d.toISOString().slice(0, 19).replace('T', ' '); };
  const dueForRetention = (dio, p = getPrivacy(dio), now = new Date()) => !p.retentionYears ? [] :
    db.prepare(`SELECT id, community_id, archived_at FROM assistidos WHERE diocese_id = ? AND active = 0 AND anonymized_at IS NULL AND archived_at IS NOT NULL
                AND replace(archived_at, 'T', ' ') < ? ORDER BY archived_at`).all(dio, yearsAgo(p.retentionYears, now));
  /** Retenção de uma diocese, com as regras dela: anonimiza arquivados antigos e apaga auditoria vencida. */
  function runRetentionFor(dio, { now = new Date(), user = null, ip = '' } = {}) {
    const p = getPrivacy(dio);
    const sys = { user: user || { id: null, name: 'Sistema (retenção automática)' }, ip, dioceseId: dio };
    const out = { anonymized: 0, auditDeleted: 0, at: now.toISOString() };
    db.tx(() => {
      for (const r of dueForRetention(dio, p, now)) {
        anonymizeAssistido(sys, repo.assistido(r.id), `Retenção: arquivado em ${String(r.archived_at).slice(0, 10).split('-').reverse().join('/')}, prazo de ${p.retentionYears} ano(s)`);
        out.anonymized++;
      }
      out.auditDeleted = db.prepare("DELETE FROM audit_log WHERE diocese_id = ? AND at < ? AND action <> 'retention'").run(dio, yearsAgo(p.auditYears, now).replace(' ', 'T')).changes;
      if (out.anonymized || out.auditDeleted || user)
        audit(sys, 'retention', 'sistema', null, { label: 'Retenção de dados', detail: `${out.anonymized} ficha(s) anonimizada(s), ${out.auditDeleted} registro(s) antigos de auditoria apagados` });
      saveDioSettings(dio, { retentionLast: out });
    });
    return out;
  }
  /** Rotina diária: a retenção de cada diocese ativa + limpeza geral (sessões vencidas, operações offline antigas). */
  function runRetention({ now = new Date() } = {}) {
    const out = { anonymized: 0, auditDeleted: 0 };
    for (const { id } of db.prepare("SELECT id FROM dioceses WHERE status <> 'encerrada'").all()) {
      const r = runRetentionFor(id, { now });
      out.anonymized += r.anonymized; out.auditDeleted += r.auditDeleted;
    }
    out.sessionsDeleted = db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.getTime()).changes;
    out.syncOpsDeleted = db.prepare('DELETE FROM sync_ops WHERE created_at < ?').run(new Date(now.getTime() - 180 * 86400000).toISOString().slice(0, 19).replace('T', ' ')).changes;
    return out;
  }
  function privacyInfo(dio) {
    const p = getPrivacy(dio);
    const due = dueForRetention(dio, p);
    return { ...p, dueCount: due.length, nextDue: due[0]?.archived_at || null, lastRun: dioSettings(dio).retentionLast || null,
             archivedCount: db.prepare('SELECT COUNT(*) AS n FROM assistidos WHERE diocese_id = ? AND active = 0 AND anonymized_at IS NULL').get(dio).n,
             gestoresSemMfa: db.prepare("SELECT COUNT(*) AS n FROM users WHERE diocese_id = ? AND active = 1 AND role IN ('admin','paroco') AND totp_enabled = 0").get(dio).n };
  }
  api.get('/privacy', auth, Auth.requireGestor, (req, res) => res.json(privacyInfo(req.user.dioceseId)));
  api.put('/privacy', auth, Auth.requireAdmin, wrap((req, res) => {
    const before = getPrivacy(req.user.dioceseId);
    const p = D.validatePrivacy(req.body || {}, before);
    if (p.requireMfa && !req.user.mfaEnabled) throw fail(400, 'Ative primeiro a sua verificação em duas etapas (Minha conta), para não ficar sem acesso.', 'requireMfa');
    saveDioSettings(req.user.dioceseId, { privacy: p });
    const changes = [['retentionYears', 'retenção'], ['auditYears', 'auditoria'], ['requireMfa', 'duas etapas obrigatória']]
      .filter(([k]) => before[k] !== p[k]).map(([k, l]) => `${l}: ${before[k]} → ${p[k]}`);
    if (changes.length) audit(ctxOf(req), 'privacy', 'sistema', null, { label: 'Regras de privacidade', detail: changes.join('; ') });
    res.json(privacyInfo(req.user.dioceseId));
  }));
  api.post('/privacy/retention/run', auth, Auth.requireAdmin, wrap((req, res) =>
    res.json({ ...runRetentionFor(req.user.dioceseId, { user: req.user, ip: req.ip }), info: privacyInfo(req.user.dioceseId) })));

  // Hospedagem sem servidor contínuo (Vercel): a rotina diária é chamada pelo agendador da plataforma (vercel.json › crons),
  // que envia "Authorization: Bearer <CRON_SECRET>". Sem CRON_SECRET configurado, a rota não existe.
  api.get('/cron/retencao', (req, res) => {
    const secret = process.env.CRON_SECRET;
    const got = String(req.get('authorization') || '');
    const ok = secret && got.length === secret.length + 7 && require('node:crypto').timingSafeEqual(Buffer.from(got), Buffer.from(`Bearer ${secret}`));
    if (!ok) return res.status(404).json({ error: 'Não encontrado.' });
    try { res.json(runRetention()); } catch (e) { console.error('Retenção falhou:', e.message); res.status(500).json({ error: 'Retenção falhou.' }); }
  });

  // Rotina automática: um minuto depois de iniciar e depois a cada 24 h
  if (retentionJob) {
    const tick = () => { try { const r = runRetention(); if (r.anonymized) console.log(`Retenção: ${r.anonymized} ficha(s) anonimizada(s).`); } catch (e) { console.error('Retenção falhou:', e.message); } };
    setTimeout(tick, 60 * 1000).unref?.();
    setInterval(tick, 24 * 3600 * 1000).unref?.();
  }

  /* ================= VISITAS ================= */
  function createVisit(ctx, assistidoId, body, { id = null } = {}) {
    assertAssistidosEdit(ctx.user);
    const u = ctx.user;
    const ex = reuseId(id, 'v', 'visits');
    if (ex) {
      if (ex.created_by !== u.id) throw fail(409, 'Identificador já usado.');
      return { visitId: id, outcome: { alertCreated: null, alertsResolved: 0 }, assistido: scopedAssistido(u, ex.aid), duplicate: true };
    }
    const a = scopedAssistido(u, assistidoId);
    if (!a.active) throw fail(409, a.consent.status === 'revogado' ? 'O consentimento deste assistido foi revogado.' : 'Cadastro arquivado.');
    const v = D.validateVisit(body || {}, u);
    // Quem visitou: só o administrador escolhe livremente. Os demais registram automaticamente pela função:
    // padres (Pároco/Vigário) → Padre; diácono → Ministro; leigo ministro(a) → Ministro ou Agente; demais → Agente.
    // Indicar outro agente como autor da visita também é só do administrador.
    const isAdm = u.role === 'admin', fixed = D.FUNCOES[u.funcao]?.visit;
    const padre = fixed === 'paroco';
    const allowed = isAdm ? Object.keys(D.VISITOR_TYPES) : fixed ? [fixed] : u.visitorType === 'ministro' ? ['agente', 'ministro'] : ['agente'];
    if (!allowed.includes(v.visitorType)) throw fail(403, v.visitorType === 'paroco'
      ? 'Só o Pároco ou o Vigário registram visitas como Padre. Para pedir a visita dele, marque "Solicitar visita do Pároco".'
      : `Sua visita é registrada como ${allowed.map(k => D.VISITOR_TYPES[k].label).join(' ou ')}.`, 'visitorType');
    if (v.agentId && v.agentId !== u.id && !isAdm) throw fail(403, 'A visita fica em seu nome. Só o administrador indica outro agente.', 'agentId');
    // data: no máximo 1 ano antes do cadastro do assistido (evita datas erradas como 1901)
    const minDate = D.addDaysISO(String(a.createdAt || D.todayISO()).slice(0, 10), -365);
    if (v.date < minDate) throw fail(400, `Data muito antiga: a visita não pode ser antes de ${minDate.split('-').reverse().join('/')}.`, 'date');
    const outcome = { alertCreated: null, alertsResolved: 0 };
    const visitId = id || uid('v');
    // Agente que visitou: precisa atender a comunidade do assistido
    let agent = null;
    if (v.agentId) {
      agent = repo.user(v.agentId);
      if (!agent || agent.role !== 'agente' || !agent.active) throw fail(400, 'Agente não encontrado ou desativado.', 'agentId');
      if (!agent.communities.includes(a.communityId)) throw fail(400, `${agent.name} não atende a comunidade deste assistido.`, 'agentId');
    }

    // Sagrada Comunhão: só quem é ministro(a) ou do clero (padre, vigário, diácono, seminarista)
    const autor = agent || u;
    if (v.services.includes('comunhao') && !['ministro', 'diacono', 'paroco'].includes(v.visitorType) && D.FUNCOES[autor.funcao]?.group !== 'clero')
      throw fail(403, 'A Sagrada Comunhão só é levada por ministros da Eucaristia ou pelo clero (padre, vigário, diácono, seminarista).', 'services');
    // Confissão: sacramento atendido só pelo padre (pároco ou vigário). Quem não é padre faz o pedido ao Pároco.
    if (v.services.includes('confissao') && v.visitorType !== 'paroco')
      throw fail(403, 'A Confissão só é atendida pelo padre. Para pedir, marque "Pedido ao Pároco".', 'services');
    db.tx(() => {
      const pName = repo.parocoName(repo.community(a.communityId)?.parishId);
      const by = agent ? (agent.id === u.id ? u.name : `${agent.name} (reg. por ${D.firstName(u.name)})`)
        : v.visitorType === 'paroco' && !padre ? `${pName} (reg. por ${D.firstName(u.name)})`   // administrador registrando em nome do padre
        : D.visitAuthorLabel(u, v.visitorType, pName);
      repo.insertVisit({ id: visitId, assistidoId: a.id, ...v, by, createdBy: u.id });
      if (v.services.includes('uncao') || v.services.includes('confissao')) {
        if (v.visitorType === 'paroco') {
          // Padre atendeu (Unção dos Enfermos e/ou Confissão): encerra os pedidos sacramentais em aberto
          for (const al of repo.openAlertsFor(a.id)) outcome.alertsResolved += repo.resolveAlert(al.id, v.date, u.id).changes;
        } else {
          // Agente/ministro: gera alerta para o Pároco
          const al = { id: uid('al'), assistidoId: a.id, date: v.date, by: u.name, note: v.note || D.DEFAULT_UNCAO_NOTE, visitId, createdBy: u.id };
          repo.insertAlert(al);
          outcome.alertCreated = al.id;
        }
      }
      auditA(ctx, 'visit', a, `Visita de ${v.date.split('-').reverse().join('/')}: ${v.services.map(x => ({ escuta: 'Escuta', comunhao: 'Sagrada Comunhão', uncao: v.visitorType === 'paroco' ? 'Unção dos Enfermos' : 'Pedido ao Pároco', confissao: 'Confissão' })[x] || x).join(', ')}`);
    });
    return { visitId, outcome, assistido: repo.assistido(a.id) };
  }
  const visitResponse = (u, r) => {
    const last = r.assistido.visits[0];
    return { ...r, status: D.statusOf(last ? D.daysBetween(last.date) : null), alerts: repo.alerts(scope(u)) };
  };
  api.post('/assistidos/:id/visits', auth, wrap((req, res) =>
    res.status(201).json(visitResponse(req.user, createVisit(ctxOf(req), req.params.id, req.body, { id: req.body?.id || null })))));

  // Corrigir lançamento errado: autor da visita ou Pároco
  api.delete('/visits/:id', auth, wrap((req, res) => {
    assertAssistidosEdit(req.user);
    const v = repo.visit(req.params.id);
    if (!v) throw fail(404, 'Visita não encontrada.');
    const a = getScopedAssistido(req, v.assistido_id);
    if (!isGestor(req.user) && v.created_by !== req.user.id) throw fail(403, 'Só quem registrou a visita (ou o Pároco) pode removê-la.');
    db.tx(() => {
      db.prepare('DELETE FROM alerts WHERE visit_id = ? AND resolved = 0').run(v.id);
      repo.deleteVisit(v.id);
      auditA(ctxOf(req), 'visit_delete', a, `Visita de ${v.date.split('-').reverse().join('/')}`);
    });
    res.json({ assistido: repo.assistido(v.assistido_id), alerts: repo.alerts(scope(req.user)) });
  }));

  /* ================= MODO OFFLINE: envio do que foi feito sem internet ================= */
  // Cada operação vem com um id gerado no aparelho; reenviar a mesma operação não grava duas vezes.
  const SYNC_TYPES = {
    'assistido.create': (ctx, p) => ({ assistido: createAssistido(ctx, p, { id: p.id || 'x' }) }),
    'visit.create': (ctx, p) => createVisit(ctx, p.assistidoId, p, { id: p.id || 'x' }),
    'consent.create': (ctx, p) => ({ assistido: addConsent(ctx, p.assistidoId, p.consent, { id: p.id || 'x' }) }),
    'assistido.update': (ctx, p) => { const { active, ...changes } = p.changes || {}; return { assistido: updateAssistido(ctx, p.assistidoId, changes) }; },   // nunca arquiva/reativa pela fila
    'view': (ctx, p) => {   // ficha aberta sem internet: entra na auditoria com a hora em que foi vista
      const a = scopedAssistido(ctx.user, p.assistidoId);
      auditA(ctx, 'view', a, '', { at: ctx.at });
      return {};
    }
  };
  api.post('/sync', auth, wrap((req, res) => {
    const ops = req.body?.ops;
    if (!Array.isArray(ops) || ops.length > 200) throw fail(400, 'Envie de 1 a 200 operações.');
    const findOp = db.prepare('SELECT status, response FROM sync_ops WHERE op_id = ? AND user_id = ?');
    const saveOp = db.prepare('INSERT INTO sync_ops (op_id, user_id, type, status, response) VALUES (?, ?, ?, ?, ?) ON CONFLICT (op_id) DO NOTHING');
    const results = [];
    for (const op of ops) {
      const opId = String(op?.opId || '');
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(opId)) { results.push({ opId, ok: false, status: 400, error: 'Operação sem identificador.' }); continue; }
      const done = findOp.get(opId, req.user.id);
      if (done) { results.push({ opId, ok: done.status < 400, status: done.status, duplicate: true, ...JSON.parse(done.response) }); continue; }
      const run = SYNC_TYPES[op.type];
      // hora em que aconteceu no aparelho (nunca no futuro)
      // (nunca no futuro nem mais de 30 dias atrás: a auditoria não pode ser retrodatada)
      const atMs = typeof op.at === 'string' ? Date.parse(op.at) : NaN;
      const at = !Number.isNaN(atMs) && atMs < Date.now() && atMs > Date.now() - 30 * 86400000 ? new Date(atMs).toISOString() : nowISO();
      let status = 200, body;
      try {
        if (!run) throw fail(400, 'Tipo de operação desconhecido.');
        body = run({ user: req.user, ip: req.ip || '', offline: true, at }, op.payload || {});
      } catch (e) {
        if (!e.status || e.status >= 500) throw e;   // erro do servidor: o aparelho tenta de novo mais tarde
        status = e.status; body = { error: e.message, ...(e.field ? { field: e.field } : {}) };
      }
      saveOp.run(opId, req.user.id, String(op.type).slice(0, 40), status, JSON.stringify(status < 400 ? { assistidoId: body.assistido?.id || null } : body));
      results.push({ opId, ok: status < 400, status, ...body });
    }
    res.json({ results, alerts: repo.alerts(scope(req.user)) });
  }));

  /* ================= LGPD: consulta da auditoria ================= */
  const AUDIT_ACTIONS = { view: 'Abriu a ficha', create: 'Cadastrou', update: 'Alterou', archive: 'Arquivou', reactivate: 'Reativou',
    visit: 'Registrou visita', visit_delete: 'Removeu visita', consent: 'Registrou consentimento', consent_revoke: 'Revogou consentimento',
    export: 'Exportou a ficha', anonymize: 'Anonimizou', login: 'Entrou no sistema', retention: 'Retenção automática', privacy: 'Alterou regras de privacidade',
    mfa_on: 'Ativou duas etapas', mfa_off: 'Desativou duas etapas', mfa_reset: 'Redefiniu duas etapas de outra pessoa',
    platform_create: 'Plataforma: implantou a diocese', platform_update: 'Plataforma: alterou dados da diocese', platform_status: 'Plataforma: mudou a situação',
    platform_admin: 'Plataforma: administrador', platform_reset: 'Plataforma: redefiniu acesso', coordinator: 'Coordenador da comunidade' };
  api.get('/audit', auth, Auth.requireGestor, wrap((req, res) => {
    const q = req.query;
    const day = s => (D.isValidISODate(String(s || '')) ? String(s) : null);
    const next = s => D.addDaysISO(s, 1);
    const r = repo.audit({
      dioceseId: req.user.dioceseId, parishIds: req.user.role === 'admin' ? null : req.user.parishIds,
      action: AUDIT_ACTIONS[q.action] ? q.action : null, userId: q.userId || null, entityId: q.entityId || null,
      from: day(q.from), to: day(q.to) ? next(day(q.to)) : null, q: String(q.q || '').trim().slice(0, 80) || null,
      limit: Math.min(Math.max(parseInt(q.limit, 10) || 100, 1), 500), offset: Math.max(parseInt(q.offset, 10) || 0, 0)
    });
    res.json({ ...r, actions: AUDIT_ACTIONS });
  }));

  /* ================= ALERTAS (urgência sacramental) ================= */
  api.get('/alerts', auth, (req, res) => {
    const list = repo.alerts(scope(req.user));
    res.json(req.query.status === 'open' ? list.filter(a => !a.resolved) : list);
  });

  api.post('/alerts/:id/resolve', auth, Auth.requireGestor, wrap((req, res) => {
    const al = repo.alert(req.params.id);
    if (!al) throw fail(404, 'Alerta não encontrado.');
    getScopedAssistido(req, al.assistido_id);
    repo.resolveAlert(al.id, D.todayISO(), req.user.id);
    res.json(repo.alerts(scope(req.user)));
  }));

  /* ================= RELATÓRIOS ================= */
  api.get('/stats', auth, (req, res) => {
    const list = repo.assistidos(scope(req.user));
    const byStatus = { verde: 0, amarelo: 0, vermelho: 0 };
    const byCommunity = {};
    const months = [];
    const today = D.todayISO();
    for (let i = 5; i >= 0; i--) {
      const [y, m] = today.split('-').map(Number);
      const d = new Date(Date.UTC(y, m - 1 - i, 1));
      months.push({ month: d.toISOString().slice(0, 7), visits: 0, byType: { agente: 0, ministro: 0, diacono: 0, paroco: 0 } });
    }
    const services = { escuta: 0, comunhao: 0, uncao: 0, confissao: 0 };
    for (const a of list) {
      const st = D.statusOf(a.visits[0] ? D.daysBetween(a.visits[0].date) : null);
      byStatus[st]++;
      const bc = byCommunity[a.communityId] ||= { verde: 0, amarelo: 0, vermelho: 0, total: 0 };
      bc[st]++; bc.total++;
      for (const v of a.visits) {
        const mo = months.find(x => x.month === v.date.slice(0, 7));
        if (!mo) continue;
        mo.visits++; mo.byType[v.visitorType]++;
        v.services.forEach(s => { if (s in services) services[s]++; });
      }
    }
    res.json({
      total: list.length, byStatus, byCommunity, months, services,
      openAlerts: repo.alerts(scope(req.user)).filter(a => !a.resolved).length
    });
  });

  /* ================= USUÁRIOS (Pároco e administradores) ================= */
  const activeAdmins = dio => db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND diocese_id = ?").get(dio).n;

  function validateUser(body, { partial, dioceseId, currentUsername = '' }) {
    const out = {};
    const has = k => k in body;
    if (!partial || has('username')) {
      out.username = Auth.normalizeUsername(body.username);
      if (!Auth.validUsername(out.username)) throw fail(400, 'Usuário deve ter de 3 a 32 caracteres: letras minúsculas, números, ponto, hífen ou sublinhado.', 'username');
    }
    if (!partial || has('name')) { out.name = String(body.name || '').trim().slice(0, 120); if (!out.name) throw fail(400, 'Informe o nome.', 'name'); }
    // Função na paróquia: dela saem o acesso e o tipo de visita (que ainda podem ser informados à parte)
    if (!partial || has('funcao')) {
      out.funcao = body.funcao || (body.role === 'admin' ? 'admin' : body.role === 'paroco' ? 'paroco' : 'agente');
      if (!D.FUNCOES[out.funcao]) throw fail(400, 'Função inválida.', 'funcao');
    }
    if (!partial || has('role') || has('funcao')) {
      out.role = body.role || D.FUNCOES[out.funcao]?.access || 'agente';
      if (!D.ROLES.includes(out.role)) throw fail(400, 'Perfil de acesso inválido.', 'role');
    }
    if (!partial || has('visitorType') || has('funcao') || has('ministro')) {
      out.visitorType = (has('funcao') || has('ministro')) && out.funcao ? D.visitorTypeFor(out.funcao, body.ministro === true) : (body.visitorType || 'agente');
      if (!D.VISITOR_TYPES[out.visitorType]) throw fail(400, 'Tipo de visitante inválido.', 'visitorType');
    }
    if (!partial || has('title') || out.funcao) out.title = String(body.title || '').trim().slice(0, 80) || D.funcaoTitle(out.funcao || 'agente', out.visitorType);
    if (has('ministries')) out.ministries = [...new Set([].concat(body.ministries || []).map(String))];
    // Gênero e nascimento: obrigatórios ao criar; contas antigas podem ficar sem até alguém preencher
    if (!partial || has('gender') || has('birthDate')) {
      try { out.personal = D.validatePersonal(body, { required: !partial, funcao: body.funcao }); }
      catch (e) { throw fail(400, e.message, e.field); }
    }
    // Endereço: obrigatório ao criar; contas antigas sem endereço podem ser salvas sem ele (se começar a preencher, completa)
    if (!partial || Object.keys(D.USER_ADDRESS_FIELDS).some(has)) {
      try { out.address = D.validateUserAddress(body, { required: !partial && out.role !== 'bispo' }); }   // bispo: sem paróquia, endereço opcional
      catch (e) { throw fail(400, e.message, e.field); }
    }
    if (has('communities')) {
      const valid = new Set(repo.communities(dioceseId).map(c => c.id));   // só comunidades da diocese
      out.communities = [...new Set([].concat(body.communities || []))];
      if (out.communities.some(c => !valid.has(c))) throw fail(400, 'Comunidade inválida.', 'communities');
    }
    if (!partial || (has('password') && body.password !== '' && body.password != null)) {
      const err = Auth.passwordError(body.password, { username: body.username || currentUsername });
      if (err) throw fail(400, err, 'password');
      out.password = String(body.password);
    }
    if (has('active')) out.active = !!body.active;
    if (has('parishId')) out.parishId = body.parishId ? String(body.parishId) : null;
    return out;
  }
  // O Pároco vê e gerencia as contas da sua paróquia (agentes das comunidades dela e párocos dela)
  const visibleTo = (viewer, u) => u.dioceseId === viewer.dioceseId && (u.id === viewer.id || viewer.role === 'admin' ||
    (u.role !== 'admin' && u.role !== 'bispo' && (u.role === 'paroco' ? u.parishId === viewer.parishId : u.parishIds.includes(viewer.parishId))));
  function checkCommunitiesFor(viewer, communities) {
    if (viewer.role !== 'paroco' || !communities) return;
    const mine = new Set(viewer.communities);
    if (communities.some(c => !mine.has(c))) throw fail(403, 'Escolha só comunidades da sua paróquia.', 'communities');
  }
  // Paróquia gravada na conta: só para Pároco (o Pároco que cadastra passa a sua; o administrador escolhe)
  function parishForRole(viewer, role, bodyPid, current) {
    if (role !== 'paroco') return null;
    if (viewer.role === 'paroco') return viewer.parishId;
    const pid = bodyPid ?? current;
    if (!pid || !parish(pid, viewer.dioceseId)) throw fail(400, 'Escolha a paróquia do Pároco.', 'parishId');
    return pid;
  }
  const usernameTaken = (username, exceptId) => {
    const r = repo.userRowByUsername(username);
    return r && r.id !== exceptId;
  };

  // Pastorais e serviços da pessoa: só mexe nas pastorais que quem cadastra enxerga; quem coordena continua membro
  function setUserMinistries(viewer, userId, ids) {
    if (!ids) return;
    const visible = ministriesList(viewer.parishIds);
    const want = new Set(ids);
    if (ids.some(id => !visible.some(m => m.id === id))) throw fail(400, 'Pastoral ou serviço inválido.', 'ministries');
    for (const m of visible) {
      if (want.has(m.id) || m.coordinatorId === userId) ensureMember(m.id, userId);
      else db.prepare('DELETE FROM ministry_members WHERE ministry_id = ? AND user_id = ?').run(m.id, userId);
    }
  }
  // Pároco, Vigário e Diácono aparecem também no Clero da paróquia (Paróquia › Clero), ligados à conta
  function syncClergy(userId) {
    const u = repo.user(userId), role = D.FUNCOES[u?.funcao]?.clergy;
    if (!u || !role) return;
    const pid = u.parishId || u.parishIds[0];
    if (!pid) return;
    const linked = db.prepare('SELECT * FROM clergy WHERE user_id = ? AND parish_id = ?').get(userId, pid);
    if (linked) { if (linked.role !== role && !(role === 'paroco' && parocoTaken(pid, linked.id))) db.prepare('UPDATE clergy SET role = ? WHERE id = ?').run(role, linked.id); return; }
    const same = db.prepare('SELECT * FROM clergy WHERE parish_id = ? AND user_id IS NULL AND active = 1').all(pid).find(c => D.normName(c.name) === D.normName(u.name));
    if (same) { db.prepare('UPDATE clergy SET user_id = ? WHERE id = ?').run(userId, same.id); return; }
    if (role === 'paroco' && parocoTaken(pid)) return;   // a paróquia já tem outro Pároco no clero: não duplica
    db.prepare('INSERT INTO clergy (id, parish_id, role, name, since, user_id, active, diocese_id) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
      .run(uid('cl'), pid, role, u.name, D.todayISO(), userId, u.dioceseId);
  }
  const parocoTaken = (pid, exceptId) => !!db.prepare("SELECT 1 FROM clergy WHERE role = 'paroco' AND active = 1 AND parish_id = ? AND id <> ?").get(pid, exceptId || '');

  function savePersonal(userId, p) {
    if (p) db.prepare('UPDATE users SET gender = ?, birth_date = ? WHERE id = ?').run(p.gender, p.birthDate, userId);
  }
  function saveAddress(userId, a) {
    if (!a) return;
    for (const [k, col] of Object.entries(D.USER_ADDRESS_FIELDS)) db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(a[k], userId);
  }
  // Contas de gestão da paróquia (Pároco, Vigário, Secretária…): só o administrador ou o Pároco criam, alteram ou desativam.
  // Secretária e vigário gerenciam apenas agentes (evita uma conta de gestão tomar outra).
  const canManageGestao = v => v.role === 'admin' || (v.role === 'paroco' && v.funcao === 'paroco');
  const GESTAO_ONLY = 'Contas de gestão da paróquia são criadas e alteradas só pelo Pároco ou por um administrador.';
  const BISPO_IN_DIOCESE = 'O acesso do bispo é criado no cadastro de bispos (Paróquias › Diocese › Bispos), pelo administrador da diocese.';
  const ADMIN_ONLY_PLATFORM = 'Contas de administrador são criadas só pelo operador da plataforma, na gestão das dioceses.';
  api.get('/users', auth, Auth.requireGestor, (req, res) => res.json(repo.users({ includeInactive: true, dioceseId: req.user.dioceseId }).filter(u => visibleTo(req.user, u))));

  api.post('/users', auth, Auth.requireGestor, wrap((req, res) => {
    const u = validateUser(req.body || {}, { partial: false, dioceseId: req.user.dioceseId });
    // Contas de administrador da diocese são criadas só pelo operador da plataforma (implantação da diocese ou "Novo administrador")
    if (u.role === 'admin' || u.funcao === 'admin') throw fail(403, ADMIN_ONLY_PLATFORM, 'role');
    if (u.role === 'paroco' && !canManageGestao(req.user)) throw fail(403, GESTAO_ONLY, 'role');
    if (u.role === 'bispo' || u.funcao === 'bispo') throw fail(403, BISPO_IN_DIOCESE, 'funcao');
    if (usernameTaken(u.username)) throw fail(409, 'Esse nome de usuário já está em uso.', 'username');
    if (u.role === 'agente' && !(u.communities || []).length) throw fail(400, 'Escolha ao menos uma comunidade para o agente.', 'communities');
    checkCommunitiesFor(req.user, u.communities);
    const pid = parishForRole(req.user, u.role, u.parishId);
    const id = uid('u');
    db.tx(() => {
      // a conta nova é da mesma diocese de quem cadastra
      db.prepare(`INSERT INTO users (id, username, name, role, title, visitor_type, password_hash, must_change_password, parish_id, diocese_id)
                  VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
        .run(id, u.username, u.name, u.role, u.title, u.visitorType, Auth.hashPassword(u.password), pid, req.user.dioceseId);
      db.prepare('UPDATE users SET funcao = ? WHERE id = ?').run(u.funcao, id);
      saveAddress(id, u.address); savePersonal(id, u.personal);
      repo.setUserCommunities(id, u.role === 'agente' ? u.communities : []);
      setUserMinistries(req.user, id, u.ministries);
      if ('funcao' in (req.body || {}) || u.ministries) refreshVisitor(id);
      syncClergy(id);
    });
    res.status(201).json(repo.user(id));
  }));

  api.patch('/users/:id', auth, Auth.requireGestor, wrap((req, res) => {
    const row = repo.userRow(req.params.id);
    if (!row || !visibleTo(req.user, repo.user(row.id))) throw fail(404, 'Usuário não encontrado.');
    const u = validateUser(req.body || {}, { partial: true, dioceseId: req.user.dioceseId, currentUsername: row.username });
    const self = row.id === req.user.id;
    checkCommunitiesFor(req.user, u.communities);
    // O Pároco mexe só nos vínculos com a sua paróquia: os de outras paróquias continuam
    if (req.user.role === 'paroco' && u.communities) {
      const mine = new Set(req.user.communities);
      u.communities = [...new Set([...u.communities, ...repo.user(row.id).communities.filter(c => !mine.has(c))])];
    }
    if (!Auth.isAdmin(req.user) && (row.role === 'admin' || u.role === 'admin')) throw fail(403, 'Apenas administradores podem alterar contas de administrador.');
    // ninguém da diocese promove uma conta a administrador: isso é do operador da plataforma
    if (row.role !== 'admin' && (u.role === 'admin' || u.funcao === 'admin')) throw fail(403, ADMIN_ONLY_PLATFORM, 'role');
    if (!self && !canManageGestao(req.user) && (row.role === 'paroco' || u.role === 'paroco')) throw fail(403, GESTAO_ONLY, 'role');
    if (!self && req.user.role !== 'admin' && (row.role === 'bispo' || u.role === 'bispo' || u.funcao === 'bispo')) throw fail(403, BISPO_IN_DIOCESE, 'funcao');
    if (row.role !== 'bispo' && (u.role === 'bispo' || u.funcao === 'bispo')) throw fail(403, BISPO_IN_DIOCESE, 'funcao');
    if (self && (u.active === false || (u.role && u.role !== row.role))) throw fail(400, 'Você não pode desativar nem mudar o perfil da própria conta.');
    if (self && u.password) throw fail(400, 'Para trocar a sua senha, use "Trocar senha" no seu perfil.', 'password');
    // Celular perdido e sem códigos de recuperação: um gestor desliga a verificação em duas etapas da pessoa
    if (req.body?.resetMfa === true) {
      if (self) throw fail(400, 'Para desligar a sua, use "Minha conta".');
      db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_recovery = '[]', totp_last_step = 0 WHERE id = ?").run(row.id);
      Auth.destroyUserSessions(db, row.id);
      audit(ctxOf(req), 'mfa_reset', 'usuario', row.id, { label: row.name });
    }
    if (row.role === 'admin' && row.active && (u.active === false || (u.role && u.role !== 'admin')) && activeAdmins(req.user.dioceseId) <= 1)
      throw fail(400, 'A diocese precisa de pelo menos um administrador ativo.');
    if (u.username && usernameTaken(u.username, row.id)) throw fail(409, 'Esse nome de usuário já está em uso.', 'username');
    const finalRole = u.role || row.role;
    if (finalRole === 'agente' && u.communities && !u.communities.length) throw fail(400, 'Escolha ao menos uma comunidade para o agente.', 'communities');
    db.tx(() => {
      const map = { username: 'username', name: 'name', role: 'role', funcao: 'funcao', title: 'title', visitorType: 'visitor_type', active: 'active' };
      if ('role' in u || 'parishId' in u) db.prepare('UPDATE users SET parish_id = ? WHERE id = ?').run(parishForRole(req.user, finalRole, u.parishId, row.parish_id), row.id);
      for (const [k, col] of Object.entries(map)) if (k in u) db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(k === 'active' ? (u[k] ? 1 : 0) : u[k], row.id);
      // senha redefinida por um gestor é provisória: a pessoa troca no próximo acesso
      if (u.password) db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(Auth.hashPassword(u.password), row.id);
      if (u.communities) repo.setUserCommunities(row.id, finalRole === 'agente' ? u.communities : []);
      setUserMinistries(req.user, row.id, u.ministries);
      saveAddress(row.id, u.address); savePersonal(row.id, u.personal);
      if ('funcao' in (req.body || {}) || u.ministries) refreshVisitor(row.id);
      if (u.funcao || u.communities || 'parishId' in u || u.name) syncClergy(row.id);
      if (u.password || u.active === false) Auth.destroyUserSessions(db, row.id);
    });
    res.json(repo.user(row.id));
  }));

  /* ================= PLATAFORMA (operador): dioceses ================= */
  // O operador vê só números de uso e as contas de administrador das dioceses — nunca fichas de assistidos.
  const DIOCESE_STATUS = { ativa: 'Ativa', suspensa: 'Suspensa', encerrada: 'Encerrada' };
  function usageByDiocese() {
    const grouped = sql => Object.fromEntries(db.prepare(sql).all().map(r => [r.d, r]));
    const since30 = D.addDaysISO(D.todayISO(), -30);
    return {
      cities: grouped('SELECT diocese_id AS d, COUNT(*) AS n FROM cities GROUP BY diocese_id'),
      parishes: grouped('SELECT diocese_id AS d, COUNT(*) AS n FROM parishes GROUP BY diocese_id'),
      communities: grouped('SELECT diocese_id AS d, COUNT(*) AS n FROM communities GROUP BY diocese_id'),
      ministries: grouped('SELECT diocese_id AS d, COUNT(*) AS n FROM ministries GROUP BY diocese_id'),
      users: grouped(`SELECT diocese_id AS d, COUNT(*) AS n, SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admins,
                      SUM(CASE WHEN role = 'paroco' THEN 1 ELSE 0 END) AS parocos, SUM(CASE WHEN role = 'agente' THEN 1 ELSE 0 END) AS agentes
                      FROM users WHERE active = 1 AND role <> 'operador' GROUP BY diocese_id`),
      assistidos: grouped(`SELECT diocese_id AS d, SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS ativos, SUM(CASE WHEN active = 1 THEN 0 ELSE 1 END) AS arquivados
                           FROM assistidos GROUP BY diocese_id`),
      visits30: Object.fromEntries(db.prepare('SELECT diocese_id AS d, COUNT(*) AS n FROM visits WHERE date >= ? GROUP BY diocese_id').all(since30).map(r => [r.d, r])),
      lastActivity: grouped(`SELECT a.diocese_id AS d, MAX(a.at) AS at FROM audit_log a JOIN users u ON u.id = a.user_id
                             WHERE u.role <> 'operador' GROUP BY a.diocese_id`)
    };
  }
  function dioceseSummary(r, U = usageByDiocese()) {
    const n = (k, f = 'n') => Number(U[k][r.id]?.[f] || 0);
    return { id: r.id, name: r.name, bishop: r.bishop, bishops: bishopsOf(r.id), address: r.address, addressParts: addrParts(r), phone: r.phone, whatsapp: r.whatsapp || '', email: r.email, status: r.status, statusLabel: DIOCESE_STATUS[r.status],
             createdAt: r.created_at, isFirst: r.id === firstDioceseId(db),
             usage: { cities: n('cities'), parishes: n('parishes'), communities: n('communities'), ministries: n('ministries'),
                      users: n('users'), admins: n('users', 'admins'), parocos: n('users', 'parocos'), agentes: n('users', 'agentes'),
                      assistidos: n('assistidos', 'ativos'), arquivados: n('assistidos', 'arquivados'), visits30: n('visits30'),
                      lastActivity: U.lastActivity[r.id]?.at || null } };
  }
  const dioceseAdmins = dio => db.prepare("SELECT * FROM users WHERE diocese_id = ? AND role = 'admin' ORDER BY active DESC, name").all(dio)
    .map(u => ({ id: u.id, name: u.name, username: u.username, role: u.role, active: !!u.active, mfaEnabled: !!u.totp_enabled, mustChangePassword: !!u.must_change_password,
                 lastLoginAt: u.last_login_at || null, createdAt: u.created_at }));
  const requireOperator = (req, res, next) => (req.user.role === 'operador' ? next() : res.status(403).json({ error: 'Apenas o operador da plataforma pode fazer isso.' }));
  const platformDiocese = id => { const r = dioceseRow(id); if (!r) throw fail(404, 'Diocese não encontrada.'); return r; };
  // ação do operador: registrada na auditoria da própria diocese (o administrador diocesano vê o que a plataforma fez)
  const platformAudit = (req, dio, action, label, detail = '') => audit({ user: req.user, ip: req.ip, dioceseId: dio }, action, 'diocese', dio, { label, detail });
  function newAdminData(body) {
    const username = Auth.normalizeUsername(body?.username);
    if (!Auth.validUsername(username)) throw fail(400, 'Usuário do administrador: de 3 a 32 caracteres (letras minúsculas, números, ponto, hífen ou sublinhado).', 'admin.username');
    if (repo.userRowByUsername(username)) throw fail(409, 'Esse nome de usuário já está em uso.', 'admin.username');
    const name = String(body?.name || '').trim().slice(0, 120);
    if (!name) throw fail(400, 'Informe o nome.', 'admin.name');
    const perr = Auth.passwordError(body?.password, { username });
    if (perr) throw fail(400, perr, 'admin.password');
    return { username, name, password: String(body.password) };
  }

  api.get('/platform/dioceses', auth, requireOperator, (req, res) => {
    const U = usageByDiocese();
    res.json(db.prepare('SELECT * FROM dioceses ORDER BY name').all().map(r => ({ ...dioceseSummary(r, U), admins: dioceseAdmins(r.id).map(a => ({ name: a.name, username: a.username, active: a.active })) })));
  });
  api.get('/platform/dioceses/:id', auth, requireOperator, wrap((req, res) => {
    const r = platformDiocese(req.params.id);
    res.json({ ...dioceseSummary(r), admins: dioceseAdmins(r.id),
               cities: db.prepare('SELECT name, uf FROM cities WHERE diocese_id = ? ORDER BY name').all(r.id).map(c => ({ name: c.name, uf: c.uf })) });
  }));
  // Implantação de uma diocese: dados, primeiro administrador (senha provisória) e, se quiser, as primeiras cidades
  api.post('/platform/dioceses', auth, requireOperator, wrap((req, res) => {
    const b = req.body || {};
    const d = D.validateDiocese({ ...b, name: b.name ?? '' }, {});
    if (db.prepare('SELECT 1 FROM dioceses WHERE lower(name) = lower(?)').get(d.name)) throw fail(409, 'Já existe uma diocese com esse nome.', 'name');
    const admin = newAdminData(b.admin);
    const cities = [];
    for (const c of Array.isArray(b.cities) ? b.cities.slice(0, 50) : []) {
      if (!c || !String(c.name || '').trim()) continue;
      let v;
      try { v = D.validateCity(c); } catch (e) { e.field = 'cities'; throw e; }   // o erro aponta para a lista de cidades, não para o nome da diocese
      if (!cities.some(x => x.name.toLowerCase() === v.name.toLowerCase() && x.uf === v.uf)) cities.push(v);
    }
    let addr; try { addr = dioceseAddress(b); } catch (e) { throw fail(400, e.message, e.field); }
    const id = createDiocese(db, { name: d.name, bishop: '', address: d.address || '', phone: d.phone || '', email: d.email || '',
                                   adminUsername: admin.username, adminName: admin.name, adminPassword: admin.password, cities });
    saveDioceseAddress(id, addr);
    if (d.whatsapp) db.prepare('UPDATE dioceses SET whatsapp = ? WHERE id = ?').run(d.whatsapp, id);
    if (cityMaps) for (const { id: cid } of db.prepare('SELECT id FROM cities WHERE diocese_id = ?').all(id)) queueCityMap(cid);
    platformAudit(req, id, 'platform_create', d.name, `Diocese implantada; administrador @${admin.username}${cities.length ? `; cidades: ${cities.map(c => `${c.name}/${c.uf}`).join(', ')}` : ''}`);
    res.status(201).json({ ...dioceseSummary(dioceseRow(id)), admins: dioceseAdmins(id) });
  }));
  api.patch('/platform/dioceses/:id', auth, requireOperator, wrap((req, res) => {
    const cur = platformDiocese(req.params.id);
    const b = req.body || {};
    const d = D.validateDiocese(b, { name: cur.name, address: cur.address, phone: cur.phone, whatsapp: cur.whatsapp, email: cur.email });
    let addr; try { addr = dioceseAddress(b); } catch (e) { throw fail(400, e.message, e.field); }
    if (addr) d.address = addr.text;
    if (d.name !== cur.name && db.prepare('SELECT 1 FROM dioceses WHERE lower(name) = lower(?) AND id <> ?').get(d.name, cur.id)) throw fail(409, 'Já existe uma diocese com esse nome.', 'name');
    let status = cur.status;
    if ('status' in b) {
      if (!DIOCESE_STATUS[b.status]) throw fail(400, 'Situação inválida.', 'status');
      if (b.status !== 'ativa' && cur.id === firstDioceseId(db) && demo) throw fail(400, 'A diocese de exemplo não pode ser suspensa no modo demonstração.', 'status');
      status = b.status;
    }
    db.tx(() => {
      db.prepare('UPDATE dioceses SET name = ?, address = ?, phone = ?, email = ?, status = ? WHERE id = ?')
        .run(d.name, d.address || '', d.phone || '', d.email || '', status, cur.id);
      saveDioceseAddress(cur.id, addr);
      db.prepare('UPDATE dioceses SET whatsapp = ? WHERE id = ?').run(d.whatsapp || '', cur.id);
      const changed = ['name', 'address', 'phone', 'whatsapp', 'email'].filter(k => (d[k] || '') !== (cur[k] || ''));
      if (changed.length) platformAudit(req, cur.id, 'platform_update', d.name, `Alterou: ${changed.map(k => ({ name: 'nome', bishop: 'bispos', address: 'endereço', phone: 'telefone', whatsapp: 'WhatsApp', email: 'e-mail' })[k]).join(', ')}`);
      if (status !== cur.status) {
        platformAudit(req, cur.id, 'platform_status', d.name, `${DIOCESE_STATUS[cur.status]} → ${DIOCESE_STATUS[status]}${b.reason ? `. Motivo: ${String(b.reason).slice(0, 200)}` : ''}`);
        // as sessões continuam, mas toda requisição da diocese é recusada com o aviso de suspensão (e volta a funcionar se reativar)
      }
    });
    res.json({ ...dioceseSummary(dioceseRow(cur.id)), admins: dioceseAdmins(cur.id) });
  }));
  // Mais um administrador para a diocese (ex.: o anterior saiu e ninguém mais tem acesso)
  api.post('/platform/dioceses/:id/admins', auth, requireOperator, wrap((req, res) => {
    const cur = platformDiocese(req.params.id);
    const a = newAdminData(req.body);
    db.tx(() => {
      const nid = uid('u');
      db.prepare(`INSERT INTO users (id, username, name, role, title, visitor_type, password_hash, must_change_password, diocese_id)
                  VALUES (?, ?, ?, 'admin', 'Administrador diocesano', 'agente', ?, 1, ?)`).run(nid, a.username, a.name, Auth.hashPassword(a.password), cur.id);
      db.prepare("UPDATE users SET funcao = 'admin' WHERE id = ?").run(nid);
    });
    platformAudit(req, cur.id, 'platform_admin', a.name, `Criou o administrador @${a.username}`);
    res.status(201).json(dioceseAdmins(cur.id));
  }));
  // Redefinir a senha de um administrador (provisória) ou reativar a conta dele
  api.patch('/platform/dioceses/:id/admins/:userId', auth, requireOperator, wrap((req, res) => {
    const cur = platformDiocese(req.params.id);
    const row = db.prepare("SELECT * FROM users WHERE id = ? AND diocese_id = ? AND role = 'admin'").get(req.params.userId, cur.id);
    if (!row) throw fail(404, 'Administrador não encontrado nesta diocese.');
    const b = req.body || {};
    db.tx(() => {
      if (b.password != null) {
        const perr = Auth.passwordError(b.password, { username: row.username });
        if (perr) throw fail(400, perr, 'password');
        db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(Auth.hashPassword(b.password), row.id);
        Auth.destroyUserSessions(db, row.id);
        platformAudit(req, cur.id, 'platform_reset', row.name, `Senha provisória para @${row.username}`);
      }
      if ('active' in b && !!b.active !== !!row.active) {
        db.prepare('UPDATE users SET active = ? WHERE id = ?').run(b.active ? 1 : 0, row.id);
        if (!b.active) Auth.destroyUserSessions(db, row.id);
        platformAudit(req, cur.id, 'platform_admin', row.name, `${b.active ? 'Reativou' : 'Desativou'} o administrador @${row.username}`);
      }
      if (b.resetMfa === true && row.totp_enabled) {
        db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_recovery = '[]', totp_last_step = 0 WHERE id = ?").run(row.id);
        Auth.destroyUserSessions(db, row.id);
        platformAudit(req, cur.id, 'platform_reset', row.name, `Desligou a verificação em duas etapas de @${row.username}`);
      }
    });
    res.json(dioceseAdmins(cur.id));
  }));

  /* ================= DEMONSTRAÇÃO ================= */
  api.post('/admin/reset-demo', auth, Auth.requireAdmin, wrap((req, res) => {
    if (!demo) throw fail(404, 'Indisponível fora do modo demonstração.');
    if (req.user.dioceseId !== firstDioceseId(db)) throw fail(403, 'Os dados de demonstração pertencem só à diocese de exemplo.');
    db.tx(() => seedDemoData(db));
    res.status(204).end();
  }));

  /* ---------- erros ---------- */
  api.use((req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));
  // eslint-disable-next-line no-unused-vars
  api.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido.' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Erro interno.' : err.message, ...(err.field ? { field: err.field } : {}) });
  });

  app.use('/api', api);
  // HTML sempre revalidado: após atualizar o sistema, o navegador não fica rodando a página antiga
  app.use(express.static(publicDir, {
    index: 'index.html', maxAge: '1h',
    setHeaders: (res, file) => { if (/\.(html|webmanifest)$|[\\/]sw\.js$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); }
  }));
  return app;
}

module.exports = { createApp };

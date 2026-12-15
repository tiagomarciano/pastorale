'use strict';
/**
 * Regras de negócio da Pastoral da Saúde — independentes de HTTP e de banco.
 * Espelham exatamente o comportamento do frontend (Config / Sel / Actions).
 */

const TZ = process.env.TZ_PAROQUIA || 'America/Sao_Paulo';

const VISITOR_TYPES = {
  agente:   { label: 'Agente da Pastoral' },
  ministro: { label: 'Ministro da Eucaristia' },
  diacono:  { label: 'Diácono' },
  paroco:   { label: 'Padre (Pároco ou Vigário)' }
};
/**
 * Função da pessoa na paróquia. Dela saem, por padrão, o nível de acesso ao sistema (role)
 * e como as visitas dela são registradas (visitor_type):
 *  - padres (Pároco, Vigário) atendem Confissão e Unção dos Enfermos → visita "Padre";
 *  - diácono → visita "Diácono" (ministro ordinário da Sagrada Comunhão);
 *  - leigos registram como agente, ou como ministro(a) se forem Ministros Extraordinários da Sagrada Comunhão.
 */
const FUNCOES = {
  paroco:      { label: 'Pároco',                    group: 'clero',   access: 'paroco', visit: 'paroco',   clergy: 'paroco' },
  vigario:     { label: 'Vigário paroquial',         group: 'clero',   access: 'paroco', visit: 'paroco',   clergy: 'vigario' },
  // Clero e secretaria administram a paróquia (acesso de administração da paróquia)
  diacono:     { label: 'Diácono',                   group: 'clero',   access: 'paroco', visit: 'diacono' , clergy: 'diacono' },
  seminarista: { label: 'Seminarista',               group: 'clero',   access: 'paroco', visit: null,       clergy: 'seminarista' },
  secretario:  { label: 'Secretário(a) paroquial',   group: 'equipe',  access: 'paroco', visit: null },
  agente:      { label: 'Agente de pastoral',        group: 'leigos',  access: 'agente', visit: null },
  bispo:       { label: 'Bispo',                     group: 'diocese', access: 'bispo',  visit: null },   // painel analítico da diocese (só leitura)
  admin:       { label: 'Administrador(a)', group: 'diocese', access: 'admin',  visit: null }
};
/**
 * Endereço e contato de uma conta. Obrigatórios: logradouro, número, bairro e CEP; opcionais: complemento, referência,
 * telefone e e-mail. Cidade e estado não entram: vêm da paróquia da pessoa.
 * required=false aceita tudo vazio (contas antigas, ainda sem endereço); se algo foi preenchido, o obrigatório vale.
 */
const USER_ADDRESS_FIELDS = { addrStreet: 'addr_street', addrNumber: 'addr_number', addrDistrict: 'addr_district', addrComplement: 'addr_complement',
  addrZip: 'addr_zip', addrReference: 'addr_reference', phone: 'phone', email: 'email' };
function validateUserAddress(body, { required = true } = {}) {
  const t = (k, max) => String(body[k] ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
  const out = { addrStreet: t('addrStreet', 160), addrNumber: t('addrNumber', 20), addrDistrict: t('addrDistrict', 100), addrComplement: t('addrComplement', 100),
    addrZip: String(body.addrZip ?? '').replace(/\D/g, ''), addrReference: t('addrReference', 200), phone: t('phone', 40), email: t('email', 120).toLowerCase() };
  const any = out.addrStreet || out.addrNumber || out.addrDistrict || out.addrZip || out.addrComplement || out.addrReference;
  if (required || any) {
    if (!out.addrStreet) throw new ValidationError('Informe o logradouro (rua, avenida…).', 'addrStreet');
    if (!out.addrNumber) throw new ValidationError('Informe o número (use "s/n" se não houver).', 'addrNumber');
    if (!out.addrDistrict) throw new ValidationError('Informe o bairro.', 'addrDistrict');
    if (!out.addrZip) throw new ValidationError('Informe o CEP.', 'addrZip');
  }
  if (out.addrZip && out.addrZip.length !== 8) throw new ValidationError('CEP deve ter 8 números (ex.: 87260-000).', 'addrZip');
  if (out.addrZip) out.addrZip = out.addrZip.replace(/^(\d{5})(\d{3})$/, '$1-$2');
  if (out.phone && out.phone.replace(/\D/g, '').length < 10) throw new ValidationError('Telefone incompleto: informe com DDD.', 'phone');
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new ValidationError('E-mail inválido.', 'email');
  return out;
}
/**
 * Endereço com cidade e estado digitados (cúria da diocese). Mesmas regras do endereço do usuário:
 * tudo vazio é aceito; começou a preencher, logradouro, número, bairro, cidade, estado e CEP são obrigatórios.
 * A cidade é conferida na lista do IBGE por quem chama (findCity) e volta com a grafia oficial.
 */
const ADDRESS_FIELDS = { addrStreet: 'addr_street', addrNumber: 'addr_number', addrDistrict: 'addr_district', addrComplement: 'addr_complement',
  addrCity: 'addr_city', addrUf: 'addr_uf', addrZip: 'addr_zip', addrReference: 'addr_reference' };
function validateFullAddress(body, { required = false, findCity = null } = {}) {
  const base = validateUserAddress({ ...body, phone: '', email: '' }, { required: false });
  const out = { addrStreet: base.addrStreet, addrNumber: base.addrNumber, addrDistrict: base.addrDistrict, addrComplement: base.addrComplement,
    addrZip: base.addrZip, addrReference: base.addrReference, addrCity: str(body.addrCity, 80), addrUf: str(body.addrUf, 2).toUpperCase() };
  const any = Object.entries(out).some(([k, v]) => v && k !== 'addrUf');
  if (!any) return Object.fromEntries(Object.keys(out).map(k => [k, '']));
  for (const [k, msg] of [['addrStreet', 'Informe o logradouro (rua, avenida…).'], ['addrNumber', 'Informe o número (use "s/n" se não houver).'],
    ['addrDistrict', 'Informe o bairro.'], ['addrCity', 'Informe a cidade.'], ['addrUf', 'Escolha o estado.'], ['addrZip', 'Informe o CEP.']])
    if (!out[k] || (required && !out[k])) throw new ValidationError(msg, k);
  if (!UFS.includes(out.addrUf)) throw new ValidationError('Estado (UF) inválido.', 'addrUf');
  if (findCity) {
    const m = findCity(out.addrCity, out.addrUf);
    if (!m) throw new ValidationError(`Cidade não encontrada em ${out.addrUf} (lista do IBGE). Confira a grafia.`, 'addrCity');
    out.addrCity = m.name;
  }
  return out;
}
/** "Rua das Flores, 100, sala 2 - Centro, Campo Mourão/PR - CEP 87300-000" */
const composeAddress = a => !a?.addrStreet ? '' : `${a.addrStreet}, ${a.addrNumber}${a.addrComplement ? `, ${a.addrComplement}` : ''} - ${a.addrDistrict}, ${a.addrCity}/${a.addrUf}${a.addrZip ? ` - CEP ${a.addrZip}` : ''}`;
/** Gênero e data de nascimento (AAAA-MM-DD). Clero (Pároco, Vigário, Diácono, Seminarista) é sempre masculino. */
const GENDERS = { M: 'Masculino', F: 'Feminino' };
function validatePersonal(body, { required = true, funcao } = {}) {
  const gender = String(body.gender ?? '').trim().toUpperCase();
  const birth = String(body.birthDate ?? '').trim();
  if (required && !gender) throw new ValidationError('Informe o gênero.', 'gender');
  if (gender && !GENDERS[gender]) throw new ValidationError('Gênero inválido: escolha masculino ou feminino.', 'gender');
  if (gender === 'F' && FUNCOES[funcao]?.group === 'clero') throw new ValidationError(`${FUNCOES[funcao].label}: o gênero é masculino.`, 'gender');
  if (required && !birth) throw new ValidationError('Informe a data de nascimento.', 'birthDate');
  if (birth) {
    if (!isValidISODate(birth)) throw new ValidationError('Data de nascimento inválida (use dd/mm/aaaa).', 'birthDate');
    if (birth > todayISO()) throw new ValidationError('A data de nascimento não pode ser no futuro.', 'birthDate');
    if (birth < '1900-01-01') throw new ValidationError('Confira o ano da data de nascimento.', 'birthDate');
  }
  return { gender, birthDate: birth };
}
/** Serviço/pastoral dos Ministros (Extraordinários) da Sagrada Comunhão: participar dele faz da pessoa ministro(a). */
const isEucharistMinistry = name => /comunh|eucarist/.test(String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
/** Visita de quem não tem tipo fixo pela função: ministro(a) da Sagrada Comunhão ou agente. */
const visitorTypeFor = (funcao, ministro) => FUNCOES[funcao]?.visit || (ministro ? 'ministro' : 'agente');
/** Texto curto mostrado junto ao nome (antigo campo livre "Função na pastoral"). */
const funcaoTitle = (funcao, visitorType) => (FUNCOES[funcao]?.visit == null && visitorType === 'ministro' && funcao === 'agente')
  ? 'Ministro(a) da Sagrada Comunhão' : (FUNCOES[funcao]?.label || 'Agente de pastoral');
/** Função provável de contas antigas (antes do campo existir), pelo perfil e pelo texto livre da função. */
function guessFuncao(role, title) {
  const t = String(title || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (role === 'operador') return 'admin';
  if (role === 'admin') return /vigario/.test(t) ? 'vigario' : /paroco|padre/.test(t) ? 'paroco' : 'admin';
  if (/vigario/.test(t)) return 'vigario';
  if (/diacono/.test(t)) return 'diacono';
  if (/seminar/.test(t)) return 'seminarista';
  if (/secretar/.test(t)) return 'secretario';
  if (role === 'paroco') return 'paroco';
  return 'agente';
}
const SERVICES = ['escuta', 'comunhao', 'uncao', 'confissao'];   // confissao: só o padre (pároco/vigário) atende
const ROLES = ['admin', 'paroco', 'agente', 'bispo'];
const CONDITIONS = ['Acamado(a)', 'Idoso(a) sozinho(a)', 'Cadeirante', 'Pós-operatório', 'Pós-AVC', 'Doença crônica', 'Cuidados paliativos',
  'Oncológico', 'Deficiência visual', 'Deficiência auditiva', 'Alzheimer / demência', 'Diabetes', 'Cardiopata', 'Hemodiálise'];
const DEFAULT_UNCAO_NOTE = 'Solicitação de visita do Pároco / Unção dos Enfermos.';

/* ---------- Datas (sempre no fuso da paróquia, formato AAAA-MM-DD) ---------- */
const isoFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const todayISO = (now = new Date()) => isoFmt.format(now);
function addDaysISO(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n, 12));
  return dt.toISOString().slice(0, 10);
}
const daysAgoISO = (n, now) => addDaysISO(todayISO(now), -n);
function isValidISODate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/* ---------- Status (semáforo dos 30 dias) ---------- */
function daysBetween(iso, now) {
  const a = Date.parse(iso + 'T12:00:00Z'), b = Date.parse(todayISO(now) + 'T12:00:00Z');
  return Math.round((b - a) / 86400000);
}
const statusOf = d => (d === null || d >= 30) ? 'vermelho' : d > 20 ? 'amarelo' : 'verde';

/* ---------- Geografia ---------- */
function inPoly(p, path) {
  let ins = false;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const [yi, xi] = path[i], [yj, xj] = path[j];
    if (((yi > p.lat) !== (yj > p.lat)) && (p.lng < (xj - xi) * (p.lat - yi) / (yj - yi) + xi)) ins = !ins;
  }
  return ins;
}
const centroid = path => ({
  lat: path.reduce((s, p) => s + p[0], 0) / path.length,
  lng: path.reduce((s, p) => s + p[1], 0) / path.length
});

/* ---------- Pessoas ---------- */
const firstName = name => String(name).replace(/^(Pe\.)\s+/, 'Pe. ').split(' ').slice(0, name.startsWith('Pe.') ? 2 : 1).join(' ');

/** Quem aparece como autor da visita (mesma regra do frontend). */
function visitAuthorLabel(user, visitorType, paroco = 'Padre Responsável') {
  if (visitorType === user.visitorType) return user.name;
  if (visitorType === 'paroco') return paroco;
  return `${VISITOR_TYPES[visitorType].label} (reg. por ${firstName(user.name)})`;
}

/* ---------- Validação ---------- */
class ValidationError extends Error {
  constructor(message, field) { super(message); this.status = 400; this.field = field; }
}
const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);

function validateVisit(body, user, now) {
  const services = Array.isArray(body.services) ? [...new Set(body.services)] : [];
  if (!services.length) throw new ValidationError('Marque pelo menos um tipo de atendimento.', 'services');
  if (services.some(s => !SERVICES.includes(s))) throw new ValidationError('Tipo de atendimento inválido.', 'services');
  const date = body.date ? String(body.date) : todayISO(now);
  if (!isValidISODate(date)) throw new ValidationError('Data inválida (use AAAA-MM-DD).', 'date');
  if (date > todayISO(now)) throw new ValidationError('A data da visita não pode ser no futuro.', 'date');
  const visitorType = body.visitorType || user.visitorType;
  if (!VISITOR_TYPES[visitorType]) throw new ValidationError('Tipo de visitante inválido.', 'visitorType');
  const agentId = visitorType === 'paroco' ? null : (str(body.agentId, 40) || null);
  return { services, date, visitorType, agentId, note: str(body.note, 2000) };
}

function validateAssistido(body, { partial = false } = {}) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) {
    out.name = str(body.name, 160);
    if (!out.name) throw new ValidationError('Preencha o nome.', 'name');
  }
  if (!partial || has('address')) {
    out.address = str(body.address, 300);
    if (!out.address) throw new ValidationError('Preencha o endereço.', 'address');
  }
  if (!partial || has('age')) {
    const n = body.age === '' || body.age == null || body.age === '—' ? null : Number(body.age);
    if (n !== null && (!Number.isInteger(n) || n < 0 || n > 120)) throw new ValidationError('Idade inválida.', 'age');
    out.age = n;
  }
  if (!partial || has('phone')) out.phone = str(body.phone, 40);
  if (!partial || has('notes')) out.notes = str(body.notes, 4000);
  if (!partial || has('conditions')) {
    const list = Array.isArray(body.conditions) ? [...new Set(body.conditions.map(String))] : [];
    const bad = list.find(c => !CONDITIONS.includes(c));
    if (bad) throw new ValidationError(`Condição desconhecida: ${bad}`, 'conditions');
    out.conditions = list;
  }
  if (has('communityId')) out.communityId = str(body.communityId, 40);
  for (const k of ['lat', 'lng']) {
    if (has(k) && body[k] !== '' && body[k] != null) {
      const n = Number(body[k]);
      const lim = k === 'lat' ? 90 : 180;
      if (!Number.isFinite(n) || Math.abs(n) > lim) throw new ValidationError('Coordenada inválida.', k);
      out[k] = n;
    }
  }
  return out;
}

/* ---------- Comunidades e território ---------- */
// Área de trabalho: um quadrado de ~±25 km em volta da matriz (evita polígonos desenhados por engano em outro lugar)
const areaAround = m => ({ south: m.lat - 0.22, north: m.lat + 0.22, west: m.lng - 0.28, east: m.lng + 0.28 });
const AREA = areaAround({ lat: -23.93231, lng: -52.49669 });   // padrão: Araruna/PR

/* ---------- Estrutura: diocese, cidades e paróquias ---------- */
const DIOCESE_DEFAULTS = { name: 'Diocese de Campo Mourão', bishop: '', address: '', phone: '', email: '' };
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function validateDiocese(body, current) {
  const out = { ...current };
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (has('name')) { out.name = str(body.name, 120); if (!out.name) throw new ValidationError('Informe o nome da diocese.', 'name'); }
  for (const [k, max] of [['bishop', 120], ['address', 200], ['phone', 40]]) if (has(k)) out[k] = str(body[k], max);
  if (has('email')) { out.email = str(body.email, 120); if (out.email && !EMAIL.test(out.email)) throw new ValidationError('E-mail inválido.', 'email'); }
  if (has('whatsapp')) {   // WhatsApp da cúria (opcional): número com DDD
    out.whatsapp = str(body.whatsapp, 40);
    if (out.whatsapp && out.whatsapp.replace(/\D/g, '').length < 10) throw new ValidationError('WhatsApp incompleto: informe com DDD.', 'whatsapp');
  }
  return out;
}
/* ---------------- Coordenador da comunidade (com histórico) ---------------- */
// Período [início, fim): quem assume num dia substitui quem saiu no mesmo dia. Sem fim = coordenador atual.
function validateCoordinator(body = {}, { partial = false, today = todayISO() } = {}) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) {
    out.name = str(body.name, 120);
    if (out.name.length < 2) throw new ValidationError('Informe o nome do coordenador.', 'name');
  }
  if (!partial || has('phone')) out.phone = str(body.phone, 40);
  if (!partial || has('notes')) out.notes = str(body.notes, 500);
  if (has('userId')) out.userId = str(body.userId, 40) || null;
  if (!partial || has('startDate')) {
    out.startDate = str(body.startDate, 10) || today;
    if (!isValidISODate(out.startDate)) throw new ValidationError('Data de início inválida.', 'startDate');
    if (out.startDate > today) throw new ValidationError('A data de início não pode estar no futuro.', 'startDate');
  }
  if (has('endDate')) {
    out.endDate = str(body.endDate, 10) || null;
    if (out.endDate && !isValidISODate(out.endDate)) throw new ValidationError('Data de término inválida.', 'endDate');
    if (out.endDate && out.endDate > today) throw new ValidationError('A data de término não pode estar no futuro.', 'endDate');
  }
  return out;
}
// Nome comparável: sem acentos, maiúsculas ou espaços repetidos ("Ana  Sousa" = "ana sousa")
const normName = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
// Dois períodos se sobrepõem? (fim vazio = até hoje, em aberto)
const periodsOverlap = (a, b) => a.startDate < (b.endDate || '9999-12-31') && b.startDate < (a.endDate || '9999-12-31');

/* ---------------- Bispos da diocese ---------------- */
const BISHOP_ROLES = { diocesano: 'Bispo diocesano', coadjutor: 'Bispo coadjutor', auxiliar: 'Bispo auxiliar',
                       administrador: 'Administrador apostólico', emerito: 'Bispo emérito' };
// No máximo um em exercício nestas funções; auxiliares e eméritos podem ser vários
const BISHOP_SINGLE = ['diocesano', 'coadjutor', 'administrador'];
/** Lista de bispos vinda da tela; aceita também o campo antigo "bishop" (um nome só = bispo diocesano). undefined = não mexer. */
function validateBishops(body) {
  let list;
  if (Array.isArray(body.bishops)) list = body.bishops;
  else if (Object.prototype.hasOwnProperty.call(body, 'bishop')) list = str(body.bishop, 120) ? [{ name: body.bishop, role: 'diocesano' }] : [];
  else return undefined;
  if (list.length > 20) throw new ValidationError('No máximo 20 bispos.', 'bishops');
  const out = [];
  for (const b of list) {
    const name = str(b?.name, 120);
    if (!name) continue;   // linha em branco: ignora
    const role = str(b?.role, 20) || 'diocesano';
    if (!BISHOP_ROLES[role]) throw new ValidationError(`Função inválida para ${name}.`, 'bishops');
    // Datas (AAAA-MM-DD, opcionais): nascimento → ordenação sacerdotal → ordenação episcopal → posse
    const D4 = { birthDate: 'Data de nascimento', priestlyOrdination: 'Ordenação sacerdotal', episcopalOrdination: 'Ordenação episcopal', since: 'Data de posse' };
    const dt = {};
    for (const [k, label] of Object.entries(D4)) {
      dt[k] = b?.[k] ? str(b[k], 10) : '';
      if (dt[k] && !isValidISODate(dt[k])) throw new ValidationError(`${label} inválida para ${name} (use dd/mm/aaaa).`, 'bishops');
      if (dt[k] && dt[k] > todayISO()) throw new ValidationError(`${label} de ${name} não pode ser no futuro.`, 'bishops');
      if (dt[k] && dt[k] < '1900-01-01') throw new ValidationError(`Confira o ano: ${label.toLowerCase()} de ${name}.`, 'bishops');
    }
    const ordem = [['birthDate', 'priestlyOrdination'], ['priestlyOrdination', 'episcopalOrdination'], ['birthDate', 'episcopalOrdination'], ['episcopalOrdination', 'since'], ['birthDate', 'since']];
    for (const [a, c] of ordem)
      if (dt[a] && dt[c] && dt[c] < dt[a]) throw new ValidationError(`${name}: ${D4[c].toLowerCase()} não pode ser antes de ${D4[a].toLowerCase()}.`, 'bishops');
    // acesso ao painel (só o operador da plataforma cria ou associa; quem chama decide o que aceitar)
    const acc = b?.account && (String(b.account.username || '').trim() || String(b.account.password || '').trim())
      ? { username: String(b.account.username || ''), password: String(b.account.password || '') } : null;
    out.push({ name, role, ...dt, userId: b?.userId ? str(b.userId, 40) : '', account: acc });
  }
  for (const r of BISHOP_SINGLE) if (out.filter(b => b.role === r).length > 1) throw new ValidationError(`Só pode haver um ${BISHOP_ROLES[r].toLowerCase()} em exercício.`, 'bishops');
  return out;
}
// Nome exibido como "o bispo" da diocese: o diocesano; sem ele, o administrador apostólico ou o coadjutor
const mainBishop = list => (list.find(b => b.role === 'diocesano') || list.find(b => b.role === 'administrador') || list.find(b => b.role === 'coadjutor'))?.name || '';

function validateCity(body, { partial = false, current = null } = {}) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) { out.name = str(body.name, 80); if (!out.name) throw new ValidationError('Informe o nome da cidade.', 'name'); }
  if (!partial || has('uf')) { out.uf = str(body.uf, 2).toUpperCase(); if (!UFS.includes(out.uf)) throw new ValidationError('UF inválida.', 'uf'); }
  // a cidade precisa existir no IBGE: corrige a grafia oficial e traz as coordenadas para o mapa
  const name = out.name ?? current?.name, uf = out.uf ?? current?.uf;
  if (name && uf) {
    const Mun = require('./municipios');
    const m = Mun.find(name, uf);
    if (!m) {
      const sug = Mun.suggest(name, uf);
      throw new ValidationError(`Não encontrei "${name}" entre os municípios de ${uf} (IBGE).${sug.length ? ` Você quis dizer: ${sug.join(', ')}?` : ' Confira o nome e a UF.'}`, 'name');
    }
    out.name = m.name; out.uf = m.uf; out.lat = m.lat; out.lng = m.lng;
  }
  return out;
}
/** Festa do padroeiro: dia e mês (repete todo ano). Aceita "dd/mm" ou "MM-DD"; devolve "MM-DD" ou "" (vazio). */
function validateFeast(v) {
  const t = String(v ?? '').trim();
  if (!t) return '';
  let m = /^(\d{1,2})\/(\d{1,2})$/.exec(t), d, mo;
  if (m) { d = +m[1]; mo = +m[2]; }
  else if ((m = /^(\d{2})-(\d{2})$/.exec(t))) { mo = +m[1]; d = +m[2]; }
  else throw new ValidationError('Festa do padroeiro: use dia e mês (dd/mm), ex.: 13/06.', 'patronFeast');
  const max = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (!max || d < 1 || d > max) throw new ValidationError('Festa do padroeiro: dia ou mês inválido (use dd/mm).', 'patronFeast');
  return `${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
function validateParishRow(body, { partial = false } = {}) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) { out.name = str(body.name, 120); if (!out.name) throw new ValidationError('Informe o nome da paróquia.', 'name'); }
  if (!partial || has('cityId')) { out.cityId = str(body.cityId, 40); if (!out.cityId) throw new ValidationError('Escolha a cidade da paróquia.', 'cityId'); }
  for (const [k, max] of [['patron', 80], ['address', 200], ['phone', 40]]) if (!partial || has(k)) out[k] = str(body[k], max);
  if (!partial || has('email')) { out.email = str(body.email, 120); if (out.email && !EMAIL.test(out.email)) throw new ValidationError('E-mail inválido.', 'email'); }
  if (!partial || has('patronFeast')) out.patronFeast = validateFeast(body.patronFeast);
  if (!partial || has('foundedAt')) {   // data de fundação (opcional): AAAA-MM-DD ou dd/mm/aaaa
    let f = String(body.foundedAt ?? '').trim();
    const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(f); if (br) f = `${br[3]}-${br[2]}-${br[1]}`;
    if (f && !isValidISODate(f)) throw new ValidationError('Data de fundação inválida (use dd/mm/aaaa).', 'foundedAt');
    if (f && f > todayISO()) throw new ValidationError('A data de fundação não pode ser no futuro.', 'foundedAt');
    if (f && f < '1500-01-01') throw new ValidationError('Confira o ano da data de fundação.', 'foundedAt');
    out.foundedAt = f;
  }
  if (!partial || has('whatsapp')) {   // WhatsApp da secretaria (opcional): número com DDD
    out.whatsapp = str(body.whatsapp, 40);
    if (out.whatsapp && out.whatsapp.replace(/\D/g, '').length < 10) throw new ValidationError('WhatsApp incompleto: informe com DDD.', 'whatsapp');
  }
  if (!partial || has('matriz')) {
    const lat = Number(body.matriz?.lat), lng = Number(body.matriz?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new ValidationError('Marque no mapa a localização da igreja matriz.', 'matriz');
    out.lat = Math.round(lat * 1e6) / 1e6; out.lng = Math.round(lng * 1e6) / 1e6;
  }
  return out;
}

/* ---------- Paróquia (identificação, formato antigo — usado só para migrar bancos anteriores) ---------- */
const PARISH_DEFAULTS = {
  diocese: 'Diocese de Campo Mourão', bishop: '',
  city: 'Araruna', uf: 'PR',
  parish: 'Paróquia Santo Antônio', patron: 'Santo Antônio',
  address: 'Centro, Araruna - PR, 87260-000', phone: '', email: '',
  matriz: { lat: -23.93231, lng: -52.49669 }
};
const UFS = ['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'];
function validateParish(body, current) {
  const out = { ...current };
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  const text = (k, max, label, required) => {
    if (!has(k)) return;
    out[k] = str(body[k], max);
    if (required && !out[k]) throw new ValidationError(`Informe ${label}.`, k);
  };
  text('diocese', 120, 'o nome da diocese', true);
  text('bishop', 120);
  text('city', 80, 'a cidade', true);
  text('parish', 120, 'o nome da paróquia', true);
  text('patron', 80); text('address', 200); text('phone', 40);
  if (has('uf')) { out.uf = str(body.uf, 2).toUpperCase(); if (!UFS.includes(out.uf)) throw new ValidationError('UF inválida.', 'uf'); }
  if (has('email')) { out.email = str(body.email, 120); if (out.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(out.email)) throw new ValidationError('E-mail inválido.', 'email'); }
  if (has('matriz')) {
    const lat = Number(body.matriz?.lat), lng = Number(body.matriz?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new ValidationError('Localização da matriz inválida.', 'matriz');
    out.matriz = { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
  }
  return out;
}

/* ---------- Pastorais e serviços ---------- */
const MINISTRY_KINDS = { pastoral: 'Pastoral', servico: 'Serviço', movimento: 'Movimento' };
function validateMinistry(body, { partial = false } = {}) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) { out.name = str(body.name, 100); if (!out.name) throw new ValidationError('Informe o nome da pastoral ou serviço.', 'name'); }
  if (!partial || has('kind')) { out.kind = String(body.kind || 'pastoral'); if (!MINISTRY_KINDS[out.kind]) throw new ValidationError('Tipo inválido: pastoral, serviço ou movimento.', 'kind'); }
  if (!partial || has('audience')) out.audience = str(body.audience, 200);
  if (!partial || has('description')) out.description = str(body.description, 1000);
  if (!partial || has('hex')) { out.hex = String(body.hex || '#2563eb').trim().toLowerCase(); if (!HEX.test(out.hex)) throw new ValidationError('Cor inválida (use o formato #RRGGBB).', 'hex'); }
  if (!partial || has('coordinatorId')) out.coordinatorId = body.coordinatorId ? String(body.coordinatorId) : null;
  if (has('active')) out.active = !!body.active;
  return out;
}

/* ---------- Clero ---------- */
const CLERGY_ROLES = { paroco: 'Pároco', vigario: 'Vigário paroquial', diacono: 'Diácono', seminarista: 'Seminarista' };
function validateClergy(body, { partial = false } = {}) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('role')) { out.role = String(body.role || ''); if (!CLERGY_ROLES[out.role]) throw new ValidationError('Escolha a função: pároco, vigário, diácono ou seminarista.', 'role'); }
  if (!partial || has('name')) { out.name = str(body.name, 120); if (!out.name) throw new ValidationError('Informe o nome.', 'name'); }
  if (!partial || has('phone')) out.phone = str(body.phone, 40);
  if (!partial || has('email')) { out.email = str(body.email, 120); if (out.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(out.email)) throw new ValidationError('E-mail inválido.', 'email'); }
  if (!partial || has('notes')) out.notes = str(body.notes, 500);
  if (!partial || has('since')) {
    out.since = body.since ? String(body.since) : null;
    if (out.since && !isValidISODate(out.since)) throw new ValidationError('Data de início inválida.', 'since');
  }
  if (!partial || has('userId')) out.userId = body.userId ? String(body.userId) : null;
  if (!partial || has('ordainedAt')) {   // data de ordenação (opcional; AAAA-MM-DD)
    out.ordainedAt = body.ordainedAt ? String(body.ordainedAt) : null;
    if (out.ordainedAt && !isValidISODate(out.ordainedAt)) throw new ValidationError('Data de ordenação inválida.', 'ordainedAt');
    if (out.ordainedAt && out.ordainedAt > todayISO()) throw new ValidationError('A data de ordenação não pode ser no futuro.', 'ordainedAt');
    if (out.ordainedAt && out.ordainedAt < '1900-01-01') throw new ValidationError('Confira o ano da data de ordenação.', 'ordainedAt');
  }
  if (has('active')) out.active = !!body.active;
  return out;
}
/** Capela da paróquia: nome, padroeiro, festa (dd/mm), comunidade (opcional), endereço e localização no mapa. */
function validateChapel(body, { partial = false } = {}) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) { out.name = str(body.name, 120); if (!out.name) throw new ValidationError('Informe o nome da capela.', 'name'); }
  if (!partial || has('patron')) out.patron = str(body.patron, 80);
  if (!partial || has('patronFeast')) out.patronFeast = validateFeast(body.patronFeast);
  if (!partial || has('communityId')) out.communityId = body.communityId ? String(body.communityId) : null;
  if (!partial || has('address')) out.address = str(body.address, 200);
  if (!partial || has('notes')) out.notes = str(body.notes, 500);
  if (!partial || has('lat') || has('lng')) {
    const blank = v => v === null || v === undefined || v === '';
    const lat = blank(body.lat) ? NaN : Number(body.lat), lng = blank(body.lng) ? NaN : Number(body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0))
      throw new ValidationError('Marque no mapa onde fica a capela.', 'lat');
    out.lat = lat; out.lng = lng;
  }
  if (has('active')) out.active = !!body.active;
  return out;
}
const HEX = /^#[0-9a-f]{6}$/i;

/** Área aproximada em km² (projeção local equirretangular — suficiente para setores de uma cidade). */
function polygonAreaKm2(path) {
  if (!path || path.length < 3) return 0;
  const lat0 = path.reduce((s, p) => s + p[0], 0) / path.length * Math.PI / 180;
  const kx = 111.32 * Math.cos(lat0), ky = 110.574;
  let a = 0;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    a += (path[j][1] * kx) * (path[i][0] * ky) - (path[i][1] * kx) * (path[j][0] * ky);
  }
  return Math.abs(a / 2);
}

/** Verdadeiro se duas arestas não vizinhas do polígono se cruzam (contorno "em oito"). */
function polygonSelfIntersects(path) {
  const n = path.length;
  if (n < 4) return false;
  const orient = (a, b, c) => Math.sign((b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]));
  const cross = (p1, p2, q1, q2) => {
    const o1 = orient(p1, p2, q1), o2 = orient(p1, p2, q2), o3 = orient(q1, q2, p1), o4 = orient(q1, q2, p2);
    return o1 !== o2 && o3 !== o4 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0;
  };
  for (let i = 0; i < n; i++) {
    const a1 = path[i], a2 = path[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // arestas vizinhas (fechamento)
      if (cross(a1, a2, path[j], path[(j + 1) % n])) return true;
    }
  }
  return false;
}

function validateCommunity(body, { partial = false, area = AREA, city = 'Araruna' } = {}) {
  const out = {};
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) {
    out.name = str(body.name, 80);
    if (!out.name) throw new ValidationError('Informe o nome da comunidade.', 'name');
  }
  if (!partial || has('short')) {
    out.short = str(body.short, 24) || (out.name || '').slice(0, 24);
    if (partial && !out.short) throw new ValidationError('Informe o nome curto.', 'short');
  }
  if (!partial || has('hex')) {
    out.hex = String(body.hex || '#2563eb').trim();
    if (!HEX.test(out.hex)) throw new ValidationError('Cor inválida (use o formato #RRGGBB).', 'hex');
    out.hex = out.hex.toLowerCase();
  }
  if (!partial || has('rural')) out.rural = !!body.rural;
  if (!partial || has('patron')) out.patron = str(body.patron, 80);
  if (!partial || has('patronFeast')) out.patronFeast = validateFeast(body.patronFeast);
  if (!partial || has('path')) {
    const raw = Array.isArray(body.path) ? body.path : [];
    const pts = [];
    for (const p of raw) {
      const lat = Number(Array.isArray(p) ? p[0] : p?.lat), lng = Number(Array.isArray(p) ? p[1] : p?.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new ValidationError('O território tem um ponto com coordenada inválida.', 'path');
      if (lat < area.south || lat > area.north || lng < area.west || lng > area.east)
        throw new ValidationError(`O território precisa ficar no município de ${city}. Confira se o desenho não saiu do lugar.`, 'path');
      const q = [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6];
      const last = pts[pts.length - 1];
      if (!last || last[0] !== q[0] || last[1] !== q[1]) pts.push(q);   // remove pontos repetidos em sequência
    }
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop(); // fechamento explícito
    if (pts.length < 3) throw new ValidationError('Desenhe o território com pelo menos 3 pontos no mapa.', 'path');
    if (pts.length > 500) throw new ValidationError('O território tem pontos demais (máximo 500).', 'path');
    if (polygonSelfIntersects(pts)) throw new ValidationError('As bordas do território se cruzam. Arraste os pontos para que o contorno não forme um "8".', 'path');
    if (polygonAreaKm2(pts) < 0.0005) throw new ValidationError('O território desenhado é pequeno demais. Confira os pontos.', 'path');
    out.path = pts;
  }
  return out;
}

/* ---------------- LGPD: consentimento do assistido ---------------- */
const CONSENT_METHODS = {
  verbal:   'Aceite verbal registrado pelo agente',
  papel:    'Termo assinado em papel (guardado na paróquia)',
  mensagem: 'Por mensagem (WhatsApp, áudio ou e-mail)'
};
const CONSENT_GRANTORS = { titular: 'O próprio assistido', responsavel: 'Responsável legal ou familiar' };
const CONSENT_PURPOSE = 'Acompanhamento pastoral pela Pastoral da Saúde: registro de visitas, atendimento sacramental e cuidados com a saúde do assistido, '
  + 'visíveis apenas para os agentes da comunidade, o Pároco e a administração diocesana.';

function validateConsent(body) {
  if (!body || typeof body !== 'object') throw new ValidationError('Registre o consentimento do assistido (LGPD).', 'consent');
  const grantedBy = str(body.grantedBy, 20);
  if (!CONSENT_GRANTORS[grantedBy]) throw new ValidationError('Informe quem autorizou o cadastro.', 'consent.grantedBy');
  const responsibleName = grantedBy === 'responsavel' ? str(body.responsibleName, 160) : '';
  if (grantedBy === 'responsavel' && !responsibleName) throw new ValidationError('Informe o nome do responsável que autorizou.', 'consent.responsibleName');
  const relationship = grantedBy === 'responsavel' ? str(body.relationship, 60) : '';
  const method = str(body.method, 20);
  if (!CONSENT_METHODS[method]) throw new ValidationError('Informe como o consentimento foi dado.', 'consent.method');
  const date = body.date ? str(body.date, 10) : todayISO();
  if (!isValidISODate(date) || date > todayISO()) throw new ValidationError('Data do consentimento inválida.', 'consent.date');
  if (body.accepted !== true) throw new ValidationError('Confirme que o assistido (ou responsável) foi informado e autorizou.', 'consent.accepted');
  return { grantedBy, responsibleName, relationship, method, date, purpose: CONSENT_PURPOSE };
}

/* ---------------- LGPD: regras de privacidade da diocese ---------------- */
const PRIVACY_DEFAULTS = { retentionYears: 5, auditYears: 5, requireMfa: false };
function validatePrivacy(body, current) {
  const out = { ...PRIVACY_DEFAULTS, ...current };
  const has = k => Object.prototype.hasOwnProperty.call(body, k);
  if (has('retentionYears')) {
    const n = Number(body.retentionYears);
    if (!Number.isInteger(n) || n < 0 || n > 50) throw new ValidationError('Prazo de retenção inválido (0 a 50 anos; 0 desliga).', 'retentionYears');
    out.retentionYears = n;
  }
  if (has('auditYears')) {
    const n = Number(body.auditYears);
    if (!Number.isInteger(n) || n < 1 || n > 50) throw new ValidationError('Prazo da auditoria inválido (1 a 50 anos).', 'auditYears');
    out.auditYears = n;
  }
  if (has('requireMfa')) out.requireMfa = body.requireMfa === true;
  return out;
}

/** Identificador gerado no aparelho (cadastros feitos sem internet). */
const validClientId = (id, prefix) => typeof id === 'string' && new RegExp(`^${prefix}_[A-Za-z0-9-]{8,64}$`).test(id);

module.exports = {
  AREA, areaAround, polygonAreaKm2, polygonSelfIntersects, validateCommunity,
  PARISH_DEFAULTS, validateParish, CLERGY_ROLES, validateClergy, validateChapel, MINISTRY_KINDS, validateMinistry,
  DIOCESE_DEFAULTS, UFS, validateDiocese, validateCity, validateParishRow,
  TZ, VISITOR_TYPES, FUNCOES, visitorTypeFor, funcaoTitle, isEucharistMinistry, USER_ADDRESS_FIELDS, validateUserAddress, ADDRESS_FIELDS, validateFullAddress, composeAddress, GENDERS, validatePersonal, guessFuncao, SERVICES, ROLES, CONDITIONS, DEFAULT_UNCAO_NOTE,
  todayISO, addDaysISO, daysAgoISO, isValidISODate, daysBetween, statusOf,
  inPoly, centroid, firstName, visitAuthorLabel,
  ValidationError, validateVisit, validateAssistido, validateCoordinator, periodsOverlap, normName,
  CONSENT_METHODS, CONSENT_GRANTORS, CONSENT_PURPOSE, validateConsent, validClientId, PRIVACY_DEFAULTS, validatePrivacy,
  BISHOP_ROLES, validateBishops, mainBishop, validateFeast
};

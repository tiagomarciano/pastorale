// Prévia: executa o backend real (src/app.js) dentro do navegador e atende as chamadas a /api
import initSqlJs from 'sql.js/dist/sql-wasm.js';
import wasmBinary from 'sql.js/dist/sql-wasm.wasm';
import { configure } from './shims/sqlite.js';

const KEY = 'pastoral-preview-db';
const BACKUP_KEY = 'pastoral-preview-db-anterior';   // cópia automática antes de importar (para desfazer)
let SQLmod = null;
window.confirm = () => true; // o visualizador de Artifacts não mostra confirm()

// O claude.ai bloqueia imagens de servidores de mapa. Na prévia, o fundo do mapa é desenhado na própria página
// com os dados do OpenStreetMap embutidos (ruas, rios, áreas verdes de Araruna), pelo módulo OfflineMap do app. As camadas de imagem ficam vazias,
// sem erro, para o app não ficar trocando de provedor.
if (window.L && window.__PREVIEW_BASEMAPS) {
  const L = window.L;
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';   // 1×1 transparente
  L.TileLayer.prototype.getTileUrl = () => BLANK;
  L.TileLayer.prototype.getAttribution = () =>
    '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">colaboradores do OpenStreetMap</a> · mapa desenhado na prévia';
  // O desenho dos mapas e a busca de endereços pelos nomes das ruas ficam no app (OfflineMap), os mesmos do sistema sem internet.
}

const ready = (async () => {
  const SQL = await initSqlJs({ wasmBinary });
  SQLmod = SQL;
  let saved = null;
  try { const s = localStorage.getItem(KEY); if (s) saved = Uint8Array.from(atob(s), c => c.charCodeAt(0)); } catch (e) {}
  configure(SQL, saved);
  const { open } = require('../src/db');
  const { createApp } = require('../src/app');
  const db = open(':memory:');
  return { db, app: createApp({ db, demo: true, defaultPin: '1234' }) };
})();

function persist(db) {
  try {
    const b = db.export(); let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    localStorage.setItem(KEY, btoa(s));
  } catch (e) { /* sem armazenamento: segue em memória */ }
}

/* ---------- Levar os dados da prévia para outro computador ----------
 * Os dados da prévia ficam no navegador. Exportar gera um arquivo .json com o banco inteiro (em base64);
 * importar troca o banco deste navegador pelo do arquivo, guardando antes uma cópia do atual para desfazer. */
const toB64 = b => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
// Preferências deste aparelho (mapa, grade/lista, menu, usuário lembrado…): também vão no arquivo. A sessão (token) não.
const PREF_PREFIX = 'pastoral-saude', PREF_SKIP = ['pastoral-saude-token'], PREFS_BACKUP_KEY = 'pastoral-preview-prefs-anterior';
function readPrefs() {
  const out = {};
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(PREF_PREFIX) && !PREF_SKIP.includes(k)) out[k] = localStorage.getItem(k); } } catch (e) {}
  return out;
}
function writePrefs(prefs) {
  Object.keys(readPrefs()).forEach(k => localStorage.removeItem(k));
  Object.entries(prefs || {}).forEach(([k, v]) => { if (k.startsWith(PREF_PREFIX) && !PREF_SKIP.includes(k) && typeof v === 'string') localStorage.setItem(k, v); });
}
function inspect(bytes) {   // confere que é um banco do Pastorale e conta as linhas de TODAS as tabelas
  const head = new TextDecoder().decode(bytes.subarray(0, 15));
  if (head !== 'SQLite format 3') throw new Error('O arquivo não contém um banco de dados válido.');
  const d = new SQLmod.Database(bytes);
  try {
    const names = (d.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")[0]?.values || []).map(r => r[0]);
    if (!names.includes('assistidos') || !names.includes('users')) throw new Error('O arquivo não é um backup do Pastorale.');
    const tabelas = {};
    names.forEach(t => { tabelas[t] = d.exec(`SELECT COUNT(*) FROM "${t.replace(/"/g, '')}"`)[0].values[0][0]; });
    return tabelas;
  } finally { d.close(); }
}
/* ---- Backup protegido por senha (versão 3): AES-GCM 256 com chave PBKDF2-SHA256 (250 mil iterações) ----
   O arquivo leva dados de saúde e os hashes das senhas: sem a senha do arquivo, o conteúdo não pode ser lido.
   Arquivos das versões 1 e 2 (sem senha) continuam aceitos na importação. */
const KDF_ITER = 250000;
const te = new TextEncoder(), td = new TextDecoder();
async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey('raw', te.encode(String(password)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: KDF_ITER }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const b64 = u8 => toB64(u8 instanceof Uint8Array ? u8 : new Uint8Array(u8));
async function seal(obj, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await deriveKey(password, salt), te.encode(JSON.stringify(obj)));
  return { cifra: 'AES-GCM-256', kdf: { alg: 'PBKDF2-SHA256', iter: KDF_ITER, salt: b64(salt) }, iv: b64(iv), dados: b64(new Uint8Array(ct)) };
}
async function unseal(f, password) {
  if (!password) { const e = new Error('Este arquivo é protegido por senha.'); e.code = 'needs_password'; throw e; }
  try {
    const key = await deriveKey(password, fromB64(f.kdf.salt));
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(f.iv) }, key, fromB64(f.dados));
    return JSON.parse(td.decode(pt));
  } catch (e) { const err = new Error('Senha do arquivo incorreta (ou arquivo danificado).'); err.code = 'bad_password'; throw err; }
}
function parseBackup(text) {
  let f; try { f = JSON.parse(text); } catch (e) { throw new Error('Arquivo inválido: não é um backup do Pastorale.'); }
  if (!f || f.tipo !== 'backup-da-previa' || (typeof f.banco !== 'string' && !(f.cifrado && typeof f.dados === 'string'))) throw new Error('Arquivo inválido: não é um backup do Pastorale.');
  return f;
}
async function openBackup(text, password) {   // → { banco, preferencias, exportadoEm, protegido }
  const f = parseBackup(text);
  if (!f.cifrado) return { banco: f.banco, preferencias: f.preferencias || {}, exportadoEm: f.exportadoEm, protegido: false };
  const inner = await unseal(f, password);
  return { banco: inner.banco, preferencias: inner.preferencias || {}, exportadoEm: f.exportadoEm, protegido: true };
}
window.__previewData = {
  async exportFile(password) {
    if (!password || String(password).length < 8) throw new Error('Escolha uma senha de pelo menos 8 caracteres para proteger o arquivo.');
    const { db } = await ready;
    persist(db);                           // grava antes no navegador também
    const bytes = db.export();
    const tabelas = inspect(bytes);
    return JSON.stringify({ app: 'Pastorale', tipo: 'backup-da-previa', versao: 3, exportadoEm: new Date().toISOString(), cifrado: true,
                            ...(await seal({ tabelas, preferencias: readPrefs(), banco: toB64(bytes) }, password)) });
  },
  isProtected(text) { try { return !!parseBackup(text).cifrado; } catch (e) { return false; } },
  // Lê o arquivo e devolve o resumo, sem trocar nada ainda (arquivo protegido: precisa da senha)
  async check(text, password) {
    await ready;
    const b = await openBackup(text, password);
    return { exportadoEm: b.exportadoEm, tabelas: inspect(fromB64(b.banco)), preferencias: Object.keys(b.preferencias).length, protegido: b.protegido };
  },
  // Troca o banco e as preferências deste navegador (guardando os atuais) e recarrega a página
  async importFile(text, password) {
    const { db } = await ready;
    const b = await openBackup(text, password);
    const f = { banco: b.banco, preferencias: b.preferencias };
    const bytes = fromB64(f.banco); inspect(bytes);
    try { localStorage.setItem(BACKUP_KEY, toB64(db.export())); localStorage.setItem(PREFS_BACKUP_KEY, JSON.stringify(readPrefs())); }
    catch (e) { throw new Error('Não há espaço no navegador para guardar a cópia dos dados atuais; nada foi alterado.'); }
    try { localStorage.setItem(KEY, f.banco); }
    catch (e) { throw new Error('Não há espaço no navegador para o arquivo importado; nada foi alterado.'); }
    try { writePrefs(f.preferencias); localStorage.removeItem('pastoral-saude-token'); } catch (e) {}
    location.reload();
  },
  hasBackup() { try { return !!localStorage.getItem(BACKUP_KEY); } catch (e) { return false; } },
  restoreBackup() {
    const b = localStorage.getItem(BACKUP_KEY);
    if (!b) throw new Error('Não há cópia anterior guardada.');
    localStorage.setItem(KEY, b); localStorage.removeItem(BACKUP_KEY);
    try { const p = localStorage.getItem(PREFS_BACKUP_KEY); if (p) writePrefs(JSON.parse(p)); localStorage.removeItem(PREFS_BACKUP_KEY); localStorage.removeItem('pastoral-saude-token'); } catch (e) {}
    location.reload();
  }
};

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init);
  const { db, app } = await ready;
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || {});
  let body;
  if (init.body) { try { body = JSON.parse(init.body); } catch (e) { return json(400, { error: 'JSON inválido.' }); } }
  const req = { method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, params: {}, ip: 'preview', get: h => headers.get(h) };
  const out = await new Promise(resolve => {
    const res = {
      statusCode: 200,
      set() { return res; },
      status(c) { res.statusCode = c; return res; },
      json(o) { resolve({ status: res.statusCode, body: o }); },
      end() { resolve({ status: res.statusCode, body: null }); }
    };
    app.handle(req, res, err => resolve(err ? { status: 500, body: { error: 'Erro interno.' } } : { status: 404, body: { error: 'Rota não encontrada.' } }));
  });
  if (method !== 'GET') persist(db);
  return json(out.status, out.body);
};
function json(status, body) {
  return new Response(status === 204 || body == null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

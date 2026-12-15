// Verificação automática de layout: percorre as telas e abas de cada perfil (administrador, pároco, agente, bispo e
// operador), no computador e no celular, e falha se a página "vazar" para fora do app:
//   • área vazia embaixo ou rolagem lateral (a página inteira fica maior que a janela);
//   • a proteção do app (LayoutGuard) precisou corrigir algum elemento sozinha (o bug existe e deve ser corrigido na origem);
//   • erro de JavaScript na tela.
// Uso: npm run check:layout            (falha se o Playwright não estiver instalado)
//      node scripts/check-layout.mjs --optional   (só avisa se o Playwright não estiver instalado; usado no build da prévia)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const optional = process.argv.includes('--optional');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch {
  const msg = 'Verificação de layout: o Playwright não está instalado (npm i -D playwright && npx playwright install chromium).';
  if (optional) { console.warn(`⚠ ${msg} Verificação pulada.`); process.exit(0); }
  console.error(`✗ ${msg}`); process.exit(1);
}

const PORT = 3400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}/`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-layout-'));
const NEW_PASS = 'Verifica-Layout-27';
const server = spawn(process.execPath, ['src/server.js'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, DEMO_MODE: '1', CITY_MAPS: '0', PORT: String(PORT), DB_FILE: path.join(dir, 'layout.db') } });
let serverLog = ''; server.stdout.on('data', d => { serverLog += d; }); server.stderr.on('data', d => { serverLog += d; });
const stop = () => { try { server.kill(); } catch {} try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };

async function waitServer() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('o servidor não subiu:\n' + serverLog);
}

const problems = [];
let checks = 0;

const passwords = new Map();   // senha atual de cada conta (depois da troca obrigatória, vale a NEW_PASS)
async function login(p, user, pass) {
  await p.goto(BASE); await p.waitForSelector('#loginForm');
  for (const pw of [passwords.get(user) || pass]) {
    await p.evaluate(() => { const m = document.getElementById('lgMsg'); if (m) m.textContent = ''; });
    await p.fill('#lgUser', user); await p.fill('#lgPass', pw); await p.click('#lgSubmit');
    await p.waitForSelector('#main, #passwordForm[data-forced], #lgMsg:not(:empty)', { timeout: 15000 });
    if (await p.$('#passwordForm[data-forced]')) {
      await p.fill('#pwCurrent', pw); await p.fill('#pwNew', NEW_PASS); await p.fill('#pwConfirm', NEW_PASS);
      await p.click('#passwordForm button[type=submit]');
      await p.waitForFunction(() => !document.querySelector('#passwordForm[data-forced]'), null, { timeout: 15000 });
      passwords.set(user, NEW_PASS);
    }
    if (await p.$('#main')) { await p.waitForTimeout(400); await p.evaluate(() => document.querySelector('#passwordForm [data-action=closeModal], [data-action=closeModal]')?.click()); return true; }
  }
  return false;
}

// Mede a página: inclui as correções que o LayoutGuard precisou fazer (por isso desligamos a correção antes de medir)
async function measure(p, where) {
  checks++;
  await p.waitForTimeout(250);
  if (process.env.LAYOUT_DEBUG) console.log('  ·', where, await p.evaluate(() => [document.documentElement.scrollHeight, innerHeight, (window.__layoutFixes || []).length].join(' ')));
  const r = await p.evaluate(() => {
    const de = document.documentElement, H = innerHeight, W = innerWidth;
    const offenders = [];
    if (de.scrollHeight > H + 1 || de.scrollWidth > W + 1)
      for (const el of document.querySelectorAll('#stage *')) {
        const rc = el.getBoundingClientRect();
        if ((rc.bottom > H + 1 || rc.right > W + 1) && ['absolute', 'fixed'].includes(getComputedStyle(el).position))
          offenders.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className).trim().split(/\s+/).slice(0, 3).join('.')}`);
      }
    const fixes = (window.__layoutFixes || []).splice(0);
    // Campos lado a lado: na mesma linha, todo campo precisa ter o mesmo topo e a mesma altura (ex.: Data × Quem visitou)
    const name = el => el.id ? '#' + el.id : el.name ? `[name=${el.name}]` : (el.closest('label')?.querySelector('.lbl, span')?.textContent || el.tagName.toLowerCase()).trim().slice(0, 30);
    const fields = [...document.querySelectorAll('#stage .inp, #modal-root .inp, #stage select, #modal-root select')]
      .filter(el => el.tagName !== 'TEXTAREA' && !['checkbox', 'radio', 'hidden', 'range', 'file'].includes(el.type) && el.offsetParent !== null)
      .map(el => ({ el, r: el.getBoundingClientRect() })).filter(x => x.r.width > 20 && x.r.height > 20 && x.r.bottom > 0 && x.r.top < innerHeight);
    const misaligned = [];
    for (let i = 0; i < fields.length; i++) for (let j = i + 1; j < fields.length; j++) {
      const a = fields[i], b = fields[j];
      const area = el => el.closest('aside, #modal-root, #main');   // compara só campos da mesma área (o menu lateral não conta)
      if (area(a.el) !== area(b.el) || a.el.closest('aside')) continue;
      const overlapY = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      const sideBySide = a.r.right <= b.r.left + 1 || b.r.right <= a.r.left + 1;
      if (!sideBySide || overlapY < Math.min(a.r.height, b.r.height) * 0.5) continue;   // não estão na mesma linha
      const dTop = Math.abs(a.r.top - b.r.top), dH = Math.abs(a.r.height - b.r.height);
      if (dTop > 1.5 || dH > 1.5) misaligned.push(`${name(a.el)} × ${name(b.el)} (topo ${dTop.toFixed(0)}px, altura ${dH.toFixed(0)}px de diferença)`);
    }
    return { h: de.scrollHeight, w: de.scrollWidth, H, W, offenders: offenders.slice(0, 5), fixes, misaligned: [...new Set(misaligned)].slice(0, 6) };
  });
  const bad = [];
  if (r.h > r.H + 1) bad.push(`página mais alta que a janela (${r.h}px > ${r.H}px): área vazia embaixo`);
  if (r.w > r.W + 1) bad.push(`página mais larga que a janela (${r.w}px > ${r.W}px): rolagem lateral`);
  for (const f of r.fixes) bad.push(`o LayoutGuard precisou prender ${f.element} em ${f.container}`);
  for (const m of r.misaligned) bad.push(`campos desalinhados na mesma linha: ${m}`);
  if (bad.length) problems.push(`${where}\n    - ${bad.join('\n    - ')}${r.offenders.length ? `\n    - elementos fora da área de rolagem: ${r.offenders.join(', ')}` : ''}`);
}

// Abre uma tela pela ação do app e verifica; depois clica em cada aba (data-action=tab) da tela
async function visit(p, label, action, id) {
  const ok = await p.evaluate(([a, i]) => {
    if (i === '@assistido') i = (typeof state !== 'undefined' && state.assistidos.find(x => x.active && !x.anonymized)?.id) || '';
    const b = document.createElement('button'); b.dataset.action = a; if (i) b.dataset.id = i;
    const main = document.getElementById('main'); if (!main) return false; main.appendChild(b); b.click(); b.remove(); return true;
  }, [action, id]);
  if (!ok) return;
  await p.waitForTimeout(700);
  await measure(p, label);
  if (action === 'visit') {   // janela (modal): mede e fecha
    await p.evaluate(() => document.querySelector('#modal-root [data-action=closeModal]')?.click()); await p.waitForTimeout(300);
    return;
  }
  const tabs = await p.$$eval('[data-action=tab]', l => l.map(x => [x.dataset.tabs, x.dataset.id, x.innerText.trim().replace(/\s+/g, ' ')]));
  for (const [g, k, t] of tabs) {
    const el = await p.$(`[data-action=tab][data-tabs="${g}"][data-id="${k}"]`);
    if (!el || !(await el.isVisible())) continue;
    await el.click().catch(() => {}); await p.waitForTimeout(250);
    await measure(p, `${label} › aba "${t}"`);
  }
  // rolar a área de conteúdo até o fim também não pode mover a página
  await p.evaluate(() => { const m = document.getElementById('main'); if (m) m.scrollTop = m.scrollHeight; });
  await measure(p, `${label} (rolado até o fim)`);
}

const SCREENS = {
  gestao: [['Painel', 'nav', 'dashboard'], ['Mapa', 'nav', 'mapa'], ['Assistidos', 'nav', 'assistidos'], ['Pendências', 'nav', 'campo'],
           ['Novo assistido', 'new'], ['Registrar visita', 'visit', '@assistido'], ['Usuários', 'users'], ['Novo usuário', 'userNew'], ['Pastorais', 'ministries'], ['Comunidades', 'communities'],
           ['Nova comunidade', 'communityNew'], ['Paróquias / diocese', 'parish'], ['Auditoria', 'audit'], ['Minha conta', 'profile']],
  agente: [['Meu painel', 'nav', 'dashboard'], ['Mapa', 'nav', 'mapa'], ['Assistidos', 'nav', 'assistidos'], ['Novo assistido', 'new'], ['Registrar visita', 'visit', '@assistido'], ['Minha conta', 'profile']],
  diocese: [['Painel da diocese', 'nav', 'dashboard'], ['Mapa', 'nav', 'mapa'], ['Paróquias / diocese', 'parish'], ['Auditoria', 'audit'], ['Minha conta', 'profile']],
  bispo: [['Painel da diocese', 'nav', 'dashboard'], ['Minha conta', 'profile']],
  operador: [['Dioceses', 'platformHome'], ['Nova diocese', 'platformNew'], ['Minha conta', 'profile']]
};

try {
  await waitServer();
  const browser = await chromium.launch();
  // conta de bispo para a verificação (criada pelo administrador no cadastro de bispos)
  {
    const ctx = await browser.newContext(); const p = await ctx.newPage();
    await login(p, 'admin.cm', '12345');
    await p.evaluate(async () => { const st = await Api.get('/structure');
      // diocese com mais de uma paróquia: liga as visões "todas as paróquias" (painel do bispo, tabela por paróquia)
      const par = await Api.post('/parishes', { cityId: st.cities[0].id, name: 'Paróquia de Verificação', matriz: { lat: -23.925, lng: -52.51 } });
      await Api.post('/communities', { parishId: par.id, name: 'Comunidade de Verificação', short: 'Verificação', type: 'comunidade', hex: '#7c3aed',
                                       path: [[-23.92, -52.515], [-23.92, -52.505], [-23.93, -52.505], [-23.93, -52.515]] }).catch(() => {});
      await Api.put('/diocese', { name: st.diocese.name, bishops: [{ name: 'Dom Verificação', role: 'diocesano', account: { username: 'dom.verifica', password: 'Bispo-Provisorio-41' } }] }); });
    await ctx.close();
  }
  const only = process.env.LAYOUT_ONLY;   // ex.: LAYOUT_ONLY=dom.verifica (um perfil só, para depurar)
  const profiles = [['admin.cm', '12345', 'diocese'], ['pe.valdecirliss', '1234', 'gestao'], ['maria', '1234', 'agente'], ['dom.verifica', 'Bispo-Provisorio-41', 'bispo'], ['operador', '12345', 'operador']];
  const viewports = [['computador', { width: 1366, height: 768 }], ['celular', { width: 390, height: 844 }]];
  for (const [vpName, viewport] of viewports) {
    for (const [user, pass, kind] of profiles.filter(x => !only || x[0] === only)) {
      const ctx = await browser.newContext({ viewport, serviceWorkers: 'block', timezoneId: 'America/Sao_Paulo' });
      await ctx.route(/tile|openstreetmap|carto|arcgis|overpass|nominatim|photon|fonts\.g/, r => r.abort());
      const p = await ctx.newPage();
      const errors = [];
      p.on('pageerror', e => errors.push(e.message));
      if (!(await login(p, user, pass))) { problems.push(`${vpName} · @${user}: não foi possível entrar`); await ctx.close(); continue; }
      await measure(p, `${vpName} · @${user} · tela inicial`);
      for (const [label, action, id] of SCREENS[kind]) await visit(p, `${vpName} · @${user} · ${label}`, action, id);
      if (errors.length) problems.push(`${vpName} · @${user}: erros de JavaScript\n    - ${[...new Set(errors)].join('\n    - ')}`);
      await ctx.close();
    }
  }
  await browser.close();
} catch (e) {
  problems.push(`a verificação parou: ${e.message}`);
} finally { stop(); }

if (problems.length) {
  console.error(`✗ Verificação de layout: ${problems.length} problema(s) em ${checks} telas verificadas\n`);
  for (const x of problems) console.error(`• ${x}`);
  console.error('\nCorrija na origem: o elemento posicionado (ex.: .sr-only, menus, marcadores) precisa estar dentro de um contêiner com position: relative;');
  console.error('campos desalinhados: rótulos com a mesma altura (sem quebrar linha) e campos com a mesma altura — no celular, empilhe os campos que não cabem lado a lado.');
  process.exit(1);
}
console.log(`✓ Verificação de layout: ${checks} telas e abas verificadas (computador e celular, 5 perfis); nenhuma página vazou para fora do app.`);

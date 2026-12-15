// Gera o mapa do estado inteiro (public/maps/estado-<UF>.json) para os mapas desenhados pelo próprio sistema
// (prévia publicada e uso sem internet): contorno do estado, limites e nomes dos municípios, rodovias principais e grandes rios.
//
// Fontes: malhas territoriais do IBGE (servicodados.ibge.gov.br) e OpenStreetMap via Overpass (© colaboradores do
// OpenStreetMap, licença ODbL). Os downloads ficam em preview/osm-cache/ (reaproveitados nas próximas execuções).
//
//   node scripts/mapa-estado.mjs            # Paraná
//   node scripts/mapa-estado.mjs --sem-rios # se o servidor do OpenStreetMap estiver sobrecarregado
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { simplify } = require('../src/basemap.js');
const MUN = require('../src/data/municipios.json').municipios;

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CACHE = path.join(ROOT, 'preview', 'osm-cache');
const UFS = { PR: { code: 41, nome: 'Paraná', bbox: [-26.75, -54.65, -22.5, -48.0],
  rios: 'Paraná|Iguaçu|Ivaí|Tibagi|Piquiri|Paranapanema|Itararé|das Cinzas|Pirapó|Ribeira|Chopim|Negro|Jordão|Laranjinha|Corumbataí|Iapó|Açungui' } };
const OVERPASS = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const uf = (process.argv.find(a => /^--uf=/.test(a)) || '--uf=PR').slice(5).toUpperCase();
const semRios = process.argv.includes('--sem-rios');
const U = UFS[uf];
if (!U) { console.error(`UF sem configuração: ${uf}`); process.exit(1); }
fs.mkdirSync(CACHE, { recursive: true });

async function cached(name, fetcher) {
  const f = path.join(CACHE, name);
  if (fs.existsSync(f) && fs.statSync(f).size > 200) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const txt = await fetcher();
  const data = JSON.parse(txt);   // só grava se for JSON válido
  fs.writeFileSync(f, txt);
  return data;
}
const get = async url => { const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} em ${url}`); return r.text(); };
async function overpass(q) {
  let last;
  for (const url of OVERPASS) for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: q }) });
      const t = await r.text();
      if (r.ok && t.startsWith('{')) return t;
      last = new Error(`${r.status} em ${url}`);
    } catch (e) { last = e; }
    await new Promise(r => setTimeout(r, 5000));
  }
  throw last;
}

const ibge = (q, extra = '') => `https://servicodados.ibge.gov.br/api/v3/malhas/estados/${U.code}?formato=application/vnd.geo%2Bjson&qualidade=${q}${extra}`;
const municipios = await cached(`estado-${uf}-municipios.json`, () => get(ibge('intermediaria', '&intrarregiao=municipio')));
const contorno = await cached(`estado-${uf}-contorno.json`, () => get(ibge('intermediaria')));
const [s, w, n, e] = U.bbox;
const rodovias = await cached(`estado-${uf}-rodovias.json`, () => overpass(
  `[out:json][timeout:300];area["ISO3166-2"="BR-${uf}"]->.a;(way["highway"~"^(motorway|trunk|primary)$"](area.a););out tags geom;`));
let rios = { elements: [] };
if (!semRios) {
  try {
    rios = await cached(`estado-${uf}-rios.json`, () => overpass(
      `[out:json][timeout:240];way["waterway"="river"]["name"~"^Rio (${U.rios})$"](${s},${w},${n},${e});out tags geom;`));
  } catch (err) { console.warn(`Rios não baixados agora (${err.message}); o mapa sai sem eles. Rode de novo mais tarde.`); }
}

// --- compacta: [lat, lng] com 4 casas (~11 m), traços simplificados conforme a escala do estado ---
const flat = (pts, eps) => simplify(pts, eps).flatMap(([la, lo]) => [+la.toFixed(4), +lo.toFixed(4)]);
const rings = g => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).flatMap(p => p).map(r => r.map(([lo, la]) => [la, lo]));
const f = [];
for (const r of rings(contorno.features[0].geometry)) f.push({ k: 'uf', c: flat(r, 0.0008) });
for (const ft of municipios.features) for (const r of rings(ft.geometry)) f.push({ k: 'muni', c: flat(r, 0.0012) });
const ROAD = { motorway: 'hwy1', trunk: 'hwy1', primary: 'hwy2' };
for (const el of rodovias.elements) {
  if (!el.geometry || el.geometry.length < 2) continue;
  const k = ROAD[el.tags?.highway]; if (!k) continue;
  const c = flat(el.geometry.map(g => [g.lat, g.lon]), 0.0006);
  if (c.length < 4) continue;
  const ref = String(el.tags.ref || '').split(';')[0].trim();
  f.push(ref ? { k, c, n: ref } : { k, c });
}
for (const el of rios.elements) {
  if (!el.geometry || el.geometry.length < 2) continue;
  f.push({ k: 'bigriver', c: flat(el.geometry.map(g => [g.lat, g.lon]), 0.0008), n: el.tags?.name });
}
const ORDER = { muni: 0, bigriver: 1, hwy2: 2, hwy1: 3, uf: 4 };
f.sort((a, b) => ORDER[a.k] - ORDER[b.k]);
const places = (MUN[uf] || []).map(([nome, lat, lng]) => [nome, +(+lat).toFixed(4), +(+lng).toFixed(4)]);
const out = { uf, nome: U.nome, estado: true, bbox: { s, w, n, e }, geradoEm: new Date().toISOString().slice(0, 10),
  fonte: 'Limites: IBGE (malhas territoriais). Rodovias e rios: © colaboradores do OpenStreetMap (ODbL).', f, places };
const dest = path.join(ROOT, 'public', 'maps', `estado-${uf}.json`);
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out));
const cnt = k => f.filter(x => x.k === k).length;
console.log(`${dest}: ${(fs.statSync(dest).size / 1024).toFixed(0)} KB · ${cnt('muni')} limites de município · ${cnt('hwy1') + cnt('hwy2')} trechos de rodovia · ${cnt('bigriver')} trechos de rio · ${places.length} nomes`);

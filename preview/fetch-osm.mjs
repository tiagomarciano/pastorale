// Baixa (uma vez) os dados do OpenStreetMap da cidade de Araruna para desenhar o mapa na prévia
// publicada no claude.ai, que não pode carregar imagens de servidores de mapa.
// Dados © colaboradores do OpenStreetMap, licença ODbL (https://www.openstreetmap.org/copyright).
// Uso: npm run preview:osm   → grava preview/osm-cache/araruna.osm e as cidades de preview/cities.json (uma consulta por cidade)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const OSM_FILE = path.join(here, 'osm-cache', 'araruna.osm');
// Cidade + capela rural de N. Sra. de Fátima (área bem abaixo do limite de 0,25 grau² da API)
export const BBOX = { s: -23.953, w: -52.570, n: -23.912, e: -52.476 };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // 1) Araruna: uma consulta à API do OpenStreetMap
  if (!fs.existsSync(OSM_FILE)) {
    const url = `https://api.openstreetmap.org/api/0.6/map?bbox=${BBOX.w},${BBOX.s},${BBOX.e},${BBOX.n}`;
    console.log('Baixando', url);
    const r = await fetch(url, { headers: { 'User-Agent': 'pastoral-saude-preview/1.0 (build de demonstração, consulta única)' } });
    if (!r.ok) { console.error('Falhou: HTTP', r.status, await r.text()); process.exit(1); }
    const xml = await r.text();
    fs.mkdirSync(path.dirname(OSM_FILE), { recursive: true });
    fs.writeFileSync(OSM_FILE, xml);
    console.log(`OK: ${(xml.length / 1024).toFixed(0)} KB → ${OSM_FILE}`);
  }
  // 2) Demais cidades (preview/cities.json): uma consulta Overpass por cidade, com pausa entre elas
  const { CITIES, cityFile, cityBbox } = await import('./basemap.mjs');
  const { createRequire } = await import('node:module');
  const { overpassQuery } = createRequire(import.meta.url)('../src/basemap.js');
  const servers = (process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter,https://maps.mail.ru/osm/tools/overpass/api/interpreter').split(',');
  for (const c of CITIES) {
    const file = cityFile(c);
    if (fs.existsSync(file)) continue;
    let ok = false;
    for (const url of servers) {
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'pastoral-saude-preview/1.0 (build de demonstração)' },
                                     body: 'data=' + encodeURIComponent(overpassQuery(cityBbox(c))) });
        if (!r.ok) { console.warn(`${c.name}: ${url} respondeu ${r.status}`); continue; }
        fs.writeFileSync(file, await r.text()); ok = true; console.log(`OK: ${c.name}/${c.uf} → ${file}`); break;
      } catch (e) { console.warn(`${c.name}: ${url} falhou (${e.message})`); }
    }
    if (!ok) console.warn(`Não foi possível baixar ${c.name}; tente de novo mais tarde.`);
    await new Promise(r => setTimeout(r, 15000));   // gentileza com os servidores públicos
  }
}

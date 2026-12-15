// Mapas embutidos na prévia: Araruna (preview/osm-cache/araruna.osm) e as cidades de preview/cities.json
// (preview/osm-cache/<cidade>-<uf>.json). Mesmo formato do mapa de cada cidade no sistema (src/basemap.js).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { fromOsmXml, fromOverpass } = require('../src/basemap.js');
const Mun = require('../src/municipios.js');
const here = path.dirname(fileURLToPath(import.meta.url));
// Araruna (mesmos valores de fetch-osm.mjs; definidos aqui para não haver importação circular entre os dois arquivos)
const OSM_FILE = path.join(here, 'osm-cache', 'araruna.osm');
const BBOX = { s: -23.953, w: -52.570, n: -23.912, e: -52.476 };
export const CITIES = JSON.parse(fs.readFileSync(path.join(here, 'cities.json'), 'utf8')).cidades;
export const cityFile = c => path.join(here, 'osm-cache', `${Mun.norm(c.name).replace(/ /g, '-')}-${c.uf.toLowerCase()}.json`);
export const cityBbox = c => { const m = Mun.find(c.name, c.uf); return { s: +(m.lat - c.dlat).toFixed(4), w: +(m.lng - c.dlng).toFixed(4), n: +(m.lat + c.dlat).toFixed(4), e: +(m.lng + c.dlng).toFixed(4) }; };

export function buildBasemap() {
  if (!fs.existsSync(OSM_FILE)) return null;
  return { ...fromOsmXml(fs.readFileSync(OSM_FILE, 'utf8'), BBOX), city: 'Araruna', uf: 'PR' };
}
/** Todos os mapas embutidos (os que já foram baixados). */
export function buildBasemaps() {
  const out = [];
  const a = buildBasemap(); if (a) out.push(a);
  for (const c of CITIES) {
    const f = cityFile(c);
    if (!fs.existsSync(f)) { console.warn(`Aviso: sem dados de ${c.name}/${c.uf} (rode npm run preview:osm).`); continue; }
    out.push({ ...fromOverpass(JSON.parse(fs.readFileSync(f, 'utf8')), cityBbox(c)), city: Mun.find(c.name, c.uf).name, uf: c.uf });
  }
  return out;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  for (const b of buildBasemaps()) console.log(b.city, b.f.length, 'traços', `${(JSON.stringify(b).length / 1024).toFixed(0)} KB`);
}

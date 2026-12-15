'use strict';
/**
 * Mapa-base vetorial para uso sem internet: ruas, rios, água, áreas verdes e bairros da área da paróquia,
 * a partir dos dados do OpenStreetMap (© colaboradores do OpenStreetMap, licença ODbL).
 * O celular desenha esses traços quando as imagens do mapa não carregam. Formato compacto:
 *   { bbox: {s,w,n,e}, f: [{ k: 'minor', c: [lat,lng,lat,lng,…], n?: 'Rua X' }] }
 */

// Douglas-Peucker (graus; ~2 m de tolerância é imperceptível nos zooms do app)
function simplify(pts, eps = 0.00002) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let idx = -1, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], dx = b[1] - a[1], dy = b[0] - a[0], len = Math.hypot(dx, dy) || 1e-12;
    const d = Math.abs(dy * (p[1] - a[1]) - dx * (p[0] - a[0])) / len;
    if (d > max) { max = d; idx = i; }
  }
  if (max <= eps) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
}

function classify(t) {
  const h = t.highway;
  if (h) {
    if (/^(motorway|trunk|primary|secondary|tertiary)(_link)?$/.test(h)) return 'major';
    if (/^(residential|unclassified|living_street|service|construction|road|pedestrian)$/.test(h)) return 'minor';
    if (/^(track|path|footway|cycleway|steps|bridleway)$/.test(h)) return 'track';
    return null;
  }
  if (t.waterway && /^(river|stream|canal|ditch|drain)$/.test(t.waterway)) return 'river';
  if (t.natural === 'water' || t.landuse === 'reservoir' || t.landuse === 'basin' || t.waterway === 'riverbank') return 'water';
  if (/^(forest|grass|meadow|recreation_ground|village_green)$/.test(t.landuse || '') || /^(wood|scrub|wetland|grassland)$/.test(t.natural || '') ||
      /^(park|pitch|garden|playground)$/.test(t.leisure || '')) return 'green';
  if (/^(residential|commercial|retail|industrial)$/.test(t.landuse || '')) return 'urban';
  if (t.railway === 'rail') return 'rail';
  return null;
}

const ORDER = { urban: 0, green: 1, water: 2, river: 3, rail: 4, track: 5, minor: 6, major: 7 };

/** Monta o mapa-base a partir de vias (tags + lista de [lat, lng]). */
function build(ways, bbox) {
  const out = { bbox, f: [] };
  for (const { tags, pts } of ways) {
    const k = classify(tags || {});
    if (!k || !pts || pts.length < 2) continue;
    const flat = simplify(pts).flatMap(([la, lo]) => [+la.toFixed(5), +lo.toFixed(5)]);
    const f = { k, c: flat };
    if (tags.name && k !== 'urban') f.n = tags.name;   // nomes de ruas, rios, praças e parques (busca de endereço sem internet)
    out.f.push(f);
  }
  out.f.sort((a, b) => ORDER[a.k] - ORDER[b.k]);   // áreas primeiro, ruas principais por cima
  return out;
}

/** Resposta JSON da Overpass API (`out tags geom`). */
const fromOverpass = (json, bbox) => build((json.elements || []).filter(e => e.type === 'way' && Array.isArray(e.geometry))
  .map(e => ({ tags: e.tags || {}, pts: e.geometry.map(g => [g.lat, g.lon]) })), bbox);

/** Arquivo .osm (XML) da API do OpenStreetMap — usado na prévia publicada. */
function fromOsmXml(xml, bbox) {
  const attrs = s => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
  const unesc = s => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const nodes = new Map();
  for (const m of xml.matchAll(/<node ([^>]*?)\/?>/g)) { const a = attrs(m[1]); if (a.lat && a.lon) nodes.set(a.id, [+a.lat, +a.lon]); }
  const ways = [];
  for (const m of xml.matchAll(/<way ([^>]*)>([\s\S]*?)<\/way>/g)) {
    const tags = {};
    for (const t of m[2].matchAll(/<tag k="([^"]*)" v="([^"]*)"\/>/g)) tags[t[1]] = unesc(t[2]);
    ways.push({ tags, pts: [...m[2].matchAll(/<nd ref="(\d+)"\/>/g)].map(r => nodes.get(r[1])).filter(Boolean) });
  }
  return build(ways, bbox);
}

/** Consulta Overpass: só os tipos de traço que o mapa desenha. */
function overpassQuery({ s, w, n, e }) {
  const b = `(${s},${w},${n},${e})`;
  return `[out:json][timeout:90];(
way["highway"]${b};
way["waterway"~"^(river|stream|canal|ditch|drain|riverbank)$"]${b};
way["natural"~"^(water|wood|scrub|wetland|grassland)$"]${b};
way["landuse"~"^(reservoir|basin|forest|grass|meadow|recreation_ground|village_green|residential|commercial|retail|industrial)$"]${b};
way["leisure"~"^(park|pitch|garden|playground)$"]${b};
way["railway"="rail"]${b};
);out tags geom;`;
}

/** Área do mapa: territórios das comunidades + matriz, com margem de ~1 km. */
function bboxFor(points, margin = 0.01) {
  const lats = points.map(p => p[0]), lngs = points.map(p => p[1]);
  const r = v => +v.toFixed(4);
  return { s: r(Math.min(...lats) - margin), w: r(Math.min(...lngs) - margin), n: r(Math.max(...lats) + margin), e: r(Math.max(...lngs) + margin) };
}
const bboxArea = b => (b.n - b.s) * (b.e - b.w);
const MAX_AREA = 0.25;   // graus² (≈ 27 × 27 km): acima disso a consulta fica pesada para os servidores públicos

module.exports = { simplify, classify, build, fromOverpass, fromOsmXml, overpassQuery, bboxFor, bboxArea, MAX_AREA };

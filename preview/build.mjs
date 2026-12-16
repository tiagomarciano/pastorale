// Gera preview/dist/pastoral-saude-preview.html: frontend + backend real rodando no navegador
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const shim = f => path.join(here, 'shims', f);
const map = { 'node:sqlite': 'sqlite.js', 'node:crypto': 'crypto.js', 'node:path': 'path.js', 'node:fs': 'fs.js', express: 'express.js' };

const r = await build({
  entryPoints: [path.join(here, 'entry.js')],
  bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2020', minify: process.env.NOMIN ? false : true,
  define: { __dirname: '"/"' },
  inject: [shim('globals.js')],
  loader: { '.wasm': 'binary' },
  external: ['fs', 'path', 'crypto'],
  plugins: [{ name: 'node-shims', setup(b) {
    b.onResolve({ filter: /^(node:(sqlite|crypto|path|fs)|express)$/ }, a => ({ path: shim(map[a.path]) }));
    // A prévia usa só o SQLite do navegador: o módulo do Postgres (servidor na Vercel) fica de fora
    b.onResolve({ filter: /^\.\/pg$/ }, () => ({ path: 'pg-stub', namespace: 'pg-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'pg-stub' }, () => ({ contents: "module.exports = { open() { throw new Error('Postgres indisponível na prévia.'); } };", loader: 'js' }));
  } }]
});
const bundle = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

let html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
// CSS do Leaflet com as imagens dele embutidas (ícone de camadas, marcador): a prévia não carrega imagens externas
const leafletDir = path.join(root, 'node_modules', 'leaflet', 'dist');
const leafletCss = fs.readFileSync(path.join(leafletDir, 'leaflet.css'), 'utf8')
  .replace(/url\((images\/[^)]+\.png)\)/g, (m, rel) => `url(data:image/png;base64,${fs.readFileSync(path.join(leafletDir, rel)).toString('base64')})`);

// Mapa-base de Araruna desenhado a partir dos dados do OpenStreetMap (baixados por preview/fetch-osm.mjs)
const { buildBasemaps } = await import('./basemap.mjs');
const basemaps = buildBasemaps();
if (!basemaps.length) console.warn('Aviso: sem dados de mapa. Rode "npm run preview:osm" e depois este build de novo.');
const basemapScript = basemaps.length ? `<script>window.__PREVIEW_BASEMAPS=${JSON.stringify(basemaps)};</script>` : '';
// Mapa do estado inteiro (scripts/mapa-estado.mjs): limites e nomes dos municípios, rodovias e grandes rios
const statemaps = fs.readdirSync(path.join(root, 'public', 'maps')).filter(f => /^estado-[A-Z]{2}\.json$/.test(f))
  .map(f => JSON.parse(fs.readFileSync(path.join(root, 'public', 'maps', f), 'utf8')));
const statemapScript = statemaps.length ? `<script>window.__PREVIEW_STATEMAPS=${JSON.stringify(statemaps).replace(/</g, '\\u003c')};</script>` : '';
const basemap = basemaps[0];
// função de substituição (não texto): o código das bibliotecas tem "$'"/"$&", que String.replace interpretaria
const rep = (a, b) => { if (!html.includes(a)) throw new Error('não encontrado: ' + a.slice(0, 60)); html = html.replace(a, () => b); };

// Documento sem <!doctype>/<html>/<head>/<body>: o visualizador de Artifacts adiciona o esqueleto
const bodyClass = /<body class="([^"]+)"/.exec(html)[1];
html = html
  .replace(/<!DOCTYPE html>\s*/i, '')
  .replace(/<html[^>]*>\s*/i, '')
  .replace(/<head>\s*/i, '')
  .replace(/<meta charset="UTF-8">\s*/i, '')
  .replace(/<meta name="viewport"[^>]*>\s*/i, '')
  .replace(/<\/head>\s*/i, '')
  .replace(/<body[^>]*>/i, `<script>document.body.className = ${JSON.stringify(bodyClass)};</script>`)
  .replace(/<\/body>\s*<\/html>\s*$/i, '');
rep('<title>Pastorale</title>', '<title>Pastorale</title>');
// A prévia roda dentro de outra página: sem app instalável nem service worker (o app checa window.__PREVIEW)
rep('<link rel="manifest" href="manifest.webmanifest">\n', '<script>window.__PREVIEW = true;</script>\n');
rep('<link rel="apple-touch-icon" href="icons/icon-192.png">\n', '');
// Bibliotecas embutidas (as mesmas de public/vendor, geradas por scripts/vendor.mjs): a prévia também não usa CDN
const vend = f => fs.readFileSync(path.join(root, 'public', 'vendor', f), 'utf8');
const inlineJs = code => `<script>${code.replace(/<\/script/gi, '<\\/script')}</script>`;
rep('<link rel="stylesheet" href="vendor/app.css">', `<style>${vend('app.css')}</style>`);
rep('<link rel="stylesheet" href="vendor/leaflet/leaflet.css">', `<style>${leafletCss}</style>`);
rep('<script src="vendor/leaflet/leaflet.js"></script>', inlineJs(vend('leaflet/leaflet.js')));
rep('<script src="vendor/lucide.min.js"></script>', inlineJs(vend('lucide.min.js')) + inlineJs(vend('qrcode.js')));
// O servidor embutido precisa estar ativo antes do app
const i = html.lastIndexOf("<script>\n'use strict';");
if (i < 0) throw new Error('script principal não encontrado');
html = html.slice(0, i) + statemapScript + basemapScript + `\n<script>${bundle}</script>\n` + html.slice(i);

fs.mkdirSync(path.join(here, 'dist'), { recursive: true });
const out = path.join(here, 'dist', 'pastoral-saude-preview.html');
fs.writeFileSync(out, html);
console.log(`${out} (${(html.length / 1024).toFixed(0)} KB, mapas: ${basemaps.map(b => `${b.city} ${b.f.length}`).join(', ') || 'nenhum'}; estado: ${statemaps.map(x => x.nome).join(', ') || 'nenhum'})`);

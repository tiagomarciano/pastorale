// Copia as bibliotecas do navegador (Leaflet e Lucide) de node_modules para public/vendor e gera o CSS (Tailwind).
// Assim o sistema não depende de CDN: tudo é servido pelo próprio servidor (e o CSP só libera o que é dele).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'public', 'vendor');
const cp = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };
const leaflet = path.join(root, 'node_modules', 'leaflet', 'dist');
cp(path.join(leaflet, 'leaflet.js'), path.join(out, 'leaflet', 'leaflet.js'));
cp(path.join(leaflet, 'leaflet.css'), path.join(out, 'leaflet', 'leaflet.css'));
for (const f of fs.readdirSync(path.join(leaflet, 'images'))) cp(path.join(leaflet, 'images', f), path.join(out, 'leaflet', 'images', f));
cp(path.join(root, 'node_modules', 'lucide', 'dist', 'umd', 'lucide.min.js'), path.join(out, 'lucide.min.js'));
cp(path.join(root, 'node_modules', 'qrcode-generator', 'qrcode.js'), path.join(out, 'qrcode.js'));   // QR code da verificação em duas etapas
execFileSync(path.join(root, 'node_modules', '.bin', 'tailwindcss'), ['-c', 'styles/tailwind.config.js', '-i', 'styles/app.css', '-o', 'public/vendor/app.css', '--minify'], { cwd: root, stdio: 'inherit' });
console.log('public/vendor atualizado:', fs.readdirSync(out).join(', '));

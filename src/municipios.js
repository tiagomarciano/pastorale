'use strict';
/**
 * Municípios do Brasil com as coordenadas do IBGE (src/data/municipios.json).
 * Serve para conferir o nome da cidade no cadastro e para o mapa abrir na cidade certa
 * sem depender de serviço de busca (funciona também na prévia e sem internet).
 */
const DATA = require('./data/municipios.json').municipios;

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const index = {};
for (const [uf, list] of Object.entries(DATA)) index[uf] = new Map(list.map(([name, lat, lng]) => [norm(name), { name, uf, lat, lng }]));

/** Município pelo nome (sem diferenciar acentos e maiúsculas) e UF; null se não existir. */
const find = (name, uf) => index[String(uf || '').toUpperCase()]?.get(norm(name)) || null;

/** Nomes da UF que começam (ou contêm) o texto — para sugerir quando o nome digitado não confere. */
function suggest(name, uf, max = 3) {
  const n = norm(name), list = DATA[String(uf || '').toUpperCase()] || [];
  if (!n) return [];
  const starts = list.filter(([x]) => norm(x).startsWith(n)), contains = list.filter(([x]) => !norm(x).startsWith(n) && norm(x).includes(n));
  const found = [...starts, ...contains].slice(0, max).map(([x]) => x);
  if (found.length) return found;
  // erro de digitação: os nomes mais parecidos (até 2 letras de diferença, ou 3 em nomes longos)
  const limit = n.length > 10 ? 3 : 2;
  return list.map(([x]) => [x, distance(n, norm(x))]).filter(([, d]) => d <= limit).sort((a, b) => a[1] - b[1]).slice(0, max).map(([x]) => x);
}
function distance(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 99;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** Lista de nomes de uma UF (para o campo com sugestões). */
const namesOf = uf => (DATA[String(uf || '').toUpperCase()] || []).map(([name]) => name);

module.exports = { find, suggest, namesOf, norm };

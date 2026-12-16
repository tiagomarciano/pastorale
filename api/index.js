'use strict';
/**
 * Função da Vercel: todo pedido (páginas e /api) passa pelo mesmo servidor Express do projeto.
 * O servidor é montado uma vez por instância e reaproveitado nos pedidos seguintes.
 */
const { boot } = require('../src/boot');

let app = null, failure = null;
module.exports = (req, res) => {
  if (!app && !failure) {
    try { app = boot({ serverless: true }).app; }
    catch (e) { failure = e; console.error('Pastorale não iniciou:', e.message); }
  }
  if (failure) { res.statusCode = 500; res.setHeader('content-type', 'text/plain; charset=utf-8'); return res.end(`O servidor não iniciou: ${failure.message}`); }
  return app(req, res);
};

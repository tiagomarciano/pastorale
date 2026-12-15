// Mini-Express: o suficiente para executar src/app.js dentro do navegador
function compile(path) {
  const keys = [];
  const re = new RegExp('^' + path.replace(/\/:(\w+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
  return { re, keys };
}
function Router() {
  const layers = [];
  const add = method => (path, ...fns) => { layers.push({ method, ...compile(path), fns }); return router; };
  const router = {
    layers,
    get: add('GET'), post: add('POST'), put: add('PUT'), patch: add('PATCH'), delete: add('DELETE'),
    use(a, ...rest) {
      if (typeof a === 'string') layers.push({ mount: a, fns: rest });
      else layers.push({ any: true, fns: [a, ...rest] });
      return router;
    },
    handle(req, res, done) {
      let i = 0, j = 0, cur = null;
      const next = err => {
        // avança pelas funções da camada atual e depois pelas próximas camadas
        while (true) {
          if (cur && j < cur.fns.length) {
            const fn = cur.fns[j++];
            const isErr = fn.length === 4;
            if (err ? !isErr : isErr) continue;
            try { if (cur.mount && fn.handle) return fn.handle(req, res, next); return err ? fn(err, req, res, next) : fn(req, res, next); }
            catch (e) { err = e; continue; }
          }
          if (i >= layers.length) return done(err);
          const L = layers[i++]; j = 0; cur = null;
          if (L.any) { cur = L; continue; }
          if (L.mount) {
            if (req.path.startsWith(L.mount)) { req.path = req.path.slice(L.mount.length) || '/'; cur = L; }
            continue;
          }
          if (L.method !== req.method) continue;
          const m = L.re.exec(req.path);
          if (!m) continue;
          req.params = Object.fromEntries(L.keys.map((k, x) => [k, decodeURIComponent(m[x + 1])]));
          cur = L;
        }
      };
      next();
    }
  };
  return router;
}
function express() { const app = Router(); app.disable = () => {}; app.set = () => {}; return app; }
express.Router = Router;
express.json = () => (req, res, next) => next();
express.static = () => (req, res, next) => next();
module.exports = express;

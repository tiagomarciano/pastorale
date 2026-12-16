'use strict';
const { boot } = require('./boot');

const PORT = Number(process.env.PORT || 3000);
const { app, db, DB_FILE, DEMO } = boot();
const server = app.listen(PORT, () => {
  console.log(`Pastorale — http://localhost:${PORT}  (banco: ${/^postgres/i.test(DB_FILE) ? 'Postgres' : DB_FILE}${DEMO ? ', modo demonstração' : ''})`);
});
const stop = () => server.close(() => { db.close(); process.exit(0); });
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

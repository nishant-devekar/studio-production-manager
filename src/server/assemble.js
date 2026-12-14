'use strict';
const { createServices } = require('./services');
const { createReports } = require('./reports');
const { createImporter } = require('./io');
const { createUsers } = require('./users');
// Wires the business rules to a database and a file store. ctx.db needs prepare, exec and transaction.
function assemble(ctx, createFiles, log, loginStore) {
  Object.assign(ctx, { reporting: null, user: null }); const services = createServices(ctx);
  // Runs a synchronous action on behalf of a person, so history records who did it.
  const as = (user, fn) => { ctx.user = user?.name ?? null; try { return fn(); } finally { ctx.user = null; } };
  return { ctx, as, users: createUsers(services, as, log, loginStore), api: services.api, internal: services.internal, reports: createReports(services), importer: createImporter(services), files: createFiles(ctx, services, log), close: () => ctx.db.close() };
}
module.exports = { assemble };

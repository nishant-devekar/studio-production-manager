'use strict';
const path = require('node:path');
const { openDatabase } = require('./db');
const { createServices } = require('./services');
const { createReports } = require('./reports');
const { createImporter } = require('./io');
const { createUsers } = require('./users');
const { createFiles, makeDirs } = require('./files');
function createBackend(root, log) {
  makeDirs(root); const ctx = { root, db: openDatabase(path.join(root, 'database', 'studio_manager.db')), reporting: null, user: null };
  const services = createServices(ctx);
  // Runs a synchronous action on behalf of a person, so history records who did it.
  const as = (user, fn) => { ctx.user = user?.name ?? null; try { return fn(); } finally { ctx.user = null; } };
  return { ctx, as, users: createUsers(services, as, log), api: services.api, internal: services.internal, reports: createReports(services), importer: createImporter(services), files: createFiles(ctx, services, log), close: () => ctx.db.close() };
}
module.exports = { createBackend };

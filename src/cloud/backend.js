'use strict';
const { assemble } = require('../server/assemble');
const { limitParallel } = require('../server/users');
const { openCloudDatabase, storedMap } = require('./db');
const { createCloudFiles } = require('./files');
// The app on Cloudflare: everything lives in one Durable Object's SQLite database.
function createCloudBackend(storage, log) {
  limitParallel(1); // each password check needs 32 MB, and Cloudflare allows 128 MB in all
  const db = openCloudDatabase(storage);
  return assemble({ root: 'Cloudflare', db, size: () => storage.sql.databaseSize }, createCloudFiles, log, { sessions: storedMap(db, 'session'), fails: storedMap(db, 'attempt') });
}
module.exports = { createCloudBackend };

'use strict';
const path = require('node:path');
const { openDatabase } = require('./db');
const { assemble } = require('./assemble');
const { createFiles, makeDirs } = require('./files');
// The app on a normal computer or server: a SQLite file and folders on disk.
function createBackend(root, log) { makeDirs(root); return assemble({ root, db: openDatabase(path.join(root, 'database', 'studio_manager.db')) }, createFiles, log); }
module.exports = { createBackend };

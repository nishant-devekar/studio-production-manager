'use strict';
const path = require('node:path');
const { AppError } = require('./money');
// Rules for attachments and backups, shared by both storage layers.
const EXT = ['pdf', 'xlsx', 'csv', 'docx', 'jpg', 'jpeg', 'png'];
const FOLDER = { project: 'projects', vendor: 'vendors', bid: 'bids', task: 'documents' };
const KEEP_AUTO = 14;
const BACKUP_RE = /^SPM-\d{8}-\d{9}-(manual|auto|safety)$/;
// Returns the extension when this file may be attached to this record.
function checkFile(I, entity, id, name) {
  if (!Object.hasOwn(FOLDER, entity)) throw new AppError('Files cannot be attached to this record.');
  I.get(`${entity}s`, id, 'Record');
  const ext = path.extname(name).slice(1).toLowerCase(); if (!EXT.includes(ext)) throw new AppError('Attach a PDF, XLSX, CSV, DOCX, JPG or PNG file.'); return ext;
}

module.exports = { EXT, FOLDER, KEEP_AUTO, BACKUP_RE, checkFile };

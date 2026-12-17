const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { EJSON } = require('mongoose').mongo.BSON;

module.exports = async function backupDocument(model, document, fields) {
  if (model.db.name !== 'CafeSyncDB' || !model.db.host) throw new Error('Chưa xác minh được database.');
  const data = document.toObject ? document.toObject() : document;
  const collection = model.collection.name;
  const directory = path.resolve(__dirname, '../../../.local-data', model.modelName.toLowerCase() + '-backups');
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, randomUUID() + '.json');
  const snapshot = {
    database: model.db.name, cluster: model.db.host, collection, document: data,
    restore: 'Read with BSON EJSON.parse. Review current document by _id and concurrent changes. Restore the following fields with $set when present in the snapshot and $unset when absent: ' + fields.join(', ')
  };
  await fs.writeFile(file, EJSON.stringify(snapshot, { relaxed: false }), { flag: 'wx' });
  const verified = EJSON.parse(await fs.readFile(file, 'utf8'));
  if (String(verified.document._id) !== String(data._id)) throw new Error('Không xác minh được bản sao dữ liệu.');
};

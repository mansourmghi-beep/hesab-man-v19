'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { indexedDB, IDBKeyRange } = require('fake-indexeddb');
const Backup = require('../src/core/backup-v21.js');

function openDb(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of Backup.STORE_NAMES) {
        db.createObjectStore(store, { keyPath: store === 'operationReceipts' ? 'operationId' : 'id', autoIncrement: store !== 'operationReceipts' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readAll(db, name) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(name).objectStore(name).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

test('backup exports every current store including stock ledger, cost layers, and idempotency receipts', async () => {
  const db = await openDb('backup-export');
  const first = db.transaction('products', 'readwrite');
  first.objectStore('products').put({ id: 1, name: 'Widget', stock: 7 });
  await new Promise(resolve => { first.oncomplete = resolve; });
  const tx = db.transaction(['stockMovements', 'inventoryCostLayers', 'operationReceipts'], 'readwrite');
  tx.objectStore('stockMovements').put({ id: 2, productId: 1, delta: 7 });
  tx.objectStore('inventoryCostLayers').put({ id:'opening:1', productId:1, unitCost:10, initialQty:7, remainingQty:7 });
  tx.objectStore('operationReceipts').put({ operationId: 'op-1', result: 'ok' });
  await new Promise(resolve => { tx.oncomplete = resolve; });
  const backup = await Backup.exportBackup(db);
  assert.equal(backup.schemaVersion, 3);
  assert.equal(backup.databaseVersion, 7);
  assert.ok(Array.isArray(backup.stores.syncQueue));
  assert.deepEqual(Object.keys(backup.stores).sort(), [...Backup.STORE_NAMES].sort());
  assert.equal(backup.stores.stockMovements.length, 1);
  assert.equal(backup.stores.inventoryCostLayers.length, 1);
  assert.equal(backup.stores.operationReceipts[0].operationId, 'op-1');
  db.close();
});

test('restore replaces all stores atomically and importing the same backup twice does not duplicate rows', async () => {
  const db = await openDb('backup-restore');
  let tx = db.transaction(['products', 'parties'], 'readwrite');
  tx.objectStore('products').put({ id: 99, name: 'Old', stock: 1 });
  tx.objectStore('parties').put({ id: 9, name: 'Old party' });
  await new Promise(resolve => { tx.oncomplete = resolve; });
  const backup = {
    schemaVersion: 2,
    stores: Object.fromEntries(Backup.STORE_NAMES.map(name => [name, []]))
  };
  backup.stores.products = [{ id: 1, name: 'New', stock: 4 }];
  backup.stores.stockMovements = [{ id: 1, productId: 1, delta: 4 }];
  backup.stores.operationReceipts = [{ operationId: 'receipt-1' }];
  await Backup.restoreBackupAtomic(db, backup);
  await Backup.restoreBackupAtomic(db, backup);
  assert.deepEqual(await readAll(db, 'products'), [{ id: 1, name: 'New', stock: 4 }]);
  assert.deepEqual(await readAll(db, 'parties'), []);
  assert.equal((await readAll(db, 'stockMovements')).length, 1);
  assert.equal((await readAll(db, 'operationReceipts')).length, 1);
  db.close();
});

test('invalid or duplicate-key backup is rejected before any existing data is changed', async () => {
  const db = await openDb('backup-invalid');
  const tx = db.transaction('products', 'readwrite');
  tx.objectStore('products').put({ id: 77, name: 'Keep me', stock: 3 });
  await new Promise(resolve => { tx.oncomplete = resolve; });
  const malformed = { schemaVersion: 2, stores: Object.fromEntries(Backup.STORE_NAMES.map(name => [name, []])) };
  malformed.stores.products = [{ id: 1 }, { id: 1 }];
  await assert.rejects(Backup.restoreBackupAtomic(db, malformed), /Duplicate key/);
  assert.deepEqual(await readAll(db, 'products'), [{ id: 77, name: 'Keep me', stock: 3 }]);
  const missingStore = { schemaVersion: 2, stores: { products: [] } };
  await assert.rejects(Backup.restoreBackupAtomic(db, missingStore), /Missing or invalid store/);
  assert.deepEqual(await readAll(db, 'products'), [{ id: 77, name: 'Keep me', stock: 3 }]);
  db.close();
});

test('legacy version-1 backup preserves stock as a documented opening ledger entry', async () => {
  const legacy = Backup.validateBackup({ version: 1, exportedAt: '2026-01-01T00:00:00.000Z', products: [{ id: 4, stock: 12 }] });
  assert.equal(legacy.stores.stockMovements.length, 1);
  assert.equal(legacy.stores.stockMovements[0].movementType, 'opening');
  assert.equal(legacy.stores.stockMovements[0].id, 1);
  assert.equal(legacy.stores.stockMovements[0].delta, 12);
});

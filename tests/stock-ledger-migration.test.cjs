'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');
const { upgradeStockLedgerV5 } = require('../src/core/stock-ledger-migration.js');

function openLegacyV4(name, products) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 4);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of ['products', 'parties', 'invoices', 'checks', 'staffNotes', 'paymentDocuments', 'staffPersonalExpenses', 'storeExpenses']) {
        db.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
      }
      const store = request.transaction.objectStore('products');
      for (const product of products) store.put(product);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function readAll(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openV5(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 5);
    request.onupgradeneeded = event => {
      upgradeStockLedgerV5(request.result, request.transaction, event.oldVersion);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

test('v4 to v5 preserves legacy stores and product records, and records opening stock once', async () => {
  const db = await openLegacyV4('migration-preserves-v4', [
    { id: 1, name: 'Bracelet', stock: 12 },
    { id: 2, name: 'Ring', stock: 0 },
    { id: 3, name: 'Necklace', stock: -2 }
  ]);
  db.close();

  const upgraded = await openV5('migration-preserves-v4');
  assert.equal(upgraded.version, 5);
  for (const store of ['products', 'parties', 'invoices', 'checks', 'staffNotes', 'paymentDocuments', 'staffPersonalExpenses', 'storeExpenses', 'stockMovements', 'operationReceipts']) {
    assert.ok(upgraded.objectStoreNames.contains(store), 'missing store ' + store);
  }
  assert.deepEqual(await readAll(upgraded, 'products'), [
    { id: 1, name: 'Bracelet', stock: 12 },
    { id: 2, name: 'Ring', stock: 0 },
    { id: 3, name: 'Necklace', stock: -2 }
  ]);
  const movements = await readAll(upgraded, 'stockMovements');
  assert.equal(movements.length, 2);
  assert.deepEqual(movements.map(x => [x.productId, x.delta, x.movementType, x.source]), [
    [1, 12, 'opening', 'migration-v4-to-v5'],
    [3, -2, 'opening', 'migration-v4-to-v5']
  ]);
  assert.equal(movements[0].operationId, 'migration-v5-opening-1');
  upgraded.close();
});

test('fresh v5 database creates the ledger stores without requiring legacy products', async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('migration-fresh-v5', 5);
    request.onupgradeneeded = event => {
      const database = request.result;
      for (const name of ['products', 'parties', 'invoices', 'checks', 'staffNotes', 'paymentDocuments', 'staffPersonalExpenses', 'storeExpenses']) {
        database.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
      }
      upgradeStockLedgerV5(database, request.transaction, event.oldVersion);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  assert.ok(db.objectStoreNames.contains('stockMovements'));
  assert.ok(db.objectStoreNames.contains('operationReceipts'));
  assert.equal((await readAll(db, 'stockMovements')).length, 0);
  db.close();
});

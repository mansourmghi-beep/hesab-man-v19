'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');
const { commitProductV21 } = require('../src/core/product-commit-v21.js');

function openDb(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 6);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('products', { keyPath: 'id', autoIncrement: true });
      request.result.createObjectStore('stockMovements', { keyPath: 'id', autoIncrement: true });
      request.result.createObjectStore('operationReceipts', { keyPath: 'operationId' });
      const queue = request.result.createObjectStore('syncQueue', { keyPath: 'id', autoIncrement: true });
      queue.createIndex('byOperationId', 'operationId', { unique: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function getAll(db, store) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

test('creating a product records its opening stock atomically', async () => {
  const db = await openDb('v21-product-create-opening');
  const result = await commitProductV21(db, { name: 'Bracelet', stock: 8, buyPrice: 100 }, null, 'product-create-1');
  const products = await getAll(db, 'products');
  const movements = await getAll(db, 'stockMovements');
  const queue = await getAll(db, 'syncQueue');
  assert.equal(products.length, 1);
  assert.equal(products[0].id, result.productId);
  assert.equal(products[0].stock, 8);
  assert.equal(movements.length, 1);
  assert.equal(movements[0].movementType, 'opening');
  assert.equal(movements[0].delta, 8);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].operationType, 'product-create');
  assert.equal(queue[0].entityId, String(result.productId));
  assert.equal(queue[0].payload.stock, 8);
  assert.equal(queue[0].baseRevision, 0);
  assert.equal(queue[0].localRevision, 1);
  db.close();
});

test('editing product stock writes only the difference as a manual adjustment', async () => {
  const db = await openDb('v21-product-edit-stock');
  const created = await commitProductV21(db, { name: 'Ring', stock: 10 }, null, 'product-create');
  await commitProductV21(db, { name: 'Ring', stock: 13, buyPrice: 20 }, created.productId, 'product-adjust');
  const products = await getAll(db, 'products');
  const movements = await getAll(db, 'stockMovements');
  assert.equal(products[0].stock, 13);
  assert.equal(movements.length, 2);
  assert.equal(movements[1].movementType, 'manual-adjustment');
  assert.equal(movements[1].delta, 3);
  const queue = await getAll(db, 'syncQueue');
  assert.equal(queue.length, 2);
  assert.equal(queue[1].operationType, 'product-update');
  assert.equal(queue[1].baseRevision, 1);
  assert.equal(queue[1].localRevision, 2);
  assert.equal(products[0].syncRevision, 2);
  db.close();
});

test('repeating a product save operation does not create duplicate opening stock', async () => {
  const db = await openDb('v21-product-idempotent');
  const data = { name: 'Necklace', stock: 5 };
  const first = await commitProductV21(db, data, null, 'same-product-op');
  const second = await commitProductV21(db, data, null, 'same-product-op');
  assert.equal(second.productId, first.productId);
  assert.equal(second.duplicate, true);
  assert.equal((await getAll(db, 'products')).length, 1);
  assert.equal((await getAll(db, 'stockMovements')).length, 1);
  assert.equal((await getAll(db, 'syncQueue')).length, 1);
  db.close();
});

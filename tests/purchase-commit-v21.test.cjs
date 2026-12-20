'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');
const { commitPurchaseV21 } = require('../src/core/purchase-commit-v21.js');

function openDb(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 6);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('products', { keyPath: 'id', autoIncrement: true });
      db.createObjectStore('invoices', { keyPath: 'id', autoIncrement: true });
      db.createObjectStore('stockMovements', { keyPath: 'id', autoIncrement: true });
      db.createObjectStore('operationReceipts', { keyPath: 'operationId' });
      db.createObjectStore('paymentDocuments', { keyPath: 'id', autoIncrement: true });
      const queue = db.createObjectStore('syncQueue', { keyPath: 'id', autoIncrement: true });
      queue.createIndex('byOperationId', 'operationId', { unique: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function seed(db, store, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('seed aborted'));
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

test('v21 purchase commits invoice, product balances, ledger movements and payment docs atomically', async () => {
  const db = await openDb('v21-purchase-success');
  await seed(db, 'products', { id: 1, name: 'Bracelet', stock: 10 });
  await seed(db, 'products', { id: 2, name: 'Ring', stock: 4 });
  const result = await commitPurchaseV21(db, {
    type: 'purchase', partyId: 7, partyName: 'Supplier', total: 250, paidAmount: 100,
    date: '1405/09/29', items: [{ productId: 1, qty: 2 }, { productId: 2, qty: 3 }]
  }, [{ amount: 100, method: 'cash', date: '1405/09/29' }], 'purchase-v21-1');

  assert.equal(result.duplicate, false);
  assert.ok(result.invoiceId);
  assert.deepEqual((await getAll(db, 'products')).map(p => p.stock), [12, 7]);
  const invoices = await getAll(db, 'invoices');
  assert.equal(invoices.length, 1);
  assert.equal(invoices[0].id, result.invoiceId);
  const movements = await getAll(db, 'stockMovements');
  assert.equal(movements.length, 2);
  assert.deepEqual(movements.map(m => m.delta), [2, 3]);
  const docs = await getAll(db, 'paymentDocuments');
  assert.equal(docs.length, 1);
  assert.equal(docs[0].invoiceId, result.invoiceId);
  assert.equal(docs[0].partyId, 7);
  const receipts = await getAll(db, 'operationReceipts');
  assert.equal(receipts.length, 1);
  const queue = await getAll(db, 'syncQueue');
  assert.equal(queue.length, 1);
  assert.equal(queue[0].operationType, 'purchase');
  assert.equal(queue[0].entityId, String(result.invoiceId));
  assert.equal(queue[0].payload.type, 'purchase');
  assert.equal(queue[0].baseRevision, 0);
  assert.equal(queue[0].localRevision, 1);
  db.close();
});

test('missing product aborts purchase without partial invoice, stock, movement or payment writes', async () => {
  const db = await openDb('v21-purchase-missing-product');
  await seed(db, 'products', { id: 1, name: 'Bracelet', stock: 10 });
  await assert.rejects(commitPurchaseV21(db, {
    type: 'purchase', total: 100, items: [{ productId: 1, qty: 2 }, { productId: 99, qty: 1 }]
  }, [{ amount: 100, method: 'cash' }], 'purchase-v21-missing'));
  assert.equal((await getAll(db, 'products'))[0].stock, 10);
  assert.equal((await getAll(db, 'invoices')).length, 0);
  assert.equal((await getAll(db, 'stockMovements')).length, 0);
  assert.equal((await getAll(db, 'paymentDocuments')).length, 0);
  assert.equal((await getAll(db, 'operationReceipts')).length, 0);
  assert.equal((await getAll(db, 'syncQueue')).length, 0);
  db.close();
});

test('repeating the same purchase operation does not duplicate stock or invoice', async () => {
  const db = await openDb('v21-purchase-idempotent');
  await seed(db, 'products', { id: 1, name: 'Bracelet', stock: 10 });
  const invoice = { type: 'purchase', total: 100, items: [{ productId: 1, qty: 2 }] };
  const first = await commitPurchaseV21(db, invoice, [], 'purchase-v21-duplicate');
  const second = await commitPurchaseV21(db, invoice, [], 'purchase-v21-duplicate');
  assert.equal(second.invoiceId, first.invoiceId);
  assert.equal(second.duplicate, true);
  assert.equal((await getAll(db, 'products'))[0].stock, 12);
  assert.equal((await getAll(db, 'invoices')).length, 1);
  assert.equal((await getAll(db, 'stockMovements')).length, 1);
  assert.equal((await getAll(db, 'syncQueue')).length, 1);
  db.close();
});

test('invalid purchase quantity is rejected before opening a write transaction', async () => {
  const db = await openDb('v21-purchase-invalid-qty');
  await assert.rejects(commitPurchaseV21(db, {
    type: 'purchase', total: 10, items: [{ productId: 1, qty: 0 }]
  }, [], 'purchase-v21-invalid'));
  assert.equal((await getAll(db, 'invoices')).length, 0);
  db.close();
});

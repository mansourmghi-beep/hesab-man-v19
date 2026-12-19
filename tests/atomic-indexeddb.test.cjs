'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');
const { runAtomic } = require('../src/core/atomic-indexeddb.js');

function openDb(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('products', { keyPath: 'id' });
      request.result.createObjectStore('invoices', { keyPath: 'id' });
      request.result.createObjectStore('movements', { keyPath: 'id' });
      request.result.createObjectStore('receipts', { keyPath: 'operationId' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function get(db, store, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

test('commits writes across stores as one transaction', async () => {
  const db = await openDb('atomic-commit');
  await runAtomic(db, ['products', 'invoices', 'movements'], stores => {
    stores.products.put({ id: 'p1', stock: 7 });
    stores.invoices.add({ id: 'i1', total: 120 });
    stores.movements.add({ id: 'm1', delta: -3 });
  });
  assert.equal((await get(db, 'products', 'p1')).stock, 7);
  assert.equal((await get(db, 'invoices', 'i1')).total, 120);
  assert.equal((await get(db, 'movements', 'm1')).delta, -3);
  db.close();
});

test('a request failure rolls back writes in every participating store', async () => {
  const db = await openDb('atomic-rollback');
  await assert.rejects(runAtomic(db, ['products', 'invoices'], stores => {
    stores.products.put({ id: 'p1', stock: 4 });
    // ConstraintError: duplicate primary key aborts the transaction.
    stores.invoices.add({ id: 'same' });
    stores.invoices.add({ id: 'same' });
  }));
  assert.equal(await get(db, 'products', 'p1'), undefined);
  assert.equal(await get(db, 'invoices', 'same'), undefined);
  db.close();
});

test('rejects async work rather than risking auto-commit races', async () => {
  const db = await openDb('atomic-async-guard');
  await assert.rejects(runAtomic(db, ['products'], async stores => {
    stores.products.put({ id: 'p1', stock: 1 });
  }), /must not return a Promise/);
  assert.equal(await get(db, 'products', 'p1'), undefined);
  db.close();
});

test('a synchronous application exception aborts all queued writes', async () => {
  const db = await openDb('atomic-sync-throw');
  await assert.rejects(runAtomic(db, ['products', 'invoices'], stores => {
    stores.products.put({ id: 'p1', stock: 9 });
    throw new Error('validation failed');
  }), /validation failed/);
  assert.equal(await get(db, 'products', 'p1'), undefined);
  assert.equal(await get(db, 'invoices', 'anything'), undefined);
  db.close();
});

test('dependent read-modify-write queued from request success commits atomically', async () => {
  const db = await openDb('atomic-read-modify-write');
  await new Promise((resolve, reject) => {
    const tx = db.transaction('products', 'readwrite');
    tx.objectStore('products').put({ id: 'p1', stock: 10 });
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('seed aborted'));
  });

  await runAtomic(db, ['products'], stores => {
    const request = stores.products.get('p1');
    request.onsuccess = () => {
      const product = request.result;
      product.stock -= 3;
      stores.products.put(product);
    };
  });

  assert.equal((await get(db, 'products', 'p1')).stock, 7);
  db.close();
});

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
      request.result.createObjectStore('invoices', { keyPath: 'id', autoIncrement: true });
      request.result.createObjectStore('movements', { keyPath: 'id', autoIncrement: true });
      request.result.createObjectStore('receipts', { keyPath: 'operationId' });
      request.result.createObjectStore('paymentDocuments', { keyPath: 'id', autoIncrement: true });
      request.result.createObjectStore('checks', { keyPath: 'id', autoIncrement: true });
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

const { commitSalePrototype } = require('../src/core/commit-sale-prototype.js');

function seed(db, store, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('seed aborted'));
  });
}

test('sale prototype commits invoice, stock and movements together', async () => {
  const db = await openDb('sale-prototype-commit');
  await seed(db, 'products', { id: 'p1', stock: 10 });
  await seed(db, 'products', { id: 'p2', stock: 8 });

  const result = await commitSalePrototype(db, {
    items: [{ productId: 'p1', qty: 2 }, { productId: 'p2', qty: 3 }]
  }, 'op-sale-1');

  assert.ok(result.invoiceId);
  assert.equal((await get(db, 'products', 'p1')).stock, 8);
  assert.equal((await get(db, 'products', 'p2')).stock, 5);
  assert.equal((await get(db, 'invoices', result.invoiceId)).operationId, 'op-sale-1');
  const movementCount = await new Promise((resolve, reject) => {
    const tx = db.transaction('movements', 'readonly');
    const req = tx.objectStore('movements').count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(movementCount, 2);
  db.close();
});

test('sale prototype rejects insufficient stock without partial invoice or movement', async () => {
  const db = await openDb('sale-prototype-no-stock');
  await seed(db, 'products', { id: 'p1', stock: 1 });
  await seed(db, 'products', { id: 'p2', stock: 8 });

  await assert.rejects(commitSalePrototype(db, {
    items: [{ productId: 'p1', qty: 2 }, { productId: 'p2', qty: 3 }]
  }, 'op-sale-no-stock'));

  assert.equal((await get(db, 'products', 'p1')).stock, 1);
  assert.equal((await get(db, 'products', 'p2')).stock, 8);
  assert.equal(await get(db, 'invoices', 1), undefined);
  const movementCount = await new Promise((resolve, reject) => {
    const tx = db.transaction('movements', 'readonly');
    const req = tx.objectStore('movements').count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(movementCount, 0);
  db.close();
});

test('same sale operation ID is idempotent', async () => {
  const db = await openDb('sale-prototype-idempotent');
  await seed(db, 'products', { id: 'p1', stock: 10 });
  const invoice = { items: [{ productId: 'p1', qty: 2 }] };

  const first = await commitSalePrototype(db, invoice, 'op-sale-duplicate');
  const second = await commitSalePrototype(db, invoice, 'op-sale-duplicate');

  assert.equal(second.invoiceId, first.invoiceId);
  assert.equal((await get(db, 'products', 'p1')).stock, 8);
  const invoiceCount = await new Promise((resolve, reject) => {
    const tx = db.transaction('invoices', 'readonly');
    const req = tx.objectStore('invoices').count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(invoiceCount, 1);
  db.close();
});


test('sale prototype aggregates duplicate product lines before stock validation', async () => {
  const db = await openDb('sale-prototype-duplicate-lines');
  await seed(db, 'products', { id: 'p1', stock: 5 });

  await commitSalePrototype(db, {
    items: [{ productId: 'p1', qty: 2 }, { productId: 'p1', qty: 3 }]
  }, 'op-sale-duplicate-lines');

  assert.equal((await get(db, 'products', 'p1')).stock, 0);
  const movementCount = await new Promise((resolve, reject) => {
    const tx = db.transaction('movements', 'readonly');
    const req = tx.objectStore('movements').count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(movementCount, 1);
  db.close();
});

test('sale prototype rejects a missing product without partial writes', async () => {
  const db = await openDb('sale-prototype-missing-product');
  await seed(db, 'products', { id: 'p1', stock: 10 });

  await assert.rejects(commitSalePrototype(db, {
    items: [{ productId: 'p1', qty: 2 }, { productId: 'missing', qty: 1 }]
  }, 'op-sale-missing-product'));

  assert.equal((await get(db, 'products', 'p1')).stock, 10);
  assert.equal(await get(db, 'invoices', 1), undefined);
  const movementCount = await new Promise((resolve, reject) => {
    const tx = db.transaction('movements', 'readonly');
    const req = tx.objectStore('movements').count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(movementCount, 0);
  db.close();
});


const { commitPurchasePrototype } = require('../src/core/commit-purchase-prototype.js');

test('purchase prototype commits invoice, stock increases and movements together', async () => {
  const db = await openDb('purchase-prototype-commit');
  await seed(db, 'products', { id: 'p1', stock: 10 });
  await seed(db, 'products', { id: 'p2', stock: 8 });

  const result = await commitPurchasePrototype(db, {
    items: [{ productId: 'p1', qty: 2 }, { productId: 'p2', qty: 3 }]
  }, 'op-purchase-1');

  assert.ok(result.invoiceId);
  assert.equal((await get(db, 'products', 'p1')).stock, 12);
  assert.equal((await get(db, 'products', 'p2')).stock, 11);
  assert.equal((await get(db, 'invoices', result.invoiceId)).type, 'purchase');
  const movementCount = await new Promise((resolve, reject) => {
    const tx = db.transaction('movements', 'readonly');
    const req = tx.objectStore('movements').count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(movementCount, 2);
  db.close();
});

test('purchase prototype rejects missing product without partial writes', async () => {
  const db = await openDb('purchase-prototype-missing-product');
  await seed(db, 'products', { id: 'p1', stock: 10 });

  await assert.rejects(commitPurchasePrototype(db, {
    items: [{ productId: 'p1', qty: 2 }, { productId: 'missing', qty: 1 }]
  }, 'op-purchase-missing'));

  assert.equal((await get(db, 'products', 'p1')).stock, 10);
  assert.equal(await get(db, 'invoices', 1), undefined);
  const movementCount = await new Promise((resolve, reject) => {
    const tx = db.transaction('movements', 'readonly');
    const req = tx.objectStore('movements').count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(movementCount, 0);
  db.close();
});

test('same purchase operation ID does not increase stock twice', async () => {
  const db = await openDb('purchase-prototype-idempotent');
  await seed(db, 'products', { id: 'p1', stock: 10 });
  const invoice = { items: [{ productId: 'p1', qty: 4 }] };

  const first = await commitPurchasePrototype(db, invoice, 'op-purchase-duplicate');
  const second = await commitPurchasePrototype(db, invoice, 'op-purchase-duplicate');

  assert.equal(second.invoiceId, first.invoiceId);
  assert.equal((await get(db, 'products', 'p1')).stock, 14);
  const invoiceCount = await new Promise((resolve, reject) => {
    const tx = db.transaction('invoices', 'readonly');
    const req = tx.objectStore('invoices').count();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.equal(invoiceCount, 1);
  db.close();
});


const { commitReturnPrototype } = require('../src/core/commit-return-prototype.js');

test('sale return links to original sale and increases stock atomically', async () => {
  const db = await openDb('return-sale-commit');
  await seed(db, 'products', { id: 'p1', stock: 3 });
  await seed(db, 'invoices', { id: 1, type: 'sale', items: [{ productId: 'p1', qty: 5 }] });

  const result = await commitReturnPrototype(db, {
    originalInvoiceId: 1, items: [{ productId: 'p1', qty: 2 }]
  }, 'op-sale-return-1', 'sale');

  assert.ok(result.invoiceId);
  assert.equal((await get(db, 'products', 'p1')).stock, 5);
  assert.equal((await get(db, 'invoices', result.invoiceId)).originalInvoiceId, 1);
  db.close();
});

test('purchase return links to original purchase and decreases stock atomically', async () => {
  const db = await openDb('return-purchase-commit');
  await seed(db, 'products', { id: 'p1', stock: 9 });
  await seed(db, 'invoices', { id: 1, type: 'purchase', items: [{ productId: 'p1', qty: 5 }] });

  await commitReturnPrototype(db, {
    originalInvoiceId: 1, items: [{ productId: 'p1', qty: 2 }]
  }, 'op-purchase-return-1', 'purchase');

  assert.equal((await get(db, 'products', 'p1')).stock, 7);
  db.close();
});

test('return prototype prevents cumulative returns above original quantity', async () => {
  const db = await openDb('return-over-original');
  await seed(db, 'products', { id: 'p1', stock: 7 });
  await seed(db, 'invoices', { id: 1, type: 'sale', items: [{ productId: 'p1', qty: 5 }] });
  await commitReturnPrototype(db, {
    originalInvoiceId: 1, items: [{ productId: 'p1', qty: 3 }]
  }, 'op-return-first', 'sale');

  await assert.rejects(commitReturnPrototype(db, {
    originalInvoiceId: 1, items: [{ productId: 'p1', qty: 3 }]
  }, 'op-return-over', 'sale'));

  assert.equal((await get(db, 'products', 'p1')).stock, 10);
  assert.equal(await get(db, 'invoices', 3), undefined);
  db.close();
});

test('purchase return rejects insufficient current stock without partial writes', async () => {
  const db = await openDb('return-purchase-insufficient-stock');
  await seed(db, 'products', { id: 'p1', stock: 1 });
  await seed(db, 'invoices', { id: 1, type: 'purchase', items: [{ productId: 'p1', qty: 4 }] });

  await assert.rejects(commitReturnPrototype(db, {
    originalInvoiceId: 1, items: [{ productId: 'p1', qty: 2 }]
  }, 'op-purchase-return-no-stock', 'purchase'));

  assert.equal((await get(db, 'products', 'p1')).stock, 1);
  assert.equal(await get(db, 'invoices', 2), undefined);
  db.close();
});


const { editInvoicePrototype, voidInvoicePrototype } = require('../src/core/invoice-lifecycle-prototype.js');

test('editing a sale applies only the quantity difference atomically', async () => {
  const db = await openDb('invoice-edit-sale');
  await seed(db, 'products', { id: 'p1', stock: 8 });
  await seed(db, 'invoices', { id: 1, type: 'sale', items: [{ productId: 'p1', qty: 2 }] });

  await editInvoicePrototype(db, 1, { items: [{ productId: 'p1', qty: 5 }] }, 'op-edit-sale');
  assert.equal((await get(db, 'products', 'p1')).stock, 5);
  assert.equal((await get(db, 'invoices', 1)).items[0].qty, 5);
  db.close();
});

test('failed invoice edit leaves invoice and stock unchanged', async () => {
  const db = await openDb('invoice-edit-rollback');
  await seed(db, 'products', { id: 'p1', stock: 1 });
  await seed(db, 'invoices', { id: 1, type: 'sale', items: [{ productId: 'p1', qty: 1 }] });

  await assert.rejects(editInvoicePrototype(db, 1, {
    items: [{ productId: 'p1', qty: 3 }]
  }, 'op-edit-fail'));

  assert.equal((await get(db, 'products', 'p1')).stock, 1);
  assert.equal((await get(db, 'invoices', 1)).items[0].qty, 1);
  db.close();
});

test('voiding a purchase preserves invoice history and writes reversing movement', async () => {
  const db = await openDb('invoice-void-purchase');
  await seed(db, 'products', { id: 'p1', stock: 7 });
  await seed(db, 'invoices', { id: 1, type: 'purchase', items: [{ productId: 'p1', qty: 4 }] });

  await voidInvoicePrototype(db, 1, 'op-void-purchase');
  assert.equal((await get(db, 'products', 'p1')).stock, 3);
  assert.equal((await get(db, 'invoices', 1)).voided, true);
  const movement = await get(db, 'movements', 1);
  assert.equal(movement.delta, -4);
  db.close();
});

test('voiding an invoice twice is rejected and does not reverse stock twice', async () => {
  const db = await openDb('invoice-void-twice');
  await seed(db, 'products', { id: 'p1', stock: 8 });
  await seed(db, 'invoices', { id: 1, type: 'sale', items: [{ productId: 'p1', qty: 2 }] });

  await voidInvoicePrototype(db, 1, 'op-void-first');
  await assert.rejects(voidInvoicePrototype(db, 1, 'op-void-second'));
  assert.equal((await get(db, 'products', 'p1')).stock, 10);
  db.close();
});


const { setCheckStatusAtomic, editPaymentAtomic, voidPaymentAtomic } = require('../src/core/financial-ledger-prototype.js');

test('pending check is not counted; passing it settles invoice atomically', async () => {
  const db = await openDb('financial-check-pass');
  await seed(db, 'invoices', { id: 1, total: 100, paidAmount: 0 });
  await seed(db, 'paymentDocuments', { id: 1, invoiceId: 1, amount: 100, checkId: 1, checkStatus: 'pending' });
  await seed(db, 'checks', { id: 1, paymentDocumentId: 1, status: 'pending' });

  await setCheckStatusAtomic(db, 1, 'passed', '1405/09/29', 'op-check-pass');
  assert.equal((await get(db, 'paymentDocuments', 1)).checkStatus, 'passed');
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 100);
  assert.equal((await get(db, 'invoices', 1)).settled, true);
  db.close();
});

test('returning a passed check reverses invoice settlement exactly once', async () => {
  const db = await openDb('financial-check-return');
  await seed(db, 'invoices', { id: 1, total: 100, paidAmount: 100, settled: true });
  await seed(db, 'paymentDocuments', { id: 1, invoiceId: 1, amount: 100, checkId: 1, checkStatus: 'passed' });
  await seed(db, 'checks', { id: 1, paymentDocumentId: 1, status: 'passed' });

  await setCheckStatusAtomic(db, 1, 'returned', '1405/09/29', 'op-check-return');
  await setCheckStatusAtomic(db, 1, 'returned', '1405/09/29', 'op-check-return');
  assert.equal((await get(db, 'paymentDocuments', 1)).checkStatus, 'returned');
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 0);
  assert.equal((await get(db, 'invoices', 1)).settled, false);
  db.close();
});

test('editing a payment above invoice total rolls back document and invoice', async () => {
  const db = await openDb('financial-payment-overpay');
  await seed(db, 'invoices', { id: 1, total: 100, paidAmount: 40 });
  await seed(db, 'paymentDocuments', { id: 1, invoiceId: 1, amount: 40 });

  await assert.rejects(editPaymentAtomic(db, 1, { amount: 120 }, 'op-payment-overpay'));
  assert.equal((await get(db, 'paymentDocuments', 1)).amount, 40);
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 40);
  db.close();
});

test('editing payment recomputes invoice while preserving other cash payment', async () => {
  const db = await openDb('financial-payment-edit');
  await seed(db, 'invoices', { id: 1, total: 100, paidAmount: 70 });
  await seed(db, 'paymentDocuments', { id: 1, invoiceId: 1, amount: 40, method: 'cash' });
  await seed(db, 'paymentDocuments', { id: 2, invoiceId: 1, amount: 30, method: 'check', checkId: 2, checkStatus: 'passed' });

  await editPaymentAtomic(db, 1, { amount: 50 }, 'op-payment-edit');
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 80);
  assert.equal((await get(db, 'invoices', 1)).balance, 20);
  db.close();
});

test('voiding payment preserves document history and reopens invoice balance', async () => {
  const db = await openDb('financial-payment-void');
  await seed(db, 'invoices', { id: 1, total: 100, paidAmount: 60 });
  await seed(db, 'paymentDocuments', { id: 1, invoiceId: 1, amount: 60 });

  await voidPaymentAtomic(db, 1, 'op-payment-void');
  const doc = await get(db, 'paymentDocuments', 1);
  assert.equal(doc.voided, true);
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 0);
  assert.equal((await get(db, 'invoices', 1)).balance, 100);
  db.close();
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');

const { editPaymentAtomic, voidPaymentAtomic } = require('../src/core/financial-ledger-prototype.js');
const { setCheckStatusAtomic, recognized } = require('../src/core/financial-ledger-v21.js');

function openDb(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('checks', { keyPath: 'id' });
      req.result.createObjectStore('paymentDocuments', { keyPath: 'id' });
      req.result.createObjectStore('invoices', { keyPath: 'id' });
      req.result.createObjectStore('operationReceipts', { keyPath: 'operationId' });
      req.result.createObjectStore('receipts', { keyPath: 'operationId' });
      const queue = req.result.createObjectStore('syncQueue', { keyPath: 'id', autoIncrement: true });
      queue.createIndex('byOperationId', 'operationId', { unique: true });
      queue.createIndex('byStatus', 'status');
      queue.createIndex('byCreatedAt', 'createdAt');
      queue.createIndex('byEntity', 'entityKey');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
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

function get(db, store, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function setup(name, invoiceTotal = 100) {
  const db = await openDb(name);
  await seed(db, 'invoices', { id: 1, type: 'sale', total: invoiceTotal, paidAmount: 0, balance: invoiceTotal, settled: false });
  await seed(db, 'paymentDocuments', { id: 10, invoiceId: 1, amount: 30, method: 'cash' });
  await seed(db, 'paymentDocuments', { id: 11, invoiceId: 1, amount: 70, method: 'check', checkId: 20, checkStatus: 'pending' });
  await seed(db, 'checks', { id: 20, paymentDocumentId: 11, status: 'pending' });
  return db;
}

test('pending check is not recognized; passing it settles mixed cash/check invoice', async () => {
  const db = await setup('fin-check-pass');
  await setCheckStatusAtomic(db, 20, 'paid', '1405/09/28', 'check-pass-1');
  const invoice = await get(db, 'invoices', 1);
  assert.equal(invoice.paidAmount, 100);
  assert.equal(invoice.balance, 0);
  assert.equal(invoice.settled, true);
  assert.equal((await get(db, 'checks', 20)).status, 'paid');
  db.close();
});

test('returning a passed check reverses its payment effect exactly once', async () => {
  const db = await setup('fin-check-return');
  await setCheckStatusAtomic(db, 20, 'passed', '1405/09/27', 'check-pass');
  await setCheckStatusAtomic(db, 20, 'returned', '1405/09/28', 'check-return');
  const invoice = await get(db, 'invoices', 1);
  assert.equal(invoice.paidAmount, 30);
  assert.equal(invoice.balance, 70);
  assert.equal(invoice.settled, false);
  assert.equal((await get(db, 'paymentDocuments', 11)).amount, 70);
  assert.equal((await get(db, 'paymentDocuments', 11)).checkStatus, 'returned');
  db.close();
});

test('same check-status operation ID is idempotent', async () => {
  const db = await setup('fin-check-idempotent');
  await setCheckStatusAtomic(db, 20, 'passed', '1405/09/28', 'same-check-op');
  await setCheckStatusAtomic(db, 20, 'returned', '1405/09/29', 'same-check-op');
  assert.equal((await get(db, 'checks', 20)).status, 'passed');
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 100);
  db.close();
});

test('editing a payment updates invoice totals atomically', async () => {
  const db = await setup('fin-payment-edit');
  await editPaymentAtomic(db, 10, { amount: 20 }, 'edit-cash');
  const invoice = await get(db, 'invoices', 1);
  assert.equal(invoice.paidAmount, 20);
  assert.equal(invoice.balance, 80);
  db.close();
});

test('editing a payment above invoice total is rejected without partial writes', async () => {
  const db = await setup('fin-payment-overpay');
  await setCheckStatusAtomic(db, 20, 'passed', '1405/09/28', 'pass-before-overpay');
  await assert.rejects(editPaymentAtomic(db, 10, { amount: 40 }, 'overpay-attempt'));
  assert.equal((await get(db, 'paymentDocuments', 10)).amount, 30);
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 100);
  db.close();
});

test('voiding a payment preserves its record and recalculates invoice balance', async () => {
  const db = await setup('fin-payment-void');
  await setCheckStatusAtomic(db, 20, 'passed', '1405/09/28', 'pass-before-void');
  await voidPaymentAtomic(db, 10, 'void-cash');
  const invoice = await get(db, 'invoices', 1);
  assert.equal((await get(db, 'paymentDocuments', 10)).voided, true);
  assert.equal(invoice.paidAmount, 70);
  assert.equal(invoice.balance, 30);
  assert.equal(invoice.settled, false);
  db.close();
});

test('voiding a payment twice is rejected and cannot change balance twice', async () => {
  const db = await setup('fin-payment-void-twice');
  await voidPaymentAtomic(db, 10, 'void-once');
  await assert.rejects(voidPaymentAtomic(db, 10, 'void-twice'));
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 0);
  assert.equal((await get(db, 'paymentDocuments', 10)).voided, true);
  db.close();
});

test('missing invoice aborts payment edit without changing payment document', async () => {
  const db = await openDb('fin-missing-invoice');
  await seed(db, 'paymentDocuments', { id: 1, invoiceId: 999, amount: 25 });
  await assert.rejects(editPaymentAtomic(db, 1, { amount: 40 }, 'missing-invoice-edit'));
  assert.equal((await get(db, 'paymentDocuments', 1)).amount, 25);
  db.close();
});

test('reassigning a payment to another invoice is rejected without stale totals', async () => {
  const db = await setup('fin-payment-reassign');
  await seed(db, 'invoices', { id: 2, type: 'sale', total: 200, paidAmount: 0, balance: 200, settled: false });
  await assert.rejects(editPaymentAtomic(db, 10, { amount: 40, invoiceId: 2 }, 'move-payment'));
  assert.equal((await get(db, 'paymentDocuments', 10)).invoiceId, 1);
  assert.equal((await get(db, 'paymentDocuments', 10)).amount, 30);
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 0);
  assert.equal((await get(db, 'invoices', 2)).paidAmount, 0);
  db.close();
});

test('editing an independent party payment leaves invoice balances untouched', async () => {
  const db = await setup('fin-independent-edit');
  await seed(db, 'paymentDocuments', { id: 30, partyId: 7, invoiceId: null, amount: 45, method: 'cash' });
  await editPaymentAtomic(db, 30, { amount: 60 }, 'edit-independent-payment');
  assert.equal((await get(db, 'paymentDocuments', 30)).amount, 60);
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 0);
  assert.equal((await get(db, 'invoices', 1)).balance, 100);
  db.close();
});

test('voiding an independent party payment preserves its audit record', async () => {
  const db = await setup('fin-independent-void');
  await seed(db, 'paymentDocuments', { id: 31, partyId: 8, invoiceId: null, amount: 75, method: 'cash' });
  await voidPaymentAtomic(db, 31, 'void-independent-payment');
  const doc = await get(db, 'paymentDocuments', 31);
  assert.equal(doc.voided, true);
  assert.equal(doc.amount, 75);
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 0);
  db.close();
});

test('check status on an independent party payment updates check and document without touching invoices', async () => {
  const db = await setup('fin-independent-check');
  await seed(db, 'paymentDocuments', { id: 32, partyId: 9, invoiceId: null, amount: 90, method: 'check', checkId: 33, checkStatus: 'pending' });
  await seed(db, 'checks', { id: 33, paymentDocumentId: 32, status: 'pending' });
  await setCheckStatusAtomic(db, 33, 'returned', '1405/09/29', 'independent-check-return');
  assert.equal((await get(db, 'checks', 33)).status, 'returned');
  assert.equal((await get(db, 'paymentDocuments', 32)).checkStatus, 'returned');
  assert.equal((await get(db, 'invoices', 1)).paidAmount, 0);
  db.close();
});

test('linked check row is authoritative when a legacy payment document has stale status', async () => {
  const db = await openDb('fin-check-row-authority');
  await seed(db, 'invoices', { id: 1, type: 'sale', total: 100, paidAmount: 0, balance: 100, settled: false });
  await seed(db, 'paymentDocuments', { id: 40, invoiceId: 1, amount: 40, method: 'check', checkId: 41, checkStatus: 'pending' });
  await seed(db, 'paymentDocuments', { id: 42, invoiceId: 1, amount: 60, method: 'check', checkId: 43, checkStatus: 'pending' });
  await seed(db, 'checks', { id: 41, status: 'paid' });
  await seed(db, 'checks', { id: 43, paymentDocumentId: 42, status: 'pending' });
  await setCheckStatusAtomic(db, 43, 'paid', '1405/09/29', 'authority-update');
  const invoice = await get(db, 'invoices', 1);
  assert.equal(invoice.paidAmount, 100);
  assert.equal(invoice.balance, 0);
  db.close();
});


test('supplier check passing is informational only; returning it restores supplier debt', async () => {
  const db = await openDb('fin-supplier-check-pass-return');
  await seed(db, 'invoices', { id: 1, type: 'purchase', total: 100, paidAmount: 70, balance: 30, settled: false });
  await seed(db, 'paymentDocuments', { id: 11, invoiceId: 1, invoiceType: 'purchase', direction: 'pay', amount: 70, method: 'check', checkId: 20, checkStatus: 'pending' });
  await seed(db, 'checks', { id: 20, paymentDocumentId: 11, status: 'pending', amount: 70 });

  const before = await get(db, 'invoices', 1);
  assert.equal(before.paidAmount, 70);
  assert.equal(before.balance, 30);

  await setCheckStatusAtomic(db, 20, 'passed', '1405/09/28', 'supplier-check-passed');
  const passedInvoice = await get(db, 'invoices', 1);
  assert.equal(passedInvoice.paidAmount, 70);
  assert.equal(passedInvoice.balance, 30);
  assert.equal((await get(db, 'checks', 20)).status, 'passed');
  assert.equal((await get(db, 'paymentDocuments', 11)).amount, 70);

  await setCheckStatusAtomic(db, 20, 'returned', '1405/09/29', 'supplier-check-returned');
  const returnedInvoice = await get(db, 'invoices', 1);
  assert.equal(returnedInvoice.paidAmount, 0);
  assert.equal(returnedInvoice.balance, 100);
  assert.equal(returnedInvoice.settled, false);
  assert.equal((await get(db, 'checks', 20)).status, 'returned');
  assert.equal((await get(db, 'paymentDocuments', 11)).amount, 70);
  db.close();
});

test('personal payment records are never recognized by the store financial ledger',()=>{
  assert.equal(recognized({scope:'personal',method:'cash',amount:100}),false);
  assert.equal(recognized({scope:'personal',method:'check',direction:'pay',amount:100,checkStatus:'pending'}),false);
});
test('personal check status can change without creating a store payment document',async()=>{
  const db=await openDb('fin-personal-check-no-store-effect');
  await seed(db,'checks',{id:80,scope:'personal',direction:'pay',status:'pending',amount:120});
  await setCheckStatusAtomic(db,80,'passed','1405/09/30','personal-check-pass');
  assert.equal((await get(db,'checks',80)).status,'passed');
  assert.equal(await get(db,'paymentDocuments',80),undefined);
  assert.equal((await get(db,'invoices',1)),undefined);
  db.close();
});

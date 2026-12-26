'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');
const { commitPurchaseV21 } = require('../src/core/purchase-commit-v21.js');

function openDb(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 7);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('products', { keyPath: 'id', autoIncrement: true });
      db.createObjectStore('invoices', { keyPath: 'id', autoIncrement: true });
      db.createObjectStore('stockMovements', { keyPath: 'id', autoIncrement: true });
      db.createObjectStore('inventoryCostLayers', { keyPath: 'id' });
      db.createObjectStore('operationReceipts', { keyPath: 'operationId' });
      db.createObjectStore('paymentDocuments', { keyPath: 'id', autoIncrement: true });
      db.createObjectStore('checks', { keyPath: 'id', autoIncrement: true });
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
  }).then(() => store === 'products' && Number(value.stock || 0) !== 0
    ? new Promise((resolve, reject) => {
        const tx = db.transaction(['stockMovements','inventoryCostLayers'], 'readwrite');
        tx.objectStore('stockMovements').add({ productId:value.id, delta:Number(value.stock), movementType:'opening', source:'test-fixture', sourceId:String(value.id), operationId:'fixture-opening-'+value.id, createdAt:new Date().toISOString() });
        const cost=Number(value.averageCost??value.buyPrice??0);
        tx.objectStore('inventoryCostLayers').put({id:'fixture-opening-'+value.id,productId:Number(value.id),unitCost:cost,initialQty:Number(value.stock),remainingQty:Number(value.stock),sourceType:'opening',createdAt:new Date().toISOString()});
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error || new Error('opening movement seed aborted'));
      })
    : undefined);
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
  assert.equal(movements.filter(m => m.movementType === 'purchase').length, 2);
  assert.deepEqual(movements.filter(m => m.movementType === 'purchase').map(m => m.delta), [2, 3]);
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
  assert.equal((await getAll(db, 'stockMovements')).filter(m => m.movementType === 'purchase').length, 0);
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
  assert.equal((await getAll(db, 'stockMovements')).filter(m => m.movementType === 'purchase').length, 1);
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

test('purchase invoice check creates exactly one linked check and payment document, including issue and due dates', async () => {
  const db = await openDb('v21-purchase-check-link');
  await seed(db, 'products', { id: 1, name: 'Bracelet', stock: 0 });
  const result = await commitPurchaseV21(db, {
    type: 'purchase', partyId: 7, partyName: 'Supplier', total: 500, paidAmount: 500,
    date: '1405/09/29', items: [{ productId: 1, qty: 1 }]
  }, [{ amount: 600, method: 'check', checkNum: 'SUP-600', issueDate: '1405/09/29', checkDue: '1405/10/29', date: 1798500000000, jalaliDate: '1405/09/29' }], 'purchase-check-600');
  const checks = await getAll(db, 'checks');
  const docs = await getAll(db, 'paymentDocuments');
  assert.equal(checks.length, 1);
  assert.equal(docs.length, 1);
  assert.equal(checks[0].amount, 600);
  assert.equal(checks[0].number, 'SUP-600');
  assert.equal(checks[0].issueDate, '1405/09/29');
  assert.equal(checks[0].dueDate, '1405/10/29');
  assert.equal(checks[0].paymentDocumentId, docs[0].id);
  assert.equal(docs[0].checkId, checks[0].id);
  assert.equal(docs[0].amount, 600);
  assert.equal(docs[0].invoiceId, result.invoiceId);
  db.close();
});

test('purchase inventory value sums actual cost layers and keeps invoice unit cost snapshot',async()=>{const db=await openDb('v21-purchase-average');await seed(db,'products',{id:1,name:'Trousers',stock:15,buyPrice:1500000});await commitPurchaseV21(db,{type:'purchase',total:90000000,items:[{productId:1,qty:50,price:1800000,costPrice:1800000}]},[],'purchase-average-op');const p=(await getAll(db,'products'))[0],inv=(await getAll(db,'invoices'))[0];assert.equal(p.stock,65);assert.equal(p.inventoryValue,112500000);assert.ok(Math.abs(p.averageCost-112500000/65)<1e-6);assert.equal(inv.items[0].costPrice,1800000);db.close();});

test('purchase invoice discount is allocated proportionally into each actual-cost layer',async()=>{const db=await openDb('v21-purchase-average-discount');await seed(db,'products',{id:1,name:'A',stock:0,buyPrice:0});await commitPurchaseV21(db,{type:'purchase',subtotal:1000,discountAmount:100,total:900,items:[{productId:1,qty:10,price:100}]},[],'purchase-average-discount-op');const p=(await getAll(db,'products'))[0],inv=(await getAll(db,'invoices'))[0];assert.equal(p.inventoryValue,900);assert.equal(p.averageCost,90);assert.equal(inv.items[0].costPrice,90);db.close();});


test('manual purchase line price is the inventory cost source and invoice discount reduces its final cost',async()=>{const db=await openDb('v21-purchase-manual-line-price');await seed(db,'products',{id:1,name:'Manual price item',stock:0,buyPrice:500});await commitPurchaseV21(db,{type:'purchase',subtotal:2000000,discountAmount:200000,total:1800000,items:[{productId:1,qty:10,price:200000}]},[],'purchase-manual-line-price-op');const p=(await getAll(db,'products'))[0],inv=(await getAll(db,'invoices'))[0];assert.equal(p.stock,10);assert.equal(p.inventoryValue,1800000);assert.equal(p.averageCost,180000);assert.equal(inv.items[0].price,200000);assert.equal(inv.items[0].costPrice,180000);assert.equal(inv.total,1800000);db.close();});

test('purchase adds stock to ledger balance even when product stock cache is stale',async()=>{
 const db=await openDb('v21-purchase-ledger-authority');
 await seed(db,'products',{id:1,name:'A',stock:10});
 await seed(db,'stockMovements',{productId:1,delta:-7,movementType:'reconciliation'});
 await seed(db,'inventoryCostLayers',{id:'fixture-opening-1',productId:1,unitCost:0,initialQty:10,remainingQty:3,sourceType:'opening'});
 await commitPurchaseV21(db,{type:'purchase',total:20,items:[{productId:1,qty:2,price:10}]},[],'purchase-ledger-authority');
 assert.equal((await getAll(db,'products'))[0].stock,5);
 assert.equal((await getAll(db,'stockMovements')).reduce((n,m)=>n+m.delta,0),5);
 db.close();
});

test('each purchase line creates its own actual-cost layer at the entered unit price',async()=>{
 const db=await openDb('v21-purchase-actual-cost-layers');
 await seed(db,'products',{id:1,name:'A',stock:0,buyPrice:10});
 const result=await commitPurchaseV21(db,{type:'purchase',subtotal:350,discountAmount:0,total:350,items:[
  {productId:1,qty:2,price:100,costPrice:100},{productId:1,qty:3,price:50,costPrice:50}
 ]},[],'purchase-actual-layers');
 const layers=(await getAll(db,'inventoryCostLayers')).sort((a,b)=>a.sourceLineIndex-b.sourceLineIndex);
 const invoice=(await getAll(db,'invoices')).find(x=>x.id===result.invoiceId);
 assert.deepEqual(layers.map(x=>[x.unitCost,x.initialQty,x.remainingQty]),[[100,2,2],[50,3,3]]);
 assert.equal(invoice.items[0].costAllocations[0].layerId,layers[0].id);
 assert.equal(invoice.items[1].costAllocations[0].layerId,layers[1].id);
 assert.equal((await getAll(db,'products'))[0].inventoryValue,350);
 db.close();
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');
const { commitProductV21 } = require('../src/core/product-commit-v21.js');

function openDb(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 7);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('products', { keyPath: 'id', autoIncrement: true });
      request.result.createObjectStore('invoices', { keyPath: 'id', autoIncrement: true });
      request.result.createObjectStore('stockMovements', { keyPath: 'id', autoIncrement: true });
      request.result.createObjectStore('inventoryCostLayers', { keyPath: 'id' });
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


test('editing product details without changing stock preserves stock and ledger', async () => {
  const db = await openDb('v21-product-edit-details-only');
  const created = await commitProductV21(db, {
    name: 'Test phone item', category: 'آزمایشی', buyPrice: 100, salePrice: 150,
    stock: 10, description: 'before'
  }, null, 'product-details-create');
  await commitProductV21(db, {
    name: 'Test phone item edited', category: 'کالای آزمایشی',
    buyPrice: 110, salePrice: 170, stock: 10, description: 'after'
  }, created.productId, 'product-details-edit');
  const products = await getAll(db, 'products');
  const movements = await getAll(db, 'stockMovements');
  const queue = await getAll(db, 'syncQueue');
  assert.equal(products[0].name, 'Test phone item edited');
  assert.equal(products[0].category, 'کالای آزمایشی');
  assert.equal(products[0].buyPrice, 110);
  assert.equal(products[0].salePrice, 170);
  assert.equal(products[0].description, 'after');
  assert.equal(products[0].stock, 10);
  assert.equal(movements.length, 1);
  assert.equal(movements[0].movementType, 'opening');
  assert.equal(movements[0].delta, 10);
  assert.equal(queue.length, 2);
  assert.equal(queue[1].operationType, 'product-update');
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

function seed(db,store,value){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||new Error('abort'));});}
test('category rename updates all matching products and queues each revision atomically',async()=>{
 const db=await openDb('v21-product-category-batch');
 await seed(db,'products',{id:1,name:'A',category:'لباس',stock:0,syncRevision:2});
 await seed(db,'products',{id:2,name:'B',category:'لباس',stock:0,syncRevision:1});
 await seed(db,'products',{id:3,name:'C',category:'اکسسوری',stock:0});
 const api=require('../src/core/product-commit-v21.js');
 const result=await api.updateProductCategoryBatchV21(db,'لباس','پوشاک','category-rename-op');
 assert.equal(result.changedCount,2);
 const products=await getAll(db,'products');assert.equal(products.find(p=>p.id===1).category,'پوشاک');assert.equal(products.find(p=>p.id===2).syncRevision,2);
 const q=await getAll(db,'syncQueue');assert.equal(q.length,2);assert.ok(q.every(x=>x.operationType==='product-category-update'));
 db.close();
});
test('category batch replay is idempotent',async()=>{
 const db=await openDb('v21-product-category-repeat');await seed(db,'products',{id:1,name:'A',category:'لباس',stock:0});
 const api=require('../src/core/product-commit-v21.js');await api.updateProductCategoryBatchV21(db,'لباس','پوشاک','category-repeat-op');
 const replay=await api.updateProductCategoryBatchV21(db,'لباس','لباس نو','category-repeat-op');
 assert.equal(replay.duplicate,true);assert.equal((await getAll(db,'products'))[0].category,'پوشاک');assert.equal((await getAll(db,'syncQueue')).length,1);db.close();
});
test('product deletion is refused while stock remains',async()=>{
 const db=await openDb('v21-product-delete-stock');await seed(db,'products',{id:1,name:'A',stock:2});
 const api=require('../src/core/product-commit-v21.js');await assert.rejects(api.deleteProductV21(db,1,'delete-stock-op'));
 assert.ok((await getAll(db,'products')).length);assert.equal((await getAll(db,'syncQueue')).length,0);db.close();
});
test('product deletion is refused when invoice history references it',async()=>{
 const db=await openDb('v21-product-delete-history');await seed(db,'products',{id:1,name:'A',stock:0});
 await seed(db,'invoices',{id:10,type:'sale',items:[{productId:1,qty:1}]});
 const api=require('../src/core/product-commit-v21.js');await assert.rejects(api.deleteProductV21(db,1,'delete-history-op'));
 assert.ok((await getAll(db,'products')).length);assert.equal((await getAll(db,'syncQueue')).length,0);db.close();
});
test('unused zero-stock product can be deleted with a sync tombstone',async()=>{
 const db=await openDb('v21-product-delete-clean');await seed(db,'products',{id:1,name:'A',stock:0,syncRevision:3});
 const api=require('../src/core/product-commit-v21.js');await api.deleteProductV21(db,1,'delete-clean-op');
 assert.equal((await getAll(db,'products')).length,0);const q=await getAll(db,'syncQueue');assert.equal(q.length,1);assert.equal(q[0].operationType,'product-delete');assert.equal(q[0].baseRevision,3);db.close();
});

test('manual stock adjustment uses the ledger balance rather than a stale product cache',async()=>{
 const db=await openDb('v21-product-ledger-adjust');
 const created=await commitProductV21(db,{name:'Ledger item',stock:10,buyPrice:5},null,'ledger-product-create');
 await seed(db,'products',{id:created.productId,name:'Ledger item',stock:999,buyPrice:5});
 await commitProductV21(db,{name:'Ledger item',stock:8,buyPrice:5},created.productId,'ledger-product-adjust');
 const product=(await getAll(db,'products'))[0],movements=await getAll(db,'stockMovements');
 assert.equal(product.stock,8);
 assert.deepEqual(movements.map(m=>m.delta),[10,-2]);
 db.close();
});
test('zero-stock product with movement history cannot be deleted',async()=>{
 const db=await openDb('v21-product-delete-ledger-history');
 await seed(db,'products',{id:1,name:'Adjusted item',stock:0});
 await seed(db,'stockMovements',{productId:1,delta:2,movementType:'opening'});
 await seed(db,'stockMovements',{productId:1,delta:-2,movementType:'manual-adjustment'});
 const api=require('../src/core/product-commit-v21.js');
 await assert.rejects(api.deleteProductV21(db,1,'delete-ledger-history'));
 assert.equal((await getAll(db,'products')).length,1);
 db.close();
});

test('product creation rejects negative or non-finite purchase and sale prices',async()=>{
 const db=await openDb('v21-product-invalid-prices');
 await assert.rejects(commitProductV21(db,{name:'Bad buy',stock:0,buyPrice:-1,salePrice:10},null,'bad-buy-price'));
 await assert.rejects(commitProductV21(db,{name:'Bad sale',stock:0,buyPrice:10,salePrice:-1},null,'bad-sale-price'));
 await assert.rejects(commitProductV21(db,{name:'NaN sale',stock:0,buyPrice:10,salePrice:NaN},null,'nan-sale-price'));
 assert.equal((await getAll(db,'products')).length,0);
 db.close();
});

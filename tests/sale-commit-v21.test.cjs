'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');
const { commitSaleV21 } = require('../src/core/sale-commit-v21.js');
function openDb(name) {
  return new Promise((resolve,reject) => {
    const req=indexedDB.open(name,7);
    req.onupgradeneeded=()=>{const d=req.result;d.createObjectStore('products',{keyPath:'id',autoIncrement:true});d.createObjectStore('invoices',{keyPath:'id',autoIncrement:true});d.createObjectStore('stockMovements',{keyPath:'id',autoIncrement:true});d.createObjectStore('inventoryCostLayers',{keyPath:'id'});d.createObjectStore('operationReceipts',{keyPath:'operationId'});d.createObjectStore('paymentDocuments',{keyPath:'id',autoIncrement:true});d.createObjectStore('checks',{keyPath:'id',autoIncrement:true});const q=d.createObjectStore('syncQueue',{keyPath:'id',autoIncrement:true});q.createIndex('byOperationId','operationId',{unique:true});};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
function put(db,store,value){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);}).then(()=>store==='products'&&Number(value.stock||0)!==0?new Promise((resolve,reject)=>{const tx=db.transaction(['stockMovements','inventoryCostLayers'],'readwrite');tx.objectStore('stockMovements').add({productId:value.id,delta:Number(value.stock),movementType:'opening',source:'test-fixture',sourceId:String(value.id),operationId:'fixture-opening-'+value.id,createdAt:new Date().toISOString()});const cost=Number(value.averageCost??value.buyPrice??0);tx.objectStore('inventoryCostLayers').put({id:'fixture-opening-'+value.id,productId:Number(value.id),unitCost:cost,initialQty:Number(value.stock),remainingQty:Number(value.stock),sourceType:'opening',createdAt:new Date().toISOString()});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);}):undefined);}
function all(db,store){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readonly'),r=tx.objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
test('sale atomically deducts stock and writes invoice, movement, payment document and receipt',async()=>{
 const db=await openDb('v21-sale-success');await put(db,'products',{id:1,name:'A',stock:10});await put(db,'products',{id:2,name:'B',stock:5});
 const out=await commitSaleV21(db,{type:'sale',total:120,paidAmount:120,partyId:9,items:[{productId:1,qty:2},{productId:1,qty:1},{productId:2,qty:2}]},[{amount:120,method:'cash'}],'sale-op-1');
 assert.equal(out.duplicate,false);assert.deepEqual((await all(db,'products')).map(x=>x.stock),[7,3]);assert.equal((await all(db,'invoices')).length,1);
 assert.deepEqual((await all(db,'stockMovements')).filter(x=>x.movementType==='sale').map(x=>x.delta),[-3,-2]);assert.equal((await all(db,'paymentDocuments'))[0].invoiceId,out.invoiceId);assert.equal((await all(db,'operationReceipts')).length,1);
 const queue=await all(db,'syncQueue');assert.equal(queue.length,1);assert.equal(queue[0].operationType,'sale');assert.equal(queue[0].entityId,String(out.invoiceId));assert.equal(queue[0].payload.type,'sale');assert.equal(queue[0].baseRevision,0);assert.equal(queue[0].localRevision,1);db.close();
});
test('insufficient stock aborts every sale write',async()=>{
 const db=await openDb('v21-sale-insufficient');await put(db,'products',{id:1,name:'A',stock:2});
 await assert.rejects(commitSaleV21(db,{type:'sale',total:50,items:[{productId:1,qty:3}]},[{amount:50,method:'cash'}],'sale-op-short'));
 assert.equal((await all(db,'products'))[0].stock,2);for(const n of ['invoices','paymentDocuments','operationReceipts','syncQueue'])assert.equal((await all(db,n)).length,0);assert.equal((await all(db,'stockMovements')).filter(x=>x.movementType==='sale').length,0);db.close();
});
test('missing product aborts sale without partial writes',async()=>{
 const db=await openDb('v21-sale-missing');await put(db,'products',{id:1,name:'A',stock:5});
 await assert.rejects(commitSaleV21(db,{type:'sale',total:10,items:[{productId:1,qty:1},{productId:99,qty:1}]},[],'sale-op-missing'));
 assert.equal((await all(db,'products'))[0].stock,5);assert.equal((await all(db,'invoices')).length,0);db.close();
});
test('same sale operation is idempotent',async()=>{
 const db=await openDb('v21-sale-idempotent');await put(db,'products',{id:1,name:'A',stock:8});const inv={type:'sale',total:20,items:[{productId:1,qty:2}]};
 const a=await commitSaleV21(db,inv,[],'sale-op-repeat'),b=await commitSaleV21(db,inv,[],'sale-op-repeat');
 assert.equal(b.duplicate,true);assert.equal(b.invoiceId,a.invoiceId);assert.equal((await all(db,'products'))[0].stock,6);assert.equal((await all(db,'invoices')).length,1);assert.equal((await all(db,'stockMovements')).filter(x=>x.movementType==='sale').length,1);assert.equal((await all(db,'syncQueue')).length,1);db.close();
});
test('invalid sale quantity is rejected before writes',async()=>{
 const db=await openDb('v21-sale-invalid');await assert.rejects(commitSaleV21(db,{type:'sale',total:10,items:[{productId:1,qty:0}]},[],'sale-op-invalid'));assert.equal((await all(db,'invoices')).length,0);db.close();
});

test('sale records actual layer cost snapshot and reduces inventory value',async()=>{const db=await openDb('v21-sale-average');await put(db,'products',{id:1,name:'A',stock:2,buyPrice:99,averageCost:15,inventoryValue:30});await commitSaleV21(db,{type:'sale',total:30,items:[{productId:1,qty:1,price:30,costPrice:99}]},[],'sale-average-op');const p=(await all(db,'products'))[0],inv=(await all(db,'invoices'))[0];assert.equal(p.stock,1);assert.equal(p.inventoryValue,15);assert.equal(p.averageCost,15);assert.equal(inv.items[0].costPrice,15);db.close();});

test('sale core rejects customer check and mixed-check payment templates before any writes',async()=>{
 const db=await openDb('v21-sale-no-customer-checks');
 await put(db,'products',{id:1,name:'A',stock:5});
 const invoice={type:'sale',total:100,items:[{productId:1,qty:1}]};
 await assert.rejects(commitSaleV21(db,invoice,[{amount:100,method:'check',checkNum:'C-1'}],'sale-check-not-allowed'));
 await assert.rejects(commitSaleV21(db,invoice,[{amount:50,method:'cash'},{amount:50,method:'check',checkNum:'C-2'}],'sale-mixed-check-not-allowed'));
 assert.equal((await all(db,'products'))[0].stock,5);
 for(const store of ['invoices','paymentDocuments','operationReceipts','syncQueue'])assert.equal((await all(db,store)).length,0);assert.equal((await all(db,'stockMovements')).filter(x=>x.movementType==='sale').length,0);
 db.close();
});

test('sale rejects cached stock that is higher than the authoritative ledger balance',async()=>{
 const db=await openDb('v21-sale-ledger-authority');
 await put(db,'products',{id:1,name:'A',stock:10});
 await put(db,'stockMovements',{productId:1,delta:-7,movementType:'reconciliation',source:'test',sourceId:'1'});
 await assert.rejects(commitSaleV21(db,{type:'sale',total:40,items:[{productId:1,qty:4}]},[],'sale-ledger-short'));
 assert.equal((await all(db,'products'))[0].stock,10);
 assert.equal((await all(db,'stockMovements')).filter(x=>x.movementType==='sale').length,0);
 assert.equal((await all(db,'invoices')).length,0);
 db.close();
});

test('sale uses cheapest actual-cost layers first and stores the exact allocation on the invoice',async()=>{
 const db=await openDb('v21-sale-cheapest-first');
 await put(db,'products',{id:1,name:'A',stock:0});
 await put(db,'stockMovements',{productId:1,delta:5,movementType:'opening'});
 await put(db,'inventoryCostLayers',{id:'expensive',productId:1,unitCost:100,initialQty:3,remainingQty:3,sourceType:'purchase'});
 await put(db,'inventoryCostLayers',{id:'cheap',productId:1,unitCost:50,initialQty:2,remainingQty:2,sourceType:'purchase'});
 const result=await commitSaleV21(db,{type:'sale',total:400,items:[{productId:1,qty:4,price:100}]},[],'sale-cheapest-first');
 const invoice=(await all(db,'invoices')).find(x=>x.id===result.invoiceId);
 assert.equal(invoice.items[0].costPrice,null);
 assert.equal(invoice.items[0].costTotal,300);
 assert.deepEqual(invoice.items[0].costAllocations.map(x=>[x.layerId,x.qty,x.unitCost]),[['cheap',2,50],['expensive',2,100]]);
 const layers=await all(db,'inventoryCostLayers');
 assert.equal(layers.find(x=>x.id==='cheap').remainingQty,0);
 assert.equal(layers.find(x=>x.id==='expensive').remainingQty,1);
 assert.equal((await all(db,'products'))[0].inventoryValue,100);
 db.close();
});

test('mixed customer receipts are saved as separate real payment documents without checks',async()=>{
 const db=await openDb('v21-sale-mixed-real-receipts');
 await put(db,'products',{id:1,name:'A',stock:3,buyPrice:10,averageCost:10});
 const result=await commitSaleV21(db,{type:'sale',total:1000,paidAmount:500,payMethod:'mixed',items:[{productId:1,qty:1,price:1000}]},[
  {amount:300,method:'cash'},{amount:200,method:'card',info:'کارت فروشگاه'}
 ],'sale-mixed-real-receipts');
 const invoice=(await all(db,'invoices')).find(x=>x.id===result.invoiceId);
 const docs=await all(db,'paymentDocuments');
 assert.equal(invoice.paidAmount,500);
 assert.deepEqual(docs.map(x=>[x.method,x.amount]),[['cash',300],['card',200]]);
 assert.equal((await all(db,'checks')).length,0);
 db.close();
});

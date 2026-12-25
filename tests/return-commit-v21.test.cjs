'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('fake-indexeddb/auto');
const { commitReturnV21 } = require('../src/core/return-commit-v21.js');
const { computePartyAccountData } = require('../src/core/party-ledger-v21.js');

function openDb(name) {
  return new Promise((resolve,reject) => {
    const req=indexedDB.open(name,7);
    req.onupgradeneeded=()=>{const d=req.result;d.createObjectStore('products',{keyPath:'id',autoIncrement:true});d.createObjectStore('invoices',{keyPath:'id',autoIncrement:true});d.createObjectStore('stockMovements',{keyPath:'id',autoIncrement:true});d.createObjectStore('inventoryCostLayers',{keyPath:'id'});d.createObjectStore('operationReceipts',{keyPath:'operationId'});const q=d.createObjectStore('syncQueue',{keyPath:'id',autoIncrement:true});q.createIndex('byOperationId','operationId',{unique:true});};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
}
function put(db,store,value){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}
function all(db,store){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readonly'),r=tx.objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function fixture(name, originalType, stock) {
 const db=await openDb(name);await put(db,'products',{id:1,name:'A',stock});
 if(Number(stock)!==0){await put(db,'stockMovements',{productId:1,delta:Number(stock),movementType:'opening',source:'test-fixture',sourceId:'1',operationId:'fixture-opening-'+name,createdAt:new Date().toISOString()});await put(db,'inventoryCostLayers',{id:'fixture-opening-'+name,productId:1,unitCost:0,initialQty:Number(stock),remainingQty:Number(stock),sourceType:'opening'});}
 await put(db,'invoices',{id:10,type:originalType,items:[{productId:1,qty:5}]});return db;
}

test('sale return adds stock and records linked return movement atomically',async()=>{
 const db=await fixture('v21-return-sale-ok','sale',2);
 const out=await commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:2}],total:20},'return-sale-1','sale');
 assert.equal((await all(db,'products'))[0].stock,4);const inv=await all(db,'invoices');assert.equal(inv.length,2);
 const m=(await all(db,'stockMovements')).filter(x=>x.movementType==='saleReturn');assert.equal(m[0].delta,2);assert.equal(m[0].originalInvoiceId,10);
 assert.equal((await all(db,'operationReceipts')).length,1);const q=await all(db,'syncQueue');assert.equal(q.length,1);assert.equal(q[0].operationType,'saleReturn');assert.equal(q[0].entityId,String(out.invoiceId));assert.equal(q[0].payload.originalInvoiceId,10);assert.equal(out.duplicate,false);db.close();
});

test('purchase return deducts stock and records negative movement',async()=>{
 const db=await fixture('v21-return-purchase-ok','purchase',8);
 await commitReturnV21(db,{type:'purchaseReturn',originalInvoiceId:10,items:[{productId:1,qty:3}],total:30},'return-purchase-1','purchase');
 assert.equal((await all(db,'products'))[0].stock,5);assert.equal((await all(db,'stockMovements')).find(x=>x.movementType==='purchaseReturn').delta,-3);db.close();
});

test('cumulative returns cannot exceed original invoice quantity',async()=>{
 const db=await fixture('v21-return-over-original','sale',2);
 await put(db,'invoices',{id:11,type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:4}]});
 await assert.rejects(commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:2}]},'return-over','sale'));
 assert.equal((await all(db,'products'))[0].stock,2);assert.equal((await all(db,'invoices')).length,2);assert.equal((await all(db,'stockMovements')).filter(x=>x.movementType==='saleReturn').length,0);assert.equal((await all(db,'syncQueue')).length,0);db.close();
});

test('purchase return cannot make stock negative',async()=>{
 const db=await fixture('v21-return-negative-stock','purchase',1);
 await assert.rejects(commitReturnV21(db,{type:'purchaseReturn',originalInvoiceId:10,items:[{productId:1,qty:2}]},'return-negative','purchase'));
 assert.equal((await all(db,'products'))[0].stock,1);assert.equal((await all(db,'invoices')).length,1);db.close();
});

test('missing original invoice or wrong original type aborts',async()=>{
 const db=await fixture('v21-return-wrong-source','purchase',4);
 await assert.rejects(commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:1}]},'return-wrong','sale'));
 assert.equal((await all(db,'products'))[0].stock,4);assert.equal((await all(db,'invoices')).length,1);db.close();
});

test('missing product aborts without partial writes',async()=>{
 const db=await fixture('v21-return-missing-product','sale',4);
 await assert.rejects(commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:1},{productId:99,qty:1}]},'return-missing','sale'));
 assert.equal((await all(db,'products'))[0].stock,4);assert.equal((await all(db,'invoices')).length,1);db.close();
});

test('same return operation is idempotent',async()=>{
 const db=await fixture('v21-return-idempotent','sale',0);
 const inv={type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:2}]};
 const a=await commitReturnV21(db,inv,'return-same','sale'),b=await commitReturnV21(db,inv,'return-same','sale');
 assert.equal(b.duplicate,true);assert.equal(b.invoiceId,a.invoiceId);assert.equal((await all(db,'products'))[0].stock,2);
 assert.equal((await all(db,'invoices')).length,2);assert.equal((await all(db,'stockMovements')).length,1);assert.equal((await all(db,'syncQueue')).length,1);db.close();
});

test('duplicate product lines are aggregated before return limit validation',async()=>{
 const db=await fixture('v21-return-duplicate-lines','sale',0);
 await assert.rejects(commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:3},{productId:1,qty:3}]},'return-duplicate','sale'));
 assert.equal((await all(db,'products'))[0].stock,0);assert.equal((await all(db,'invoices')).length,1);db.close();
});

test('committed sale return enters customer account as receivable reduction or credit without cash movement',async()=>{
 const db=await fixture('v21-return-financial-customer','sale',2);
 await put(db,'invoices',{id:10,type:'sale',partyId:1,total:100,paidAmount:100,items:[{productId:1,qty:5}]});
 await commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,partyId:1,partyName:'Customer A',items:[{productId:1,qty:2}],total:30},'return-sale-financial','sale');
 const invoices=await all(db,'invoices');
 const paid=computePartyAccountData({id:1,type:'customer'},invoices,[{id:1,invoiceId:10,partyId:1,amount:100,method:'cash',date:2}],[]);
 const unpaid=computePartyAccountData({id:1,type:'customer'},invoices,[],[]);
 assert.equal(paid.balance,-30,'paid original sale must leave a 30-unit customer credit');
 assert.equal(unpaid.balance,70,'unpaid original sale must have its receivable reduced from 100 to 70');
 db.close();
});

test('sale return restores original sale cost, not current product buy price',async()=>{const db=await fixture('v21-return-cost-basis','sale',2);await put(db,'products',{id:1,name:'A',stock:2,buyPrice:20,averageCost:12,inventoryValue:24});await put(db,'inventoryCostLayers',{id:'fixture-opening-v21-return-cost-basis',productId:1,unitCost:12,initialQty:2,remainingQty:2,sourceType:'opening'});await put(db,'invoices',{id:10,type:'sale',items:[{productId:1,qty:5,price:30,costPrice:10}]});const out=await commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:1,price:30}],total:30},'return-cost-basis','sale');const p=(await all(db,'products'))[0],ret=(await all(db,'invoices')).find(x=>Number(x.id)===Number(out.invoiceId));assert.equal(p.stock,3);assert.equal(p.inventoryValue,34);assert.ok(Math.abs(p.averageCost-34/3)<1e-6);assert.equal(ret.items[0].costPrice,10);db.close();});

test('voided prior returns no longer consume the original invoice return allowance',async()=>{
 const db=await fixture('v21-return-voided-allowance','sale',2);
 await put(db,'invoices',{id:11,type:'saleReturn',originalInvoiceId:10,voided:true,items:[{productId:1,qty:5}]});
 const out=await commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:2}],total:20},'return-after-void','sale');
 const invoices=await all(db,'invoices');
 assert.equal(invoices.length,3);
 assert.equal(invoices.find(x=>x.id===11).voided,true);
 assert.equal(invoices.find(x=>Number(x.id)===Number(out.invoiceId)).items[0].qty,2);
 assert.equal((await all(db,'products'))[0].stock,4);
 db.close();
});

test('return from a voided original invoice is rejected',async()=>{
 const db=await fixture('v21-return-voided-original','sale',2);
 await put(db,'invoices',{id:10,type:'sale',voided:true,items:[{productId:1,qty:5}]});
 await assert.rejects(commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:1}]},'return-voided-original','sale'));
 assert.equal((await all(db,'products'))[0].stock,2);
 assert.equal((await all(db,'invoices')).length,1);
 assert.equal((await all(db,'stockMovements')).filter(x=>x.movementType==='saleReturn').length,0);
 db.close();
});

test('purchase return stock limit uses ledger balance rather than stale cached stock',async()=>{
 const db=await fixture('v21-return-ledger-authority','purchase',8);
 await put(db,'products',{id:1,name:'A',stock:1});
 await commitReturnV21(db,{type:'purchaseReturn',originalInvoiceId:10,items:[{productId:1,qty:2}],total:20},'return-ledger-authority','purchase');
 assert.equal((await all(db,'products'))[0].stock,6);
 assert.equal((await all(db,'stockMovements')).reduce((n,m)=>n+m.delta,0),6);
 db.close();
});

test('sale return restores the exact original sale cost layer',async()=>{
 const db=await openDb('v21-return-exact-sale-layer');
 await put(db,'products',{id:1,name:'A',stock:2});
 await put(db,'stockMovements',{productId:1,delta:2,movementType:'opening'});
 await put(db,'inventoryCostLayers',{id:'layer-a',productId:1,unitCost:20,initialQty:2,remainingQty:0,sourceType:'purchase'});
 await put(db,'inventoryCostLayers',{id:'layer-b',productId:1,unitCost:40,initialQty:2,remainingQty:0,sourceType:'purchase'});
 await put(db,'inventoryCostLayers',{id:'other',productId:1,unitCost:30,initialQty:2,remainingQty:2,sourceType:'opening'});
 await put(db,'invoices',{id:10,type:'sale',items:[{productId:1,qty:4,costPrice:30,costAllocations:[{layerId:'layer-a',qty:2,unitCost:20},{layerId:'layer-b',qty:2,unitCost:40}]}]});
 const result=await commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:1,price:100}],total:100},'return-exact-layer','sale');
 const invoice=(await all(db,'invoices')).find(x=>x.id===result.invoiceId);
 assert.equal(invoice.items[0].costPrice,20);
 assert.equal(invoice.items[0].costTotal,20);
 assert.deepEqual(invoice.items[0].costAllocations,[{layerId:'layer-a',qty:1,unitCost:20}]);
 assert.equal((await all(db,'inventoryCostLayers')).find(x=>x.id==='layer-a').remainingQty,1);
 assert.equal((await all(db,'products'))[0].inventoryValue,80);
 db.close();
});

test('sale return keeps different returned unit costs separate instead of averaging them',async()=>{
 const db=await openDb('v21-return-mixed-cost-layers');
 await put(db,'products',{id:1,name:'A',stock:2});
 await put(db,'stockMovements',{productId:1,delta:2,movementType:'opening'});
 await put(db,'inventoryCostLayers',{id:'layer-a',productId:1,unitCost:20,initialQty:2,remainingQty:0,sourceType:'purchase'});
 await put(db,'inventoryCostLayers',{id:'layer-b',productId:1,unitCost:40,initialQty:2,remainingQty:0,sourceType:'purchase'});
 await put(db,'inventoryCostLayers',{id:'other',productId:1,unitCost:30,initialQty:2,remainingQty:2,sourceType:'opening'});
 await put(db,'invoices',{id:10,type:'sale',items:[{productId:1,qty:4,price:100,costAllocations:[{layerId:'layer-a',qty:2,unitCost:20},{layerId:'layer-b',qty:2,unitCost:40}]}]});
 const result=await commitReturnV21(db,{type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:3,price:100}],total:300},'return-mixed-cost-layers','sale');
 const invoice=(await all(db,'invoices')).find(x=>x.id===result.invoiceId);
 assert.equal(invoice.items[0].costPrice,null);
 assert.equal(invoice.items[0].costTotal,80);
 assert.deepEqual(invoice.items[0].costAllocations.map(x=>[x.layerId,x.qty,x.unitCost]),[['layer-a',2,20],['layer-b',1,40]]);
 assert.equal(invoice.profitAmount,220);
 db.close();
});

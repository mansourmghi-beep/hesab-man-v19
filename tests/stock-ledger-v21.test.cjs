'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
require('fake-indexeddb/auto');
const {applyLedgerBalances,ensureLedgerAuthority}=require('../src/core/stock-ledger-v21.js');
function open(name){return new Promise((resolve,reject)=>{const r=indexedDB.open(name,1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('products',{keyPath:'id'});d.createObjectStore('stockMovements',{keyPath:'id',autoIncrement:true});d.createObjectStore('operationReceipts',{keyPath:'operationId'});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
function seed(db,store,value){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}
function all(db,store){return new Promise((resolve,reject)=>{const tx=db.transaction(store),r=tx.objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
test('product balances are derived from signed stock movements rather than cached stock fields',()=>{
 const products=applyLedgerBalances([{id:1,stock:999},{id:2,stock:50}],[
  {productId:1,delta:8},{productId:1,delta:-3},{productId:2,delta:0}
 ]);
 assert.deepEqual(products.map(p=>p.stock),[5,0]);
});
test('one-time authority migration reconciles legacy stock snapshot and is idempotent',async()=>{
 const db=await open('stock-ledger-authority-reconcile');
 await seed(db,'products',{id:1,name:'A',stock:10});
 await seed(db,'products',{id:2,name:'B',stock:0});
 await seed(db,'stockMovements',{productId:1,delta:5,movementType:'opening'});
 await seed(db,'stockMovements',{productId:1,delta:-2,movementType:'sale'});
 const first=await ensureLedgerAuthority(db);
 assert.equal(first.reconciled,1);assert.equal(first.duplicate,false);
 const movements=await all(db,'stockMovements');
 assert.equal(movements.length,3);
 assert.equal(movements[2].delta,7);assert.equal(movements[2].movementType,'reconciliation');
 const products=applyLedgerBalances(await all(db,'products'),movements);
 assert.deepEqual(products.map(p=>p.stock),[10,0]);
 const second=await ensureLedgerAuthority(db);
 assert.equal(second.duplicate,true);assert.equal((await all(db,'stockMovements')).length,3);
 db.close();
});
test('ledger migration aborts safely when a legacy stock snapshot is invalid',async()=>{
 const db=await open('stock-ledger-authority-invalid');
 await seed(db,'products',{id:1,name:'A',stock:'bad'});
 await assert.rejects(ensureLedgerAuthority(db));
 assert.equal((await all(db,'stockMovements')).length,0);
 assert.equal((await all(db,'operationReceipts')).length,0);
 db.close();
});
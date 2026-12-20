'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
require('fake-indexeddb/auto');
const {setCheckStatusAtomic,upsertPaymentDocumentAtomic}=require('../src/core/financial-ledger-v21.js');
function open(name){return new Promise((resolve,reject)=>{const r=indexedDB.open(name,6);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('checks',{keyPath:'id'});d.createObjectStore('paymentDocuments',{keyPath:'id',autoIncrement:true});d.createObjectStore('invoices',{keyPath:'id'});d.createObjectStore('operationReceipts',{keyPath:'operationId'});const q=d.createObjectStore('syncQueue',{keyPath:'id',autoIncrement:true});q.createIndex('byOperationId','operationId',{unique:true});q.createIndex('byStatus','status');q.createIndex('byCreatedAt','createdAt');q.createIndex('byEntity','entityKey');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
function seed(db,store,v){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(v);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||new Error('abort'));});}
function all(db,store){return new Promise((resolve,reject)=>{const tx=db.transaction(store);const r=tx.objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
function read(db,store,key){return new Promise((resolve,reject)=>{const tx=db.transaction(store);const r=tx.objectStore(store).get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function fixture(name,independent=false){const db=await open(name);if(!independent){await seed(db,'invoices',{id:1,type:'sale',total:100,paidAmount:20,balance:80,settled:false});await seed(db,'paymentDocuments',{id:10,invoiceId:1,partyId:7,amount:20,method:'cash'});}await seed(db,'paymentDocuments',{id:11,invoiceId:independent?null:1,partyId:7,kind:independent?'partyPayment':'invoicePayment',direction:'receive',method:'check',checkId:20,amount:80,checkStatus:'pending'});await seed(db,'checks',{id:20,paymentDocumentId:11,status:'pending'});return db;}
test('live UI status paid clears the check and settles invoice in one v5 transaction',async()=>{const db=await fixture('live-paid');await setCheckStatusAtomic(db,20,'paid','1405/09/29','op-paid');assert.equal((await read(db,'checks',20)).status,'paid');assert.equal((await read(db,'paymentDocuments',11)).checkStatus,'paid');const inv=await read(db,'invoices',1);assert.equal(inv.paidAmount,100);assert.equal(inv.balance,0);assert.equal(inv.settled,true);assert.ok(await read(db,'operationReceipts','op-paid'));const q=await all(db,'syncQueue');assert.equal(q.length,1);assert.equal(q[0].operationType,'check-status-update');assert.equal(q[0].payload.check.status,'paid');assert.equal(q[0].payload.invoice.settled,true);db.close();});
test('returned check reverses recognized payment and reopens invoice balance atomically',async()=>{const db=await fixture('live-return');await setCheckStatusAtomic(db,20,'paid','1405/09/28','op-pass');await setCheckStatusAtomic(db,20,'returned','1405/09/29','op-return');const inv=await read(db,'invoices',1);assert.equal(inv.paidAmount,20);assert.equal(inv.balance,80);assert.equal(inv.settled,false);assert.equal((await read(db,'paymentDocuments',11)).checkStatus,'returned');assert.equal((await all(db,'syncQueue')).length,2);db.close();});
test('legacy passed vocabulary remains recognized by recomputation',async()=>{const db=await fixture('live-passed-alias');await setCheckStatusAtomic(db,20,'passed','1405/09/29','op-passed');assert.equal((await read(db,'invoices',1)).paidAmount,100);assert.equal((await all(db,'syncQueue')).length,1);db.close();});
test('independent supplier check changes party payment document without touching invoices',async()=>{const db=await fixture('live-independent',true);await setCheckStatusAtomic(db,20,'paid','1405/09/29','op-independent');assert.equal((await read(db,'paymentDocuments',11)).checkStatus,'paid');assert.equal((await read(db,'checks',20)).status,'paid');const q=await all(db,'syncQueue');assert.equal(q.length,1);assert.equal(q[0].operationType,'check-status-update');db.close();});
test('repeating same operation id cannot overwrite the first committed status',async()=>{const db=await fixture('live-idempotent');await setCheckStatusAtomic(db,20,'paid','1405/09/29','same-op');await setCheckStatusAtomic(db,20,'returned','1405/09/30','same-op');assert.equal((await read(db,'checks',20)).status,'paid');assert.equal((await read(db,'invoices',1)).paidAmount,100);db.close();});
test('missing linked invoice aborts check and payment-document status updates',async()=>{const db=await open('live-missing-invoice');await seed(db,'paymentDocuments',{id:11,invoiceId:404,method:'check',checkId:20,amount:80,checkStatus:'pending'});await seed(db,'checks',{id:20,paymentDocumentId:11,status:'pending'});await assert.rejects(setCheckStatusAtomic(db,20,'paid','1405/09/29','op-missing'));assert.equal((await read(db,'checks',20)).status,'pending');assert.equal((await read(db,'paymentDocuments',11)).checkStatus,'pending');assert.equal((await all(db,'syncQueue')).length,0);db.close();});

test('creating a sale receipt writes payment, invoice balance and outbox atomically',async()=>{
 const db=await fixture('payment-create-atomic');
 const result=await upsertPaymentDocumentAtomic(db,null,{invoiceId:1,partyId:7,amount:30,method:'cash',direction:'receive'},'payment-create-op');
 assert.ok(result.paymentId);
 assert.equal((await read(db,'invoices',1)).paidAmount,50);
 const q=await all(db,'syncQueue');assert.equal(q.length,1);assert.equal(q[0].operationType,'payment-create');assert.equal(q[0].payload.paymentDocument.id,result.paymentId);
 db.close();
});
test('editing a receipt updates invoice total and queues the exact revision atomically',async()=>{
 const db=await fixture('payment-edit-atomic');
 const result=await upsertPaymentDocumentAtomic(db,10,{invoiceId:1,partyId:7,amount:35,method:'cash'},'payment-edit-op');
 assert.equal(result.invoiceId,1);assert.equal((await read(db,'invoices',1)).paidAmount,35);
 const q=await all(db,'syncQueue');assert.equal(q.length,1);assert.equal(q[0].operationType,'payment-edit');assert.equal(q[0].payload.paymentDocument.amount,35);
 db.close();
});
test('payment create with a missing invoice aborts without a queue record',async()=>{
 const db=await open('payment-create-missing');
 await assert.rejects(upsertPaymentDocumentAtomic(db,null,{invoiceId:404,amount:10,method:'cash'},'payment-missing-op'));
 assert.equal((await all(db,'paymentDocuments')).length,0);assert.equal((await all(db,'syncQueue')).length,0);
 db.close();
});


test('deleting invoice payment atomically reopens invoice and queues tombstone',async()=>{
 const db=await fixture('payment-delete-invoice');
 await upsertPaymentDocumentAtomic(db,10,{invoiceId:1,partyId:7,amount:35,method:'cash'},'payment-edit-before-delete');
 await require('../src/core/financial-ledger-v21.js').deletePaymentDocumentAtomic(db,10,'payment-delete-invoice-op');
 assert.equal(await read(db,'paymentDocuments',10),undefined);
 assert.equal((await read(db,'invoices',1)).paidAmount,0);
 const q=await all(db,'syncQueue');
 assert.ok(q.some(x=>x.operationType==='payment-delete'&&x.payload.deleted===true));
 db.close();
});
test('deleting a check-backed invoice payment removes linked check and reverses recognition',async()=>{
 const db=await fixture('payment-delete-check');
 await setCheckStatusAtomic(db,20,'paid','1405/09/29','payment-delete-pass');
 await require('../src/core/financial-ledger-v21.js').deletePaymentDocumentAtomic(db,11,'payment-delete-check-op');
 assert.equal(await read(db,'paymentDocuments',11),undefined);
 assert.equal(await read(db,'checks',20),undefined);
 const inv=await read(db,'invoices',1);assert.equal(inv.paidAmount,20);assert.equal(inv.balance,80);
 const q=await all(db,'syncQueue');
 assert.ok(q.some(x=>x.operationType==='payment-delete'));
 assert.ok(q.some(x=>x.operationType==='check-delete'));
 db.close();
});
test('deleting an independent party payment does not modify invoices',async()=>{
 const db=await fixture('payment-delete-independent',true);
 await require('../src/core/financial-ledger-v21.js').deletePaymentDocumentAtomic(db,11,'payment-delete-independent-op');
 assert.equal(await read(db,'paymentDocuments',11),undefined);
 assert.equal((await all(db,'invoices')).length,0);
 assert.equal((await all(db,'syncQueue')).length,2);
 db.close();
});

test('creating an independent party payment is atomic and queued',async()=>{
 const db=await fixture('party-payment-create',true);
 const api=require('../src/core/financial-ledger-v21.js');
 const result=await api.upsertPaymentDocumentAtomic(db,null,{kind:'partyPayment',partyId:7,direction:'pay',amount:45,method:'cash',invoiceId:null,invoiceType:'purchase'},'party-payment-create-op');
 assert.ok(result.paymentId);
 const doc=await read(db,'paymentDocuments',result.paymentId);assert.equal(doc.kind,'partyPayment');assert.equal(doc.amount,45);
 assert.equal((await all(db,'invoices')).length,0);
 const q=await all(db,'syncQueue');assert.equal(q.length,1);assert.equal(q[0].operationType,'payment-create');
 db.close();
});

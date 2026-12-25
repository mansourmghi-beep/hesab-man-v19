'use strict';
const test=require('node:test'),assert=require('node:assert/strict');require('fake-indexeddb/auto');
const {commitCheckV21,deleteCheckV21}=require('../src/core/check-commit-v21.js');
function open(name){return new Promise((resolve,reject)=>{const r=indexedDB.open(name,6);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('checks',{keyPath:'id',autoIncrement:true});d.createObjectStore('paymentDocuments',{keyPath:'id',autoIncrement:true});d.createObjectStore('invoices',{keyPath:'id'});d.createObjectStore('operationReceipts',{keyPath:'operationId'});const q=d.createObjectStore('syncQueue',{keyPath:'id',autoIncrement:true});q.createIndex('byOperationId','operationId',{unique:true});q.createIndex('byStatus','status');q.createIndex('byCreatedAt','createdAt');q.createIndex('byEntity','entityKey');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
function all(db,s){return new Promise((res,rej)=>{const r=db.transaction(s).objectStore(s).getAll();r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
function seed(db,s,v){return new Promise((res,rej)=>{const tx=db.transaction(s,'readwrite');tx.objectStore(s).put(v);tx.oncomplete=res;tx.onabort=()=>rej(tx.error);});}
test('create supplier check and party payment document atomically',async()=>{const db=await open('check-create');const r=await commitCheckV21(db,null,{amount:200,number:'C-1',issueDate:'1405/09/29',dueDate:'1405/10/29',status:'pending'},{id:7,name:'Supplier',type:'supplier'},'create');assert.ok(r.checkId);const checks=await all(db,'checks'),docs=await all(db,'paymentDocuments'),q=await all(db,'syncQueue');assert.equal(checks.length,1);assert.equal(docs.length,1);assert.equal(docs[0].checkId,checks[0].id);assert.equal(q.length,1);assert.equal(q[0].operationType,'check-create');db.close();});
test('update check increments revision and refreshes linked supplier document',async()=>{const db=await open('check-edit');await seed(db,'checks',{id:4,amount:100,number:'old',status:'pending',syncRevision:2,paymentDocumentId:9});await seed(db,'paymentDocuments',{id:9,kind:'partyPayment',checkId:4,partyId:7,amount:100,method:'check'});await commitCheckV21(db,4,{amount:150,number:'new',issueDate:'1405/09/29',dueDate:'1405/10/29',status:'pending'},{id:7,name:'Supplier',type:'supplier'},'edit');assert.equal((await all(db,'checks'))[0].syncRevision,3);assert.equal((await all(db,'paymentDocuments'))[0].amount,150);assert.equal((await all(db,'syncQueue'))[0].baseRevision,2);db.close();});
test('delete check removes its independent supplier payment and queues tombstone',async()=>{const db=await open('check-delete');await seed(db,'checks',{id:4,amount:100,paymentDocumentId:9});await seed(db,'paymentDocuments',{id:9,kind:'partyPayment',checkId:4,amount:100});await deleteCheckV21(db,4,'delete');assert.equal((await all(db,'checks')).length,0);assert.equal((await all(db,'paymentDocuments')).length,0);const q=(await all(db,'syncQueue'))[0];assert.equal(q.operationType,'check-delete');assert.equal(q.payload.deleted,true);db.close();});
test('delete invoice-linked check preserves payment document but unlinks check',async()=>{const db=await open('check-invoice-delete');await seed(db,'checks',{id:5,paymentDocumentId:8});await seed(db,'paymentDocuments',{id:8,invoiceId:2,kind:'invoicePayment',checkId:5,amount:50});await deleteCheckV21(db,5,'delete');const d=(await all(db,'paymentDocuments'))[0];assert.equal(d.id,8);assert.equal('checkId' in d,false);db.close();});
test('missing check update aborts without outbox event',async()=>{const db=await open('check-missing');await assert.rejects(commitCheckV21(db,44,{amount:10},{id:7,name:'S',type:'supplier'},'missing'));assert.equal((await all(db,'checks')).length,0);assert.equal((await all(db,'syncQueue')).length,0);db.close();});


test('create customer check creates a linked independent receipt and recognizes it only after clearing',async()=>{
 const db=await open('customer-check-create');
 const r=await commitCheckV21(db,null,{amount:200,number:'RC-1',issueDate:'1405/09/29',dueDate:'1405/10/29',status:'pending'},{id:8,name:'Customer',type:'customer'},'customer-check-create-op');
 assert.ok(r.checkId);
 const checks=await all(db,'checks'),docs=await all(db,'paymentDocuments'),q=await all(db,'syncQueue');
 assert.equal(checks.length,1);assert.equal(docs.length,1);
 assert.equal(docs[0].kind,'partyPayment');assert.equal(docs[0].direction,'receive');
 assert.equal(docs[0].partyId,8);assert.equal(docs[0].checkId,checks[0].id);
 const {computePartyAccountData}=require('../src/core/party-ledger-v21.js');
 assert.equal(computePartyAccountData({id:8,type:'customer'},[],docs,checks).balance,0);
 db.close();
});

test('editing a passed invoice-linked check recomputes invoice settlement atomically',async()=>{
 const db=await open('invoice-check-edit-recompute');
 await seed(db,'invoices',{id:2,type:'sale',total:100,paidAmount:100,balance:0,settled:true});
 await seed(db,'checks',{id:5,amount:100,number:'OLD',status:'passed',paymentDocumentId:9});
 await seed(db,'paymentDocuments',{id:9,invoiceId:2,kind:'invoicePayment',method:'check',checkId:5,checkStatus:'passed',amount:100});
 await commitCheckV21(db,5,{amount:60,number:'NEW',issueDate:'1405/09/29',dueDate:'1405/10/29',status:'passed',date:Date.now()},{id:8,name:'Customer',type:'customer'},'invoice-check-edit-op');
 const inv=(await all(db,'invoices'))[0],doc=(await all(db,'paymentDocuments'))[0];
 assert.equal(inv.paidAmount,60);assert.equal(inv.balance,40);assert.equal(inv.settled,false);
 assert.equal(doc.amount,60);assert.equal(doc.checkNum,'NEW');
 const q=(await all(db,'syncQueue'))[0];assert.equal(q.payload.invoice.balance,40);
 db.close();
});

test('editing an invoice-linked customer check above invoice total preserves the excess as party credit',async()=>{
 const db=await open('invoice-check-edit-overpay');
 await seed(db,'invoices',{id:2,type:'sale',total:100,paidAmount:80,balance:20,settled:false});
 await seed(db,'checks',{id:5,amount:80,number:'OLD',status:'passed',paymentDocumentId:9});
 await seed(db,'paymentDocuments',{id:9,invoiceId:2,kind:'invoicePayment',method:'check',checkId:5,checkStatus:'passed',amount:80});
 await commitCheckV21(db,5,{amount:120,number:'NEW',issueDate:'1405/09/29',dueDate:'1405/10/29',status:'passed'},{id:8,name:'Customer',type:'customer'},'invoice-check-edit-overpay-op');
 assert.equal((await all(db,'invoices'))[0].paidAmount,100);
 assert.equal((await all(db,'invoices'))[0].balance,0);
 assert.equal((await all(db,'paymentDocuments'))[0].amount,120);
 assert.equal((await all(db,'checks'))[0].amount,120);
 assert.equal((await all(db,'syncQueue')).length,1);
 db.close();
});

test('supplier check overpayment caps invoice settlement without losing the excess check amount',async()=>{
 const db=await open('supplier-check-overpay');
 await seed(db,'invoices',{id:2,type:'purchase',total:500,paidAmount:0,balance:500,settled:false});
 await seed(db,'checks',{id:5,amount:600,number:'SUP-600',status:'pending',paymentDocumentId:9});
 await seed(db,'paymentDocuments',{id:9,invoiceId:2,invoiceType:'purchase',direction:'pay',method:'check',checkId:5,checkStatus:'pending',amount:600});
 await commitCheckV21(db,5,{amount:600,number:'SUP-600',issueDate:'1405/09/29',dueDate:'1405/10/29',status:'passed',date:1000},{id:7,name:'Supplier',type:'supplier'},'supplier-overpay-pass');
 const inv=(await all(db,'invoices'))[0],doc=(await all(db,'paymentDocuments'))[0];
 assert.equal(inv.paidAmount,500);assert.equal(inv.balance,0);assert.equal(inv.settled,true);
 assert.equal(doc.amount,600);assert.equal((await all(db,'checks'))[0].amount,600);
 db.close();
});

test('new checks for customer parties are rejected while supplier checks remain supported',async()=>{
 const db=await openDb('v21-check-no-customer-checks');
 await assert.rejects(commitCheckV21(db,null,{amount:100,number:'C-1',issueDate:'1405/01/01'}, {id:9,type:'customer',name:'Customer'}, 'customer-check-not-allowed'));
 assert.equal((await all(db,'checks')).length,0);
 assert.equal((await all(db,'paymentDocuments')).length,0);
 db.close();
});

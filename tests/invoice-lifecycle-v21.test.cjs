'use strict';
const test=require('node:test');const assert=require('node:assert/strict');require('fake-indexeddb/auto');
const {editInvoiceV21,voidInvoiceV21,recordInvoiceRefundV21}=require('../src/core/invoice-lifecycle-v21.js');
function open(name){return new Promise((resolve,reject)=>{const r=indexedDB.open(name,7);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('products',{keyPath:'id'});d.createObjectStore('invoices',{keyPath:'id'});d.createObjectStore('stockMovements',{keyPath:'id',autoIncrement:true});d.createObjectStore('inventoryCostLayers',{keyPath:'id'});d.createObjectStore('operationReceipts',{keyPath:'operationId'});d.createObjectStore('paymentDocuments',{keyPath:'id',autoIncrement:true});d.createObjectStore('checks',{keyPath:'id',autoIncrement:true});const q=d.createObjectStore('syncQueue',{keyPath:'id',autoIncrement:true});q.createIndex('byOperationId','operationId',{unique:true});q.createIndex('byStatus','status');q.createIndex('byCreatedAt','createdAt');q.createIndex('byEntity','entityKey');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
function seed(db,store,v){return new Promise((res,rej)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(v);tx.oncomplete=res;tx.onabort=()=>rej(tx.error);});}
function all(db,store){return new Promise((res,rej)=>{const tx=db.transaction(store),r=tx.objectStore(store).getAll();r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
async function fixture(name,type='sale',stock=10){const db=await open(name);await seed(db,'products',{id:1,stock,buyPrice:10,averageCost:10,inventoryValue:Number(stock)*10});if(Number(stock)!==0){await seed(db,'stockMovements',{productId:1,delta:Number(stock),movementType:'opening',source:'test-fixture',sourceId:'1',operationId:'fixture-opening-'+name,createdAt:new Date().toISOString()});await seed(db,'inventoryCostLayers',{id:'fixture-opening-'+name,productId:1,unitCost:10,initialQty:Number(stock),remainingQty:Number(stock),sourceType:'opening'});}await seed(db,'invoices',{id:5,type,items:[{productId:1,qty:3,price:10}],total:30,paidAmount:0});return db;}
test('edit invoice applies only stock delta and records movement',async()=>{const db=await fixture('life-edit');await editInvoiceV21(db,5,{type:'sale',items:[{productId:1,qty:4,price:12}],total:48},'edit-1');assert.equal((await all(db,'products'))[0].stock,9);assert.equal((await all(db,'invoices'))[0].total,48);assert.equal((await all(db,'stockMovements')).find(x=>x.movementType==='invoice-edit').delta,-1);const queued=await all(db,'syncQueue');assert.equal(queued.length,1);assert.equal(queued[0].operationType,'invoice-edit');assert.equal(queued[0].baseRevision,0);assert.equal(queued[0].localRevision,1);assert.equal(queued[0].payload.total,48);db.close();});
test('failed edit due to insufficient stock rolls back invoice and inventory',async()=>{const db=await fixture('life-edit-stock', 'sale',0);await assert.rejects(editInvoiceV21(db,5,{type:'sale',items:[{productId:1,qty:4,price:10}],total:40},'edit-fail'));assert.equal((await all(db,'products'))[0].stock,0);assert.equal((await all(db,'invoices'))[0].items[0].qty,3);assert.equal((await all(db,'syncQueue')).length,0);db.close();});
test('edit rejects total below already paid cash',async()=>{const db=await fixture('life-edit-paid');await seed(db,'paymentDocuments',{id:1,invoiceId:5,amount:20,method:'cash'});await assert.rejects(editInvoiceV21(db,5,{type:'sale',items:[{productId:1,qty:3,price:5}],total:15},'edit-paid'));assert.equal((await all(db,'products'))[0].stock,10);assert.equal((await all(db,'syncQueue')).length,0);db.close();});
test('pending check does not count as settled payment during edit',async()=>{const db=await fixture('life-edit-pending');await seed(db,'paymentDocuments',{id:1,invoiceId:5,amount:25,method:'check',checkStatus:'pending'});await editInvoiceV21(db,5,{type:'sale',items:[{productId:1,qty:3,price:8}],total:24},'edit-pending');assert.equal((await all(db,'invoices'))[0].paidAmount,0);db.close();});
test('void sale is soft and restores stock with audit movement',async()=>{const db=await fixture('life-void-sale','sale',7);await voidInvoiceV21(db,5,'void-sale');const inv=(await all(db,'invoices'))[0];assert.equal(inv.voided,true);assert.equal((await all(db,'products'))[0].stock,10);assert.equal((await all(db,'stockMovements')).find(x=>x.movementType==='invoice-void').delta,3);const queued=await all(db,'syncQueue');assert.equal(queued.length,1);assert.equal(queued[0].operationType,'invoice-void');assert.equal(queued[0].payload.voided,true);db.close();});
test('void purchase deducts stock and rejects negative inventory',async()=>{const db=await fixture('life-void-purchase','purchase',2);await assert.rejects(voidInvoiceV21(db,5,'void-purchase'));assert.equal((await all(db,'products'))[0].stock,2);assert.equal((await all(db,'invoices'))[0].voided,undefined);db.close();});
test('sale void archives linked payments without requiring refund or check settlement',async()=>{const db=await fixture('life-void-paid-sale','sale',7);await seed(db,'paymentDocuments',{id:1,invoiceId:5,invoiceType:'sale',direction:'receive',amount:30,method:'cash'});await voidInvoiceV21(db,5,'void-paid-sale');const inv=(await all(db,'invoices'))[0],docs=await all(db,'paymentDocuments');assert.equal(inv.voided,true);assert.equal(inv.paidAmount,0);assert.equal(inv.balance,0);assert.equal(inv.voidedPaidAmount,0);assert.equal(docs[0].voided,true);assert.equal(docs[0].voidReason,'sale-invoice-voided');assert.equal((await all(db,'products'))[0].stock,10);db.close();});
test('sale void atomically voids linked returns, payments, refunds and checks while netting stock',async()=>{const db=await fixture('life-void-return-cascade','sale',8);await seed(db,'invoices',{id:5,type:'sale',items:[{productId:1,qty:3,price:10}],total:30,paidAmount:30});await seed(db,'invoices',{id:6,type:'saleReturn',originalInvoiceId:5,items:[{productId:1,qty:1,price:10}],total:10,profitAmount:2});await seed(db,'paymentDocuments',{id:71,invoiceId:5,invoiceType:'sale',direction:'receive',amount:30,method:'check',checkId:51,checkStatus:'pending'});await seed(db,'paymentDocuments',{id:72,invoiceId:6,invoiceType:'saleReturn',direction:'pay',amount:10,method:'cash'});await seed(db,'paymentDocuments',{id:73,kind:'invoiceRefund',refundForInvoiceId:5,direction:'pay',amount:10,method:'cash'});await seed(db,'checks',{id:51,amount:30,status:'pending',direction:'receive',invoiceId:5,paymentDocumentId:71});await seed(db,'checks',{id:52,amount:10,status:'passed',direction:'pay',invoiceId:6,paymentDocumentId:72});await voidInvoiceV21(db,5,'void-return-cascade');const invoices=await all(db,'invoices'),docs=await all(db,'paymentDocuments'),checks=await all(db,'checks'),stock=(await all(db,'products'))[0].stock,queue=await all(db,'syncQueue');assert.equal(invoices.find(x=>x.id===5).voided,true);assert.equal(invoices.find(x=>x.id===6).voided,true);assert.equal(stock,10);assert.equal(docs.length,3);assert.ok(docs.every(d=>d.voided));assert.equal(checks.length,0);assert.equal((await all(db,'stockMovements')).filter(m=>m.movementType!=='opening').reduce((n,m)=>n+m.delta,0),2);assert.ok(queue.some(x=>x.operationType==='invoice-void-linked-return'));assert.ok(queue.some(x=>x.operationType==='refund-voided-with-invoice'));assert.ok(queue.some(x=>x.operationType==='check-delete-with-invoice'));db.close();});
test('repeating same operation does not apply stock delta twice',async()=>{const db=await fixture('life-idem');const patch={type:'sale',items:[{productId:1,qty:4,price:10}],total:40};await editInvoiceV21(db,5,patch,'same-edit');const second=await editInvoiceV21(db,5,patch,'same-edit');assert.equal(second.duplicate,true);assert.equal((await all(db,'products'))[0].stock,9);assert.equal((await all(db,'stockMovements')).filter(x=>x.movementType==='invoice-edit').length,1);assert.equal((await all(db,'syncQueue')).length,1);db.close();});

test('paid legacy UI check counts as payment during invoice edit',async()=>{const db=await fixture('life-edit-paid-check');await seed(db,'paymentDocuments',{id:2,invoiceId:5,amount:25,method:'check',checkId:9,checkStatus:'pending'});await seed(db,'checks',{id:9,status:'paid'});await editInvoiceV21(db,5,{type:'sale',items:[{productId:1,qty:3,price:10}],total:30},'edit-paid-check');assert.equal((await all(db,'invoices'))[0].paidAmount,25);assert.equal((await all(db,'invoices'))[0].balance,5);db.close();});
test('editing invoice below cleared check amount is rejected without writes',async()=>{const db=await fixture('life-edit-below-check');await seed(db,'paymentDocuments',{id:3,invoiceId:5,amount:25,method:'check',checkId:10,checkStatus:'pending'});await seed(db,'checks',{id:10,status:'paid'});await assert.rejects(editInvoiceV21(db,5,{type:'sale',items:[{productId:1,qty:3,price:5}],total:15},'edit-below-check'));assert.equal((await all(db,'products'))[0].stock,10);db.close();});


test('edit purchase invoice applies only the purchase quantity delta and records an audit movement',async()=>{const db=await fixture('life-edit-purchase','purchase',13);await editInvoiceV21(db,5,{type:'purchase',items:[{productId:1,qty:5,price:12}],total:60},'edit-purchase-1');assert.equal((await all(db,'products'))[0].stock,15);const invoice=(await all(db,'invoices'))[0];assert.equal(invoice.items[0].qty,5);assert.equal(invoice.total,60);const movements=(await all(db,'stockMovements')).filter(x=>x.movementType==='invoice-edit');assert.equal(movements.length,1);assert.equal(movements[0].delta,2);const queued=await all(db,'syncQueue');assert.equal(queued.length,1);assert.equal(queued[0].operationType,'invoice-edit');db.close();});


test('edit sale return applies stock delta and keeps the original invoice link',async()=>{
 const db=await fixture('life-edit-sale-return','sale',4);
 await seed(db,'invoices',{id:6,type:'saleReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await editInvoiceV21(db,6,{type:'saleReturn',originalInvoiceId:5,items:[{productId:1,qty:3,price:10}],total:30},'edit-sale-return');
 assert.equal((await all(db,'products'))[0].stock,5);
 const inv=(await all(db,'invoices')).find(x=>x.id===6);assert.equal(inv.items[0].qty,3);assert.equal(inv.originalInvoiceId,5);
 const movement=(await all(db,'stockMovements')).find(x=>x.movementType==='invoice-edit');assert.equal(movement.delta,1);
 assert.equal((await all(db,'syncQueue'))[0].operationType,'invoice-edit');db.close();
});

test('edit return cannot exceed original invoice quantity',async()=>{
 const db=await fixture('life-edit-return-limit','purchase',8);
 await seed(db,'invoices',{id:6,type:'purchaseReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await assert.rejects(editInvoiceV21(db,6,{type:'purchaseReturn',originalInvoiceId:5,items:[{productId:1,qty:6,price:10}],total:60},'edit-return-over'));
 assert.equal((await all(db,'products'))[0].stock,8);assert.equal((await all(db,'invoices')).find(x=>x.id===6).items[0].qty,2);
 assert.equal((await all(db,'syncQueue')).length,0);db.close();
});

test('void sale return reverses stock but preserves return audit record',async()=>{
 const db=await fixture('life-void-sale-return','sale',4);
 await seed(db,'invoices',{id:6,type:'saleReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await voidInvoiceV21(db,6,'void-sale-return');
 const inv=(await all(db,'invoices')).find(x=>x.id===6);assert.equal(inv.voided,true);
 assert.equal((await all(db,'products'))[0].stock,2);
 const movement=(await all(db,'stockMovements')).find(x=>x.movementType==='invoice-void');assert.equal(movement.delta,-2);
 assert.equal((await all(db,'syncQueue'))[0].operationType,'invoice-void');db.close();
});

test('void purchase return restores stock',async()=>{
 const db=await fixture('life-void-purchase-return','purchase',8);
 await seed(db,'invoices',{id:6,type:'purchaseReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await voidInvoiceV21(db,6,'void-purchase-return');
 assert.equal((await all(db,'products'))[0].stock,10);
 assert.equal((await all(db,'stockMovements')).find(x=>x.movementType==='invoice-void').delta,2);db.close();
});


test('editing one return counts quantities already returned on sibling return invoices',async()=>{
 const db=await fixture('life-edit-return-siblings','sale',5);
 await seed(db,'invoices',{id:5,type:'sale',items:[{productId:1,qty:5,price:10}],total:50});
 await seed(db,'invoices',{id:6,type:'saleReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await seed(db,'invoices',{id:7,type:'saleReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await assert.rejects(editInvoiceV21(db,7,{type:'saleReturn',originalInvoiceId:5,items:[{productId:1,qty:4,price:10}],total:40},'edit-return-siblings'));
 assert.equal((await all(db,'products'))[0].stock,5);
 assert.equal((await all(db,'invoices')).find(x=>x.id===7).items[0].qty,2);
 db.close();
});


test('edit purchase return applies the inverse quantity delta',async()=>{
 const db=await fixture('life-edit-purchase-return','purchase',8);
 await seed(db,'invoices',{id:6,type:'purchaseReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await editInvoiceV21(db,6,{type:'purchaseReturn',originalInvoiceId:5,items:[{productId:1,qty:1,price:10}],total:10},'edit-purchase-return');
 assert.equal((await all(db,'products'))[0].stock,9);
 assert.equal((await all(db,'stockMovements')).find(x=>x.movementType==='invoice-edit').delta,1);
 assert.equal((await all(db,'invoices')).find(x=>x.id===6).items[0].qty,1);db.close();
});

test('void sale return is rejected when reversing it would make stock negative',async()=>{
 const db=await fixture('life-void-sale-return-negative','sale',1);
 await seed(db,'invoices',{id:6,type:'saleReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await assert.rejects(voidInvoiceV21(db,6,'void-sale-return-negative'));
 assert.equal((await all(db,'products'))[0].stock,1);
 assert.equal((await all(db,'invoices')).find(x=>x.id===6).voided,undefined);
 assert.equal((await all(db,'syncQueue')).length,0);db.close();
});

test('editing a sale source invoice cannot reduce quantity below linked sale returns',async()=>{
 const db=await fixture('life-edit-sale-source-return-limit','sale',7);
 await seed(db,'invoices',{id:6,type:'saleReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await assert.rejects(editInvoiceV21(db,5,{type:'sale',items:[{productId:1,qty:1,price:10}],total:10},'edit-sale-source-under-return'));
 assert.equal((await all(db,'products'))[0].stock,7);
 assert.equal((await all(db,'invoices')).find(x=>x.id===5).items[0].qty,3);
 assert.equal((await all(db,'syncQueue')).length,0);
 db.close();
});

test('editing a purchase source invoice cannot reduce quantity below linked purchase returns',async()=>{
 const db=await fixture('life-edit-purchase-source-return-limit','purchase',13);
 await seed(db,'invoices',{id:6,type:'purchaseReturn',originalInvoiceId:5,items:[{productId:1,qty:2,price:10}],total:20});
 await assert.rejects(editInvoiceV21(db,5,{type:'purchase',items:[{productId:1,qty:1,price:10}],total:10},'edit-purchase-source-under-return'));
 assert.equal((await all(db,'products'))[0].stock,13);
 assert.equal((await all(db,'invoices')).find(x=>x.id===5).items[0].qty,3);
 assert.equal((await all(db,'syncQueue')).length,0);
 db.close();
});

test('sale void archives partial refunds and payment history without requiring exact refund',async()=>{
 const db=await fixture('life-refund-cash','sale',7);
 await seed(db,'invoices',{id:5,type:'sale',partyId:22,partyName:'Customer',items:[{productId:1,qty:3,price:10}],total:30,paidAmount:30});
 await seed(db,'paymentDocuments',{id:1,invoiceId:5,invoiceType:'sale',partyId:22,amount:30,method:'cash'});
 await recordInvoiceRefundV21(db,5,{amount:20,method:'cash',date:1000},'refund-part');
 await voidInvoiceV21(db,5,'void-partial-sale');
 const inv=(await all(db,'invoices'))[0],docs=await all(db,'paymentDocuments');
 assert.equal(inv.voided,true);assert.equal(inv.voidedPaidAmount,30);assert.equal(inv.paidAmount,0);
 assert.equal((await all(db,'products'))[0].stock,10);
 assert.equal(docs.length,2);assert.ok(docs.every(d=>d.voided));
 const refund=docs.find(d=>d.kind==='invoiceRefund');assert.equal(refund.amount,20);assert.equal(refund.voided,true);
 assert.equal((await all(db,'stockMovements')).find(x=>x.movementType==='invoice-void').delta,3);
 db.close();
});
test('refund cannot exceed recognized amount and duplicate retry does not add a second refund',async()=>{
 const db=await fixture('life-refund-over','sale',7);
 await seed(db,'invoices',{id:5,type:'sale',partyId:22,items:[{productId:1,qty:3,price:10}],total:30,paidAmount:30});
 await seed(db,'paymentDocuments',{id:1,invoiceId:5,amount:30,method:'cash'});
 await assert.rejects(recordInvoiceRefundV21(db,5,{amount:31,method:'cash',date:1000},'refund-over'));
 const first=await recordInvoiceRefundV21(db,5,{amount:10,method:'cash',date:1000},'refund-once');
 const retry=await recordInvoiceRefundV21(db,5,{amount:10,method:'cash',date:1000},'refund-once');
 assert.equal(first.refundId,retry.refundId);assert.equal(retry.duplicate,true);
 assert.equal((await all(db,'paymentDocuments')).filter(d=>d.kind==='invoiceRefund').length,1);
 db.close();
});
test('pending customer check does not block sale void and is removed from active checks',async()=>{
 const db=await fixture('life-refund-pending','sale',7);
 await seed(db,'invoices',{id:5,type:'sale',partyId:22,items:[{productId:1,qty:3,price:10}],total:30,paidAmount:10});
 await seed(db,'paymentDocuments',{id:1,invoiceId:5,amount:10,method:'cash'});
 await seed(db,'paymentDocuments',{id:2,invoiceId:5,amount:20,method:'check',checkId:9,checkStatus:'pending'});
 await seed(db,'checks',{id:9,status:'pending',invoiceId:5,paymentDocumentId:2});
 await recordInvoiceRefundV21(db,5,{amount:10,method:'cash',date:1000},'refund-cash-only');
 await voidInvoiceV21(db,5,'void-pending-check');
 assert.equal((await all(db,'invoices'))[0].voided,true);
 assert.ok((await all(db,'paymentDocuments')).every(d=>d.voided));
 assert.equal((await all(db,'checks')).length,0);
 db.close();
});
test('void without payment remains direct',async()=>{
 const db=await fixture('life-refund-unpaid','sale',7);
 await voidInvoiceV21(db,5,'void-unpaid-direct');
 assert.equal((await all(db,'invoices'))[0].voided,true);
 db.close();
});

test('anonymous cash sale can be refunded and voided without a named party account',async()=>{
 const db=await fixture('life-refund-anonymous','sale',7);
 await seed(db,'invoices',{id:5,type:'sale',items:[{productId:1,qty:3,price:10}],total:30,paidAmount:30});
 await seed(db,'paymentDocuments',{id:1,invoiceId:5,amount:30,method:'cash'});
 await recordInvoiceRefundV21(db,5,{amount:30,method:'cash',date:1000},'refund-anonymous');
 await voidInvoiceV21(db,5,'void-anonymous');
 assert.equal((await all(db,'invoices'))[0].voided,true);
 const refund=(await all(db,'paymentDocuments')).find(d=>d.kind==='invoiceRefund');
 assert.equal(refund.partyId,null);assert.equal(refund.amount,30);
 assert.equal((await all(db,'products'))[0].stock,10);
 db.close();
});

test('pending supplier check is recognized immediately and invoice paid amount is capped at total',async()=>{
 const db=await fixture('life-purchase-check-overpay','purchase',13);
 await seed(db,'paymentDocuments',{id:31,invoiceId:5,invoiceType:'purchase',direction:'pay',amount:60,method:'check',checkId:91,checkStatus:'pending'});
 await seed(db,'checks',{id:91,status:'pending',direction:'pay'});
 await editInvoiceV21(db,5,{type:'purchase',items:[{productId:1,qty:3,price:10}],total:30},'life-purchase-check-overpay-edit');
 const inv=(await all(db,'invoices'))[0];
 assert.equal(inv.paidAmount,30);assert.equal(inv.balance,0);assert.equal(inv.settled,true);
 db.close();
});

test('voiding a purchase invoice removes its payment from active accounts and deletes the linked check',async()=>{
 const {computePartyAccountData}=require('../src/core/party-ledger-v21.js');
 const db=await fixture('life-purchase-pending-check-void','purchase',13);
 await seed(db,'invoices',{id:5,type:'purchase',partyId:22,partyName:'Supplier',invoiceNumber:'P-5',items:[{productId:1,qty:3,price:10}],total:30,paidAmount:30});
 await seed(db,'paymentDocuments',{id:41,invoiceId:5,invoiceType:'purchase',direction:'pay',partyId:22,partyName:'Supplier',amount:30,method:'check',checkId:51,checkStatus:'pending'});
 await seed(db,'checks',{id:51,amount:30,status:'pending',direction:'pay',invoiceId:5,paymentDocumentId:41});
 await voidInvoiceV21(db,5,'purchase-void-pending-check');
 const inv=(await all(db,'invoices'))[0],doc=(await all(db,'paymentDocuments'))[0];
 assert.equal(inv.voided,true);assert.equal(inv.paidAmount,0);assert.equal(inv.balance,0);assert.equal(inv.settled,false);assert.equal(inv.voidedPaidAmount,30);assert.equal((await all(db,'products'))[0].stock,10);
 assert.equal(doc.voided,true);assert.equal(doc.voidReason,'purchase-invoice-voided');assert.equal(doc.invoiceId,5);
 assert.equal((await all(db,'checks')).length,0);
 const ledger=computePartyAccountData({id:22,type:'supplier'},await all(db,'invoices'),await all(db,'paymentDocuments'),await all(db,'checks'));
 assert.equal(ledger.balance,0);
 const ops=(await all(db,'syncQueue')).map(x=>x.operationType);
 assert.ok(ops.includes('payment-voided-with-invoice'));assert.ok(ops.includes('check-delete-with-invoice'));
 db.close();
});

test('voided purchase check cannot continue to change supplier account after deletion',async()=>{
 const {computePartyAccountData}=require('../src/core/party-ledger-v21.js');
 const db=await fixture('life-purchase-detached-check-status','purchase',13);
 await seed(db,'invoices',{id:5,type:'purchase',partyId:22,partyName:'Supplier',items:[{productId:1,qty:3,price:10}],total:30,paidAmount:30});
 await seed(db,'paymentDocuments',{id:51,invoiceId:5,invoiceType:'purchase',direction:'pay',partyId:22,partyName:'Supplier',amount:30,method:'check',checkId:52,checkStatus:'pending'});
 await seed(db,'checks',{id:52,status:'pending',direction:'pay',invoiceId:5,paymentDocumentId:51});
 await voidInvoiceV21(db,5,'purchase-detach-check-status');
 const balance=computePartyAccountData({id:22,type:'supplier'},await all(db,'invoices'),await all(db,'paymentDocuments'),await all(db,'checks')).balance;
 assert.equal(balance,0);assert.equal((await all(db,'checks')).length,0);
 assert.equal((await all(db,'paymentDocuments'))[0].voided,true);
 db.close();
});

test('voiding a cash-paid purchase removes full and excess payments from active accounts',async()=>{
 const db=await fixture('life-purchase-advance-void','purchase',13);
 await seed(db,'invoices',{id:5,type:'purchase',partyId:22,partyName:'Supplier',items:[{productId:1,qty:3,price:10}],total:30,paidAmount:30});
 await seed(db,'paymentDocuments',{id:71,invoiceId:5,invoiceType:'purchase',direction:'pay',partyId:22,partyName:'Supplier',amount:40,method:'cash'});
 await voidInvoiceV21(db,5,'purchase-void-advance');
 assert.equal((await all(db,'invoices'))[0].voided,true);assert.equal((await all(db,'products'))[0].stock,10);
 const doc=(await all(db,'paymentDocuments'))[0];assert.equal(doc.voided,true);assert.equal(doc.amount,40);assert.equal(doc.invoiceId,5);
 db.close();
});


test('voided purchase also removes previously recorded supplier refunds from active account totals',async()=>{
 const {computePartyAccountData}=require('../src/core/party-ledger-v21.js');
 const db=await fixture('life-purchase-refund-detach','purchase',13);
 await seed(db,'invoices',{id:5,type:'purchase',partyId:22,partyName:'Supplier',items:[{productId:1,qty:3,price:10}],total:30,paidAmount:30});
 await seed(db,'paymentDocuments',{id:71,invoiceId:5,invoiceType:'purchase',direction:'pay',partyId:22,amount:40,method:'cash'});
 await recordInvoiceRefundV21(db,5,{amount:10,method:'transfer',date:1001},'purchase-partial-refund');
 await voidInvoiceV21(db,5,'purchase-void-net-advance');
 const docs=await all(db,'paymentDocuments');
 assert.equal(docs.find(d=>d.id===71).voided,true);
 assert.equal(docs.find(d=>d.kind==='invoiceRefund').voided,true);
 const ledger=computePartyAccountData({id:22,type:'supplier'},await all(db,'invoices'),docs,await all(db,'checks'));
 assert.equal(ledger.balance,0);
 db.close();
});

test('invoice payment method change archives old payment and creates one replacement atomically',async()=>{
 const db=await fixture('life-edit-payment-reclassify','purchase',10);
 await seed(db,'paymentDocuments',{id:1,invoiceId:5,invoiceType:'purchase',direction:'pay',amount:30,method:'cash'});
 await editInvoiceV21(db,5,{type:'purchase',items:[{productId:1,qty:3,price:10}],total:30,payMethod:'card',paymentPlan:{method:'card',entries:[{method:'card',amount:30,info:'کارت'}]}},'edit-payment-reclassify');
 const docs=await all(db,'paymentDocuments');
 assert.equal(docs.length,2);
 assert.equal(docs.find(d=>d.id===1).voided,true);
 assert.equal(docs.find(d=>!d.voided).method,'card');
 assert.equal(docs.find(d=>!d.voided).amount,30);
 const invoice=(await all(db,'invoices'))[0];assert.equal(invoice.paidAmount,30);assert.equal(invoice.settled,true);
 const queued=await all(db,'syncQueue');assert.ok(queued.some(x=>x.operationType==='payment-reclassified'));assert.ok(queued.some(x=>x.operationType==='payment-create'));
 db.close();
});

test('supplier check must be returned before it can be reclassified to another payment method',async()=>{
 const db=await fixture('life-edit-pending-check-reclassify','purchase',10);
 await seed(db,'paymentDocuments',{id:1,invoiceId:5,invoiceType:'purchase',direction:'pay',amount:30,method:'check',checkId:9,checkStatus:'pending'});
 await seed(db,'checks',{id:9,status:'pending',paymentDocumentId:1});
 await assert.rejects(editInvoiceV21(db,5,{type:'purchase',items:[{productId:1,qty:3,price:10}],total:30,payMethod:'cash',paymentPlan:{method:'cash',entries:[{method:'cash',amount:30}]}},'edit-pending-check-reclassify'));
 assert.equal((await all(db,'paymentDocuments'))[0].voided,undefined);
 assert.equal((await all(db,'checks'))[0].status,'pending');
 await seed(db,'checks',{id:9,status:'returned',paymentDocumentId:1});
 await editInvoiceV21(db,5,{type:'purchase',items:[{productId:1,qty:3,price:10}],total:30,payMethod:'cash',paymentPlan:{method:'cash',entries:[{method:'cash',amount:30}]}},'edit-returned-check-reclassify');
 const docs=await all(db,'paymentDocuments');assert.equal(docs.find(d=>d.id===1).voided,true);assert.equal(docs.find(d=>!d.voided).method,'cash');
 db.close();
});

test('sale invoice edits reject customer checks because the shop does not accept them',async()=>{
 const db=await fixture('life-edit-sale-check-reject','sale',10);
 await assert.rejects(editInvoiceV21(db,5,{type:'sale',items:[{productId:1,qty:3,price:10}],total:30,payMethod:'check',paymentPlan:{method:'check',entries:[{method:'check',amount:30,checkNum:'123',issueDate:1,dueDate:2,issueDateText:'1405/01/01',dueDateText:'1405/02/01'}]}},'edit-sale-check'));
 assert.equal((await all(db,'invoices'))[0].paidAmount,0);
 assert.equal((await all(db,'paymentDocuments')).length,0);
 assert.equal((await all(db,'checks')).length,0);
 db.close();
});

test('voiding a purchase reverses inventory value at its recorded cost',async()=>{const db=await open('life-void-purchase-value');await seed(db,'products',{id:1,stock:13,buyPrice:10,averageCost:10,inventoryValue:130});await seed(db,'stockMovements',{productId:1,delta:13,movementType:'opening',source:'test-fixture',sourceId:'1',operationId:'fixture-opening-value',createdAt:new Date().toISOString()});await seed(db,'inventoryCostLayers',{id:'fixture-opening-value',productId:1,unitCost:10,initialQty:13,remainingQty:13,sourceType:'opening'});await seed(db,'invoices',{id:5,type:'purchase',items:[{productId:1,qty:3,price:8,costPrice:8}],total:24,paidAmount:0});await voidInvoiceV21(db,5,'life-void-purchase-value-op');const p=(await all(db,'products'))[0];assert.equal(p.stock,10);assert.equal(p.inventoryValue,106);assert.equal(p.averageCost,10.6);db.close();});

test('invoice void restores stock from ledger even when cached product stock is stale',async()=>{
 const db=await fixture('life-void-ledger-authority','sale',10);
 await seed(db,'products',{id:1,stock:0});
 await voidInvoiceV21(db,5,'void-ledger-authority');
 assert.equal((await all(db,'products'))[0].stock,13);
 assert.equal((await all(db,'stockMovements')).reduce((n,m)=>n+m.delta,0),13);
 db.close();
});

test('voiding a sale restores its exact consumed cost layers',async()=>{
 const db=await open('life-void-exact-cost-layers');
 await seed(db,'products',{id:1,stock:1});
 await seed(db,'stockMovements',{productId:1,delta:1,movementType:'opening'});
 await seed(db,'inventoryCostLayers',{id:'cheap',productId:1,unitCost:50,initialQty:2,remainingQty:0,sourceType:'purchase'});
 await seed(db,'inventoryCostLayers',{id:'expensive',productId:1,unitCost:80,initialQty:2,remainingQty:0,sourceType:'purchase'});
 await seed(db,'inventoryCostLayers',{id:'other',productId:1,unitCost:30,initialQty:1,remainingQty:1,sourceType:'opening'});
 await seed(db,'invoices',{id:5,type:'sale',items:[{productId:1,qty:4,costPrice:65,costAllocations:[{layerId:'cheap',qty:2,unitCost:50},{layerId:'expensive',qty:2,unitCost:80}]}]});
 await voidInvoiceV21(db,5,'void-exact-cost-layers');
 const layers=await all(db,'inventoryCostLayers');
 assert.equal(layers.find(x=>x.id==='cheap').remainingQty,2);
 assert.equal(layers.find(x=>x.id==='expensive').remainingQty,2);
 assert.equal((await all(db,'products'))[0].inventoryValue,290);
 db.close();
});

test('editing a sale invoice supports split cash and card receipts without customer checks',async()=>{
 const db=await fixture('life-edit-sale-mixed-receipts','sale',10);
 await editInvoiceV21(db,5,{type:'sale',items:[{productId:1,qty:3,price:10}],subtotal:30,total:30,discountAmount:0,paymentPlan:{method:'mixed',entries:[{method:'cash',amount:10},{method:'card',amount:5}],note:'split receipt'}},'edit-sale-mixed');
 const invoice=(await all(db,'invoices'))[0];
 assert.equal(invoice.paidAmount,15);assert.equal(invoice.balance,15);
 const docs=(await all(db,'paymentDocuments')).filter(x=>!x.voided);
 assert.deepEqual(docs.map(x=>[x.method,x.amount]),[['cash',10],['card',5]]);
 assert.equal((await all(db,'checks')).length,0);
 db.close();
});

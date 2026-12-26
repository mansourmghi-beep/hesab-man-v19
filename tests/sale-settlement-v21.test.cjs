'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const S=require('../src/core/sale-settlement-v21.js');
const invoice={id:5,type:'sale',total:1000,paidAmount:1000,date:1};
test('invoice paidAmount alone cannot settle a sale without actual receipts',()=>{
 const docs=[{id:1,invoiceId:5,invoiceType:'sale',method:'cash',amount:600,date:10},{id:2,invoiceId:5,invoiceType:'sale',method:'credit',amount:400,date:11}];
 assert.equal(S.actualReceiptAmount(invoice,docs),600);
 assert.equal(S.isSaleSettled(invoice,docs),false);
});
test('cash and card split payments settle the invoice only when their actual sum reaches total',()=>{
 const docs=[{id:1,invoiceId:5,invoiceType:'sale',method:'cash',amount:600,date:10},{id:2,invoiceId:5,invoiceType:'sale',method:'card',amount:400,date:20}];
 assert.equal(S.actualReceiptAmount(invoice,docs),1000);
 assert.equal(S.isSaleSettled(invoice,docs),true);
 assert.equal(S.saleSettlementTimestamp(invoice,docs),20);
});
test('customer checks never count as actual receipts, even if a legacy check is marked passed',()=>{
 const doc={id:2,invoiceId:5,invoiceType:'sale',method:'check',checkId:7,amount:1000,date:30};
 const pending=[{id:7,status:'pending',paymentDocumentId:2}];
 const passed=[{id:7,status:'passed',paymentDocumentId:2}];
 const returned=[{id:7,status:'returned',paymentDocumentId:2}];
 for(const checks of [pending,passed,returned]){
  assert.equal(S.isSaleSettled(invoice,[doc],checks),false);
  assert.equal(S.actualReceiptAmount(invoice,[doc],checks),0);
 }
 assert.equal(S.isActualReceiptDocument({kind:'partyPayment',direction:'receive',invoiceType:'sale',method:'check',amount:1000},passed),false);
});
test('partial mixed receipt stays outside the report until the remaining balance is collected',()=>{
 const docs=[{id:1,invoiceId:5,invoiceType:'sale',method:'cash',amount:300,date:10},{id:2,invoiceId:5,invoiceType:'sale',method:'transfer',amount:500,date:15}];
 assert.equal(S.isSaleSettled(invoice,docs),false);
 docs.push({id:3,invoiceId:5,invoiceType:'sale',method:'card',amount:200,date:25});
 assert.equal(S.isSaleSettled(invoice,docs),true);
 assert.equal(S.saleSettlementTimestamp(invoice,docs),25);
});
test('voided invoices and non-receipt methods never count as settled sales',()=>{
 const credit=[{id:1,invoiceId:5,invoiceType:'sale',method:'credit',amount:1000,date:10}];
 assert.equal(S.isSaleSettled(invoice,credit),false);
 assert.equal(S.isSaleSettled({...invoice,voided:true},[{id:2,invoiceId:5,invoiceType:'sale',method:'cash',amount:1000}]),false);
});

test('actual cash receipts count even while the invoice still has an unpaid balance',()=>{
 const docs=[
  {id:1,invoiceId:5,invoiceType:'sale',method:'cash',amount:500,date:10,pendingSettlement:true},
  {id:2,invoiceId:5,invoiceType:'sale',method:'card',amount:500,date:20,pendingSettlement:false}
 ];
 assert.equal(S.isSaleSettled(invoice,docs),true);
 assert.equal(S.actualReceiptAmount(invoice,docs),1000);
});

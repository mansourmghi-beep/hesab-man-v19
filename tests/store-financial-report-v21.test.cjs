'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {computeStoreFinancialReport}=require('../src/core/store-financial-report-v21.js');

test('purchase invoice includes its linked cash/check documents only as details',()=>{
  const result=computeStoreFinancialReport({
    sales:20000000,start:100,end:200,
    invoices:[
      {id:1,type:'purchase',date:120,total:10000000,paidAmount:10000000},
      {id:2,type:'purchaseReturn',date:130,total:1000000,originalInvoiceId:1}
    ],
    paymentDocuments:[
      {id:11,invoiceId:1,invoiceType:'purchase',direction:'pay',amount:4000000,method:'cash',date:120},
      {id:12,invoiceId:1,invoiceType:'purchase',direction:'pay',amount:6000000,method:'check',checkId:21,date:120},
      {id:13,kind:'partyPayment',direction:'pay',amount:300000,method:'transfer',date:140},
      {id:14,kind:'partyPayment',direction:'pay',amount:900000,method:'cash',scope:'personal',date:140}
    ],
    checks:[{id:21,paymentDocumentId:12,invoiceId:1,amount:6000000,number:'CHK-1',status:'pending'}],
    storeExpenses:[{amount:500000,date:150}]
  });
  assert.equal(result.purchaseGross,10000000);
  assert.equal(result.purchaseReturnTotal,1000000);
  assert.equal(result.netPurchases,9000000);
  assert.equal(result.totalRed,9800000);
  assert.equal(result.independentSupplierPayments,300000);
  assert.equal(result.expenses,500000);
  assert.equal(result.linkedPaymentDetails.length,2);
  assert.equal(result.linkedPaymentDetails.find(x=>x.method==='check').amount,6000000);
  assert.equal(result.net,10200000);
});

test('returned supplier check is excluded from independent payment total',()=>{
  const result=computeStoreFinancialReport({
    sales:0,start:0,end:100,
    paymentDocuments:[{id:2,kind:'partyPayment',direction:'pay',amount:700,method:'check',checkId:3,date:50}],
    checks:[{id:3,paymentDocumentId:2,status:'returned'}]
  });
  assert.equal(result.independentSupplierPayments,0);
});

test('voided purchase invoices and returns do not affect report',()=>{
  const result=computeStoreFinancialReport({
    sales:1000,start:0,end:100,
    invoices:[
      {id:1,type:'purchase',date:20,total:500,voided:true},
      {id:2,type:'purchaseReturn',date:30,total:100,originalInvoiceId:1}
    ]
  });
  assert.equal(result.purchaseGross,0);
  assert.equal(result.purchaseReturnTotal,0);
  assert.equal(result.net,1000);
});

test('standalone supplier-issued check is counted once when no payment document exists',()=>{
  const result=computeStoreFinancialReport({
    sales:500,start:0,end:100,
    checks:[{id:8,direction:'pay',amount:125,number:'S-8',date:50,status:'pending'}]
  });
  assert.equal(result.independentSupplierPayments,125);
  assert.equal(result.net,375);
});

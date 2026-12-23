'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {computePartyAccountData,checkIsRecognized}=require('../src/core/party-ledger-v21.js');
const party=(type='supplier')=>({id:1,type});
const inv=(type,extra={})=>({id:10,partyId:1,type,total:100,date:1,...extra});
const doc=(extra={})=>({id:20,partyId:1,invoiceId:10,amount:30,method:'cash',date:2,...extra});

test('supplier sign matrix preserves debt and credit meanings',()=>{
 assert.equal(computePartyAccountData(party('supplier'),[inv('purchase')],[],[]).balance,100);
 assert.equal(computePartyAccountData(party('supplier'),[inv('purchaseReturn')],[],[]).balance,-100);
 assert.equal(computePartyAccountData(party('supplier'),[],[doc({kind:'partyPayment',direction:'pay'})],[]).balance,-30);
 assert.equal(computePartyAccountData(party('supplier'),[],[doc({kind:'partyPayment',direction:'receive'})],[]).balance,30);
});
test('customer sign matrix preserves receivable and payable meanings',()=>{
 assert.equal(computePartyAccountData(party('customer'),[inv('sale')],[],[]).balance,100);
 assert.equal(computePartyAccountData(party('customer'),[inv('saleReturn')],[],[]).balance,-100);
 assert.equal(computePartyAccountData(party('customer'),[],[doc({kind:'partyPayment',direction:'receive'})],[]).balance,-30);
 assert.equal(computePartyAccountData(party('customer'),[],[doc({kind:'partyPayment',direction:'pay'})],[]).balance,30);
});
test('linked cash payment reduces the related invoice balance once in party ledger',()=>{
 const data=computePartyAccountData(party('supplier'),[inv('purchase')],[doc()],[]);
 assert.equal(data.balance,70);assert.equal(data.entries.length,2);
});
test('customer checks remain recognized only after clearing',()=>{
 for(const status of ['pending','returned'])assert.equal(checkIsRecognized(doc({method:'check',checkId:4,direction:'receive'}),[{id:4,status}]),false);
 for(const status of ['passed','paid'])assert.equal(checkIsRecognized(doc({method:'check',checkId:4,direction:'receive'}),[{id:4,status}]),true);
});
test('supplier-issued checks reduce debt immediately, stay stable when passed, and reverse when returned',()=>{
 const payment=doc({kind:'partyPayment',invoiceId:null,method:'check',checkId:4,direction:'pay'});
 const balance=status=>computePartyAccountData(party('supplier'),[inv('purchase')],[payment],[{id:4,status}]).balance;
 assert.equal(balance('pending'),70);
 assert.equal(balance('passed'),70);
 assert.equal(balance('paid'),70);
 assert.equal(balance('returned'),100);
});
test('linked check record is authoritative over stale payment-document status',()=>{
 const payment=doc({method:'check',checkId:4,checkStatus:'passed'});
 assert.equal(checkIsRecognized(payment,[{id:4,status:'returned'}]),false);
 assert.equal(checkIsRecognized(payment,[{id:4,status:'paid'}]),true);
});
test('voided payment and voided invoice are excluded without deleting their source records',()=>{
 const data=computePartyAccountData(party('supplier'),[inv('purchase'),inv('purchase',{id:11,voided:true})],[doc({voided:true})],[]);
 assert.equal(data.balance,100);assert.equal(data.entries.length,1);
});
test('independent supplier check is a payment from pending; returned status reverses it',()=>{
 const payment=doc({kind:'partyPayment',invoiceId:null,method:'check',checkId:7,direction:'pay'});
 assert.equal(computePartyAccountData(party('supplier'),[],[payment],[{id:7,status:'pending'}]).balance,-30);
 assert.equal(computePartyAccountData(party('supplier'),[],[payment],[{id:7,status:'paid'}]).balance,-30);
 assert.equal(computePartyAccountData(party('supplier'),[],[payment],[{id:7,status:'returned'}]).balance,0);
});
test('sale and purchase invoice-linked payment signs remain compatible with current party convention',()=>{
 assert.equal(computePartyAccountData(party('supplier'),[inv('sale')],[doc()],[]).balance,0);
 assert.equal(computePartyAccountData(party('customer'),[inv('sale')],[doc()],[]).balance,70);
});
test('legacy check document without a check row uses its explicit status fallback',()=>{
 assert.equal(checkIsRecognized(doc({method:'check',checkStatus:'pending'}),[]),false);
 assert.equal(checkIsRecognized(doc({method:'check',checkStatus:'passed'}),[]),true);
});

test('sale return reduces an unpaid customer receivable',()=>{
 const data=computePartyAccountData(party('customer'),[inv('sale'),inv('saleReturn',{id:11,total:30})],[],[]);
 assert.equal(data.balance,70);
 assert.equal(data.entries.find(e=>e.invoiceId===11).signed,-30);
});
test('sale return after original sale was paid creates customer credit, not a cash refund',()=>{
 const docs=[doc({amount:100})];
 const data=computePartyAccountData(party('customer'),[inv('sale'),inv('saleReturn',{id:11,total:30})],docs,[]);
 assert.equal(data.balance,-30);
 assert.equal(data.entries.find(e=>e.invoiceId===11).signed,-30);
});
test('editing sale-return amount changes customer balance from the invoice total without duplicate payment documents',()=>{
 const docs=[doc({amount:100})];
 const original=[inv('sale'),inv('saleReturn',{id:11,total:30})];
 const before=computePartyAccountData(party('customer'),original,docs,[]);
 const edited=[inv('sale'),inv('saleReturn',{id:11,total:20})];
 const after=computePartyAccountData(party('customer'),edited,docs,[]);
 assert.equal(before.balance,-30);
 assert.equal(after.balance,-20);
 assert.equal(docs.length,1);
});

test('supplier overpayment becomes store credit rather than negative invoice debt',()=>{
 const payment=doc({kind:'invoicePayment',method:'check',invoiceId:10,amount:600,invoiceType:'purchase',direction:'pay',checkId:4});
 const data=computePartyAccountData(party('supplier'),[inv('purchase',{total:500})],[payment],[{id:4,status:'pending'}]);
 assert.equal(data.balance,-100);
 assert.equal(data.entries.reduce((s,e)=>s+e.signed,0),-100);
});

test('supplier refund reverses a recorded supplier payment without double-counting',()=>{
 const payment=doc({invoiceType:'purchase',direction:'pay',amount:600,method:'cash'});
 const refund={id:81,kind:'invoiceRefund',direction:'receive',refundForInvoiceId:10,partyId:1,amount:100,method:'cash',date:3};
 const data=computePartyAccountData(party('supplier'),[inv('purchase',{total:500})],[payment,refund],[]);
 assert.equal(data.balance,0);
});

test('personal payment documents never enter supplier or customer store accounts even if a party id is accidentally present',()=>{
 const personal=doc({scope:'personal',kind:'personalPayment',direction:'pay'});
 const data=computePartyAccountData(party('supplier'),[],[personal],[]);
 assert.equal(data.balance,0);assert.equal(data.entries.length,0);
});
test('legacy detached payment from a voided purchase invoice is excluded from active supplier account',()=>{
 const source=inv('purchase',{voided:true});
 const legacy=doc({kind:'partyPayment',invoiceId:null,sourceInvoiceId:10,sourceInvoiceType:'purchase',direction:'pay'});
 const data=computePartyAccountData(party('supplier'),[source],[legacy],[]);
 assert.equal(data.balance,0);assert.equal(data.entries.length,0);
});

(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports) module.exports=api;
 if(root)root.HesabManPartyLedger=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 function checkIsRecognized(doc,checks){
  if(doc.method!=='check')return true;
  const linked=doc.checkId==null?null:checks.find(c=>Number(c.id)===Number(doc.checkId));
  const status=linked?linked.status:(doc.checkStatus||doc.status);
  // Supplier-issued checks are payments when handed over; only a returned check reverses them.
  if(doc.direction==='pay'||doc.invoiceType==='purchase')return status!=='returned';
  return status==='paid'||status==='passed';
 }
 function computePartyAccountData(party,invoices,paymentDocuments,checks){
  const isSupplier=party.type==='supplier',isCustomer=party.type==='customer';
  const entries=[];
  for(const inv of invoices){
   if(inv.voided||Number(inv.partyId)!==Number(party.id))continue;
   const amount=Number(inv.total||0);let signed=0;
   if(isSupplier){
    if(inv.type==='purchase')signed=amount;
    else if(inv.type==='purchaseReturn')signed=-amount;
   }else if(isCustomer){
    if(inv.type==='sale')signed=amount;
    else if(inv.type==='saleReturn')signed=-amount;
   }else{
    if(inv.type==='purchase'||inv.type==='sale')signed=amount;
    else if(inv.type==='purchaseReturn'||inv.type==='saleReturn')signed=-amount;
   }
   if(signed)entries.push({date:Number(inv.date||0),signed,title:inv.type,ref:'فاکتور '+(inv.invoiceNumber||inv.id),invoiceId:inv.id,amount:Math.abs(signed),note:inv.note||'',source:'invoice'});
  }
  for(const doc of paymentDocuments){
   if(doc.voided||doc.scope==='personal'||Number(doc.partyId)!==Number(party.id)||!checkIsRecognized(doc,checks))continue;
   if(doc.sourceInvoiceId!=null&&doc.sourceInvoiceType==='purchase'){const source=invoices.find(x=>Number(x.id)===Number(doc.sourceInvoiceId));if(source?.voided&&source.type==='purchase')continue;}
   if(doc.kind==='invoiceRefund'){
    const amount=Number(doc.amount||0);if(!amount)continue;
    const sourceInvoice=invoices.find(x=>Number(x.id)===Number(doc.refundForInvoiceId));
    const signed=isSupplier&&sourceInvoice&&!sourceInvoice.voided&&sourceInvoice.type==='purchase'&&doc.direction==='receive'?amount:0;
    entries.push({date:Number(doc.date||0),signed,title:'استرداد وجه از تأمین‌کننده / به مشتری',ref:'سند استرداد فاکتور '+doc.refundForInvoiceId,invoiceId:Number(doc.refundForInvoiceId),amount,note:doc.note||doc.info||'',method:doc.method,source:'refund',voided:false});
    continue;
   }
   if(doc.kind==='partyPayment'){
    const amount=Number(doc.amount||0);if(!amount)continue;
    const signed=isSupplier?(doc.direction==='pay'?-amount:amount):isCustomer?(doc.direction==='receive'?-amount:amount):(doc.direction==='pay'?-amount:amount);
    entries.push({date:Number(doc.date||0),signed,title:doc.direction==='receive'?'دریافت وجه از طرف‌حساب':'پرداخت به طرف‌حساب',ref:'سند مستقل',amount,note:doc.note||doc.info||'',method:doc.method,source:'payment',voided:false});
    continue;
   }
   const inv=invoices.find(x=>Number(x.id)===Number(doc.invoiceId));
   if(!inv||inv.voided)continue;
   const relevant=isSupplier?inv.type==='purchase':isCustomer?inv.type==='sale':['purchase','sale'].includes(inv.type);
   if(!relevant)continue;
   const amount=Number(doc.amount||0);if(!amount)continue;
   entries.push({date:Number(doc.date||inv.date||0),signed:-amount,title:isSupplier?'پرداخت به تأمین‌کننده':'دریافت از مشتری',ref:'سند پرداخت فاکتور '+(inv.invoiceNumber||inv.id),invoiceId:inv.id,amount,note:doc.note||doc.info||'',method:doc.method,source:'payment'});
  }
  entries.sort((a,b)=>a.date-b.date||(a.source==='invoice'?-1:1));
  let balance=0;for(const entry of entries){balance+=entry.signed;entry.runningBalance=balance;}
  return {entries,balance,isSupplier,isCustomer};
 }
 return {computePartyAccountData,checkIsRecognized};
});

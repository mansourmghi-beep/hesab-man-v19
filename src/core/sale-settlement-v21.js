(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManSaleSettlementV21=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const EPS=0.0001;
 const ACTUAL_METHODS=new Set(['cash','card','card2card','transfer']);
 function isActualReceiptDocument(document,checks=[],invoices=[],isLegacyVoidedPurchasePayment){
  if(!document||document.voided||document.scope==='personal'||(typeof isLegacyVoidedPurchasePayment==='function'&&isLegacyVoidedPurchasePayment(document)))return false;
  if(document.kind==='invoiceRefund')return document.direction==='receive';
  const isReceipt=(document.kind==='partyPayment'&&document.direction==='receive')||document.invoiceType==='sale';
  if(!isReceipt)return false;
  const invoiceId=document.invoiceId??document.sourceInvoiceId;
  if(invoiceId!=null&&(invoices||[]).some(i=>Number(i.id)===Number(invoiceId)&&i.voided))return false;
  if(document.method==='check'||document.checkId!=null){
   const linked=(checks||[]).find(c=>Number(c.id)===Number(document.checkId)||(c.paymentDocumentId!=null&&Number(c.paymentDocumentId)===Number(document.id)));
   const status=linked?.status||document.checkStatus||document.status;
   return status==='paid'||status==='passed';
  }
  return ACTUAL_METHODS.has(String(document.method||''));
 }
 function actualReceiptAmount(invoice,paymentDocuments=[],checks=[],invoices=[],isLegacyVoidedPurchasePayment){
  if(!invoice||invoice.id==null)return 0;
  return(paymentDocuments||[]).filter(d=>Number(d.invoiceId??d.sourceInvoiceId)===Number(invoice.id)&&isActualReceiptDocument(d,checks,invoices,isLegacyVoidedPurchasePayment))
   .reduce((sum,d)=>sum+Math.max(0,Number(d.amount||0)),0);
 }
 function isSaleSettled(invoice,paymentDocuments=[],checks=[],invoices=[],isLegacyVoidedPurchasePayment){
  if(!invoice||invoice.voided)return false;
  if(invoice.type!=='sale')return true;
  const total=Math.max(0,Number(invoice.total||0));
  return total<=EPS||actualReceiptAmount(invoice,paymentDocuments,checks,invoices,isLegacyVoidedPurchasePayment)>=total-EPS;
 }
 function saleSettlementTimestamp(invoice,paymentDocuments=[],checks=[],invoices=[],isLegacyVoidedPurchasePayment){
  if(!invoice||!isSaleSettled(invoice,paymentDocuments,checks,invoices,isLegacyVoidedPurchasePayment))return Number(invoice?.date||0);
  const docs=(paymentDocuments||[]).filter(d=>Number(d.invoiceId??d.sourceInvoiceId)===Number(invoice.id)&&isActualReceiptDocument(d,checks,invoices,isLegacyVoidedPurchasePayment))
   .sort((a,b)=>Number(a.date||0)-Number(b.date||0));
  let received=0;const total=Math.max(0,Number(invoice.total||0));
  for(const doc of docs){received+=Math.max(0,Number(doc.amount||0));if(received>=total-EPS)return Number(doc.date||invoice.date||0);}
  return Number(invoice.date||0);
 }
 return{EPS,ACTUAL_METHODS,isActualReceiptDocument,actualReceiptAmount,isSaleSettled,saleSettlementTimestamp};
});
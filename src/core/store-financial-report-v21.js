(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.HesabManStoreFinancialReport=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  function inPeriod(value,start,end){const n=Number(value||0);return n>=start&&n<end;}
  function computeStoreFinancialReport({invoices=[],paymentDocuments=[],checks=[],storeExpenses=[],start=0,end=Number.MAX_SAFE_INTEGER}={}){
    const activePurchases=invoices.filter(i=>!i.voided&&i.type==='purchase');
    const purchaseIds=new Set(activePurchases.map(i=>Number(i.id)));
    const purchases=activePurchases.filter(i=>inPeriod(i.date,start,end));
    const purchaseReturns=invoices.filter(i=>{
      if(i.voided||i.type!=='purchaseReturn'||!inPeriod(i.date,start,end))return false;
      const original=invoices.find(x=>Number(x.id)===Number(i.originalInvoiceId));
      return !!(original&&!original.voided&&original.type==='purchase');
    });
    const purchaseGross=purchases.reduce((sum,i)=>sum+Number(i.total||0),0);
    const purchaseReturnTotal=purchaseReturns.reduce((sum,i)=>sum+Number(i.total||0),0);
    const netPurchases=purchaseGross-purchaseReturnTotal;
    const expenses=storeExpenses.filter(x=>inPeriod(x.date,start,end)).reduce((sum,x)=>sum+Number(x.amount||0),0);
    const activeSupplierDocs=paymentDocuments.filter(d=>
      !d.voided&&d.scope!=='personal'&&
      ((d.kind==='partyPayment'&&d.direction==='pay')||d.direction==='pay'||d.invoiceType==='purchase')&&
      !(d.sourceInvoiceId!=null&&d.sourceInvoiceType==='purchase'&&!d.invoiceId&&activePurchases.some(i=>Number(i.id)===Number(d.sourceInvoiceId)))
    );
    const independentSupplierPayments=activeSupplierDocs.filter(d=>d.invoiceId==null&&d.sourceInvoiceId==null&&inPeriod(d.date,start,end))
      .filter(d=>{
        if(d.method!=='check'&&d.checkId==null)return true;
        const check=checks.find(c=>Number(c.id)===Number(d.checkId)||(c.paymentDocumentId!=null&&Number(c.paymentDocumentId)===Number(d.id)));
        return (check?.status||d.checkStatus||d.status)!=='returned';
      }).reduce((sum,d)=>sum+Number(d.amount||0),0);
    const linkedPaymentDetails=[];
    for(const invoice of purchases){
      const docs=activeSupplierDocs.filter(d=>Number(d.invoiceId)===Number(invoice.id));
      const representedChecks=new Set();
      for(const doc of docs){
        const check=checks.find(c=>Number(c.id)===Number(doc.checkId)||(c.paymentDocumentId!=null&&Number(c.paymentDocumentId)===Number(doc.id)));
        if(check)representedChecks.add(Number(check.id));
        linkedPaymentDetails.push({
          invoiceId:Number(invoice.id),invoiceNumber:invoice.invoiceNumber||invoice.id,
          amount:Number(doc.amount||0),method:doc.method||'پرداخت',date:Number(doc.date||invoice.date),
          checkNumber:check?.number||doc.checkNum||doc.info||'',status:check?.status||doc.checkStatus||doc.status||''
        });
      }
      checks.filter(c=>Number(c.invoiceId)===Number(invoice.id)&&!c.voided&&c.scope!=='personal'&&!representedChecks.has(Number(c.id)))
        .forEach(check=>linkedPaymentDetails.push({
          invoiceId:Number(invoice.id),invoiceNumber:invoice.invoiceNumber||invoice.id,
          amount:Number(check.amount||0),method:'check',date:Number(check.date||invoice.date),
          checkNumber:check.number||'',status:check.status||''
        }));
      if(!docs.length&&Number(invoice.paidAmount||0)>0){
        linkedPaymentDetails.push({invoiceId:Number(invoice.id),invoiceNumber:invoice.invoiceNumber||invoice.id,
          amount:Number(invoice.paidAmount||0),method:invoice.payMethod||'پرداخت ثبت‌شده',date:Number(invoice.date||0),
          checkNumber:invoice.checkNum||'',status:'legacy'});
      }
    }
    const net=Number(arguments[0]?.sales||0)-netPurchases-expenses-independentSupplierPayments;
    return {purchaseGross,purchaseReturnTotal,netPurchases,expenses,independentSupplierPayments,linkedPaymentDetails,net,purchaseInvoiceCount:purchases.length,purchaseReturnCount:purchaseReturns.length};
  }
  return {computeStoreFinancialReport};
});

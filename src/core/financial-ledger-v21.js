(function(root,factory){
 const atomic=typeof module==='object'&&module.exports?require('./atomic-indexeddb'):root.HesabManAtomicIndexedDB;
 const api=factory(atomic);
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManFinancialLedger=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(atomic){
 'use strict';
 const runAtomic=atomic&&atomic.runAtomic;
 const STATES=new Set(['pending','paid','passed','returned']);
 function recognized(doc,checks=[]){
  if(doc.voided)return false;
  if(doc.method!=='check'&&doc.checkId==null)return true;
  const linked=doc.checkId==null?null:checks.find(c=>Number(c.id)===Number(doc.checkId));
  const status=linked?linked.status:doc.checkStatus;
  return status==='paid'||status==='passed';
 }
 function recomputeInvoice(invoice,documents,checks=[]){
  const paidAmount=documents.filter(d=>Number(d.invoiceId)===Number(invoice.id)&&recognized(d,checks))
   .reduce((sum,d)=>sum+Number(d.amount||0),0);
  const total=Number(invoice.total||0);
  if(paidAmount>total+0.0001)throw new RangeError('Payments exceed invoice total');
  return {...invoice,paidAmount,balance:Math.max(0,total-paidAmount),settled:paidAmount>=total-0.0001};
 }
 function setCheckStatusAtomic(db,checkId,status,statusDate,operationId){
  if(!STATES.has(status))return Promise.reject(new TypeError('Invalid check status'));
  if(!operationId)return Promise.reject(new TypeError('operationId is required'));
  let result;
  return runAtomic(db,['checks','paymentDocuments','invoices','operationReceipts'],stores=>{
   const receipt=stores.operationReceipts.get(operationId);
   receipt.onsuccess=()=>{
    if(receipt.result){result=receipt.result;return;}
    const checkReq=stores.checks.get(checkId);
    checkReq.onsuccess=()=>{
     const check=checkReq.result;if(!check){stores.checks.transaction.abort();return;}
     const allReq=stores.paymentDocuments.getAll();
     allReq.onsuccess=()=>{
      const doc=allReq.result.find(d=>Number(d.checkId)===Number(checkId)||
       (check.paymentDocumentId!=null&&Number(d.id)===Number(check.paymentDocumentId)));
      const updatedCheck={...check,status,statusDate,operationId};
      stores.checks.put(updatedCheck);
      let updatedDoc=null;
      if(doc){
       updatedDoc={...doc,checkId:Number(checkId),checkStatus:status,checkStatusDate:statusDate};
       stores.paymentDocuments.put(updatedDoc);
      }
      const invoiceId=updatedDoc?.invoiceId??null;
      const commit=invoice=>{
       if(invoice)stores.invoices.put(invoice);
       result={checkId:Number(checkId),invoiceId,status};
       stores.operationReceipts.put({operationId,checkId:Number(checkId),invoiceId,status});
      };
      if(invoiceId==null){commit(null);return;}
      const invoiceReq=stores.invoices.get(invoiceId);
      invoiceReq.onsuccess=()=>{
       if(!invoiceReq.result){stores.invoices.transaction.abort();return;}
       const checksReq=stores.checks.getAll();
       checksReq.onsuccess=()=>{
        try{
         const docs=allReq.result.map(d=>d.id===doc.id?updatedDoc:d);
         const allChecks=checksReq.result.map(ch=>Number(ch.id)===Number(checkId)?updatedCheck:ch);
         commit(recomputeInvoice(invoiceReq.result,docs,allChecks));
        }catch(_){stores.invoices.transaction.abort();}
       };
      };
     };
    };
   };
  }).then(()=>result);
 }
 return {setCheckStatusAtomic,recomputeInvoice,recognized};
});

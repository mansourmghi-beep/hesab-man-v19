(function(root,factory){
 const atomic=typeof module==='object'&&module.exports?require('./atomic-indexeddb'):root.HesabManAtomicIndexedDB;
 const outbox=typeof module==='object'&&module.exports?require('./sync-outbox-v21'):root.HesabManSyncOutbox;
 const api=factory(atomic,outbox);
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManFinancialLedger=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(atomic,outbox){
 'use strict';
 const runAtomic=atomic&&atomic.runAtomic;
 const enqueue=outbox&&outbox.enqueue;
 const STATES=new Set(['pending','paid','passed','returned','recalled','voided']);
 function recognized(doc,checks=[]){
  if(doc.voided||doc.scope==='personal')return false;
  if(doc.method!=='check'&&doc.checkId==null)return true;
  const linked=doc.checkId==null?null:checks.find(c=>Number(c.id)===Number(doc.checkId));
  const status=linked?linked.status:doc.checkStatus;
  // A check issued to a supplier counts immediately; clearing only changes its status.
  if(doc.direction==='pay'||doc.invoiceType==='purchase')return !['returned','recalled','voided'].includes(status);
  return status==='paid'||status==='passed';
 }
 function recomputeInvoice(invoice,documents,checks=[]){
  const paidAmount=documents.filter(d=>Number(d.invoiceId)===Number(invoice.id)&&recognized(d,checks))
   .reduce((sum,d)=>sum+Number(d.amount||0),0);
  const total=Number(invoice.total||0);
  const invoicePaid=Math.min(Math.max(0,total),paidAmount);
  return {...invoice,paidAmount:invoicePaid,balance:Math.max(0,total-invoicePaid),settled:invoicePaid>=total-0.0001};
 }
 function setCheckStatusAtomic(db,checkId,status,statusDate,operationId){
  if(!STATES.has(status))return Promise.reject(new TypeError('Invalid check status'));
  if(!operationId)return Promise.reject(new TypeError('operationId is required'));
  let result;
  if(typeof enqueue!=='function')return Promise.reject(new Error('Sync outbox helper unavailable'));
  return runAtomic(db,['checks','paymentDocuments','invoices','operationReceipts','syncQueue'],stores=>{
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
      const baseRevision=Number.isInteger(check.syncRevision)?check.syncRevision:0;
      const localRevision=baseRevision+1;
      const updatedCheck={...check,status,statusDate,operationId,syncRevision:localRevision};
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
       enqueue(stores.syncQueue,{operationId,entityType:'check',entityId:Number(checkId),operationType:'check-status-update',baseRevision,localRevision,payload:{check:updatedCheck,paymentDocument:updatedDoc,invoice}});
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

 function upsertPaymentDocumentAtomic(db,paymentId,replacement,operationId){
  if(!replacement||!operationId)return Promise.reject(new TypeError('Payment document and operationId are required'));
  let result;
  return runAtomic(db,['paymentDocuments','invoices','checks','operationReceipts','syncQueue'],stores=>{
   const receipt=stores.operationReceipts.get(operationId);
   receipt.onsuccess=()=>{
    if(receipt.result){result=receipt.result;return;}
    const commit=(old,doc)=>{
     const finish=(invoice)=>{
      if(invoice)stores.invoices.put(invoice);
      const baseRevision=Number.isInteger(old?.syncRevision)?old.syncRevision:0;
      const localRevision=baseRevision+1;
      const updated={...doc,syncRevision:localRevision};
      const persist=()=>{
       result={paymentId:updated.id??null,invoiceId:invoice?.id??null};
       stores.operationReceipts.put({operationId,paymentId:updated.id??null,invoiceId:invoice?.id??null});
       enqueue(stores.syncQueue,{operationId,entityType:'paymentDocument',entityId:updated.id??('new-'+operationId),operationType:old?'payment-edit':'payment-create',baseRevision,localRevision,payload:{paymentDocument:updated,invoice}});
      };
      if(old) {stores.paymentDocuments.put(updated);persist();}
      else {const addReq=stores.paymentDocuments.add(updated);addReq.onsuccess=()=>{updated.id=addReq.result;persist();};}
      if(updated.checkId!=null){
       const checkReq=stores.checks.get(Number(updated.checkId));
       checkReq.onsuccess=()=>{if(checkReq.result)stores.checks.put({...checkReq.result,amount:updated.amount,number:updated.checkNum||updated.info||checkReq.result.number});};
      }
     };
     if(doc.invoiceId==null){finish(null);return;}
     const invReq=stores.invoices.get(doc.invoiceId);
     invReq.onsuccess=()=>{
      if(!invReq.result){stores.invoices.transaction.abort();return;}
      const docsReq=stores.paymentDocuments.getAll();
      docsReq.onsuccess=()=>{
       const docs=docsReq.result.filter(d=>!old||Number(d.id)!==Number(old.id));
       docs.push(doc);
       const checksReq=stores.checks.getAll();
       checksReq.onsuccess=()=>{
        try{finish(recomputeInvoice(invReq.result,docs,checksReq.result));}
        catch(_){stores.invoices.transaction.abort();}
       };
      };
     };
    };
    if(paymentId==null){commit(null,{...replacement});return;}
    const oldReq=stores.paymentDocuments.get(paymentId);
    oldReq.onsuccess=()=>{const old=oldReq.result;if(!old||old.voided){stores.paymentDocuments.transaction.abort();return;}if(Number(old.invoiceId??0)!==Number(replacement.invoiceId??0)){stores.paymentDocuments.transaction.abort();return;}commit(old,{...old,...replacement,id:old.id});};
   };
  }).then(()=>result);
 }


 function deletePaymentDocumentAtomic(db,paymentId,operationId){
  if(paymentId==null||!operationId)return Promise.reject(new TypeError('Payment id and operationId are required'));
  let result;
  return runAtomic(db,['paymentDocuments','invoices','checks','operationReceipts','syncQueue'],stores=>{
   const receipt=stores.operationReceipts.get(operationId);
   receipt.onsuccess=()=>{
    if(receipt.result){result={...receipt.result,duplicate:true};return;}
    const docReq=stores.paymentDocuments.get(Number(paymentId));
    docReq.onsuccess=()=>{
     const doc=docReq.result;
     if(!doc||doc.voided){stores.paymentDocuments.transaction.abort();return;}
     const commit=(invoice,check)=>{
      stores.paymentDocuments.delete(Number(paymentId));
      if(check)stores.checks.delete(Number(check.id));
      const baseRevision=Number.isInteger(doc.syncRevision)?doc.syncRevision:0;
      const localRevision=baseRevision+1;
      const checkRevision=check?(Number.isInteger(check.syncRevision)?check.syncRevision:0)+1:null;
      const savedInvoice=invoice||null;
      if(savedInvoice)stores.invoices.put(savedInvoice);
      result={paymentId:Number(paymentId),invoiceId:savedInvoice?.id??null,checkId:check?.id??null};
      stores.operationReceipts.put({operationId,paymentId:Number(paymentId),invoiceId:savedInvoice?.id??null,operationType:'payment-delete'});
      enqueue(stores.syncQueue,{operationId,entityType:'paymentDocument',entityId:Number(paymentId),operationType:'payment-delete',baseRevision,localRevision,payload:{id:Number(paymentId),deleted:true,syncRevision:localRevision,invoice:savedInvoice,deletedCheck:check?{id:Number(check.id),deleted:true,syncRevision:checkRevision}:null}});
      if(check)enqueue(stores.syncQueue,{operationId:operationId+'-check-delete',entityType:'check',entityId:Number(check.id),operationType:'check-delete',baseRevision:Number.isInteger(check.syncRevision)?check.syncRevision:0,localRevision:checkRevision,payload:{id:Number(check.id),deleted:true,syncRevision:checkRevision}});
     };
     const checkReq=doc.checkId==null?null:stores.checks.get(Number(doc.checkId));
     const afterCheck=check=>{
      if(doc.invoiceId==null){commit(null,check||null);return;}
      const invReq=stores.invoices.get(Number(doc.invoiceId));
      invReq.onsuccess=()=>{
       if(!invReq.result){stores.invoices.transaction.abort();return;}
       const docsReq=stores.paymentDocuments.getAll();
       docsReq.onsuccess=()=>{
        const checksReq=stores.checks.getAll();
        checksReq.onsuccess=()=>{
         try{
          const docs=docsReq.result.filter(d=>Number(d.id)!==Number(paymentId));
          const checks=checksReq.result.filter(c=>!check||Number(c.id)!==Number(check.id));
          commit(recomputeInvoice(invReq.result,docs,checks),check||null);
         }catch(_){stores.invoices.transaction.abort();}
        };
       };
      };
     };
     if(checkReq)checkReq.onsuccess=()=>afterCheck(checkReq.result||null);
     else afterCheck(null);
    };
   };
  }).then(()=>result);
 }

 return {setCheckStatusAtomic,upsertPaymentDocumentAtomic,deletePaymentDocumentAtomic,recomputeInvoice,recognized};
});

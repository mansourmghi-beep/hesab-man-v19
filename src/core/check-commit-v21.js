(function(root,factory){
 const atomic=typeof module==='object'&&module.exports?require('./atomic-indexeddb'):root.HesabManAtomicIndexedDB;
 const outbox=typeof module==='object'&&module.exports?require('./sync-outbox-v21'):root.HesabManSyncOutbox;
 const api=factory(atomic,outbox);
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManCheckCommit=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(atomic,outbox){
 'use strict';
 const runAtomic=atomic&&atomic.runAtomic,enqueue=outbox&&outbox.enqueue;
 function checkRecognized(doc,checks){
  if(doc.voided)return false;
  if(doc.method!=='check'&&doc.checkId==null)return true;
  const linked=doc.checkId==null?null:checks.find(c=>Number(c.id)===Number(doc.checkId));
  const status=linked?linked.status:doc.checkStatus;
  if(doc.direction==='pay'||doc.invoiceType==='purchase')return !['returned','recalled','voided'].includes(status);
  return status==='paid'||status==='passed';
 }
 function recomputeInvoice(invoice,documents,checks){
  const paidAmount=documents.filter(d=>Number(d.invoiceId)===Number(invoice.id)&&checkRecognized(d,checks))
   .reduce((sum,d)=>sum+Number(d.amount||0),0);
  const total=Number(invoice.total||0);
  const invoicePaid=Math.min(Math.max(0,total),paidAmount);
  return {...invoice,paidAmount:invoicePaid,balance:Math.max(0,total-invoicePaid),settled:invoicePaid>=total-0.0001};
 }
 function commitCheckV21(db,checkId,replacement,party,operationId){
  if(!replacement||!operationId)return Promise.reject(new TypeError('Check and operationId are required'));
  if(checkId==null&&party?.type==='customer')return Promise.reject(new Error('Customer checks are not supported'));
  let result;
  return runAtomic(db,['checks','paymentDocuments','invoices','syncQueue','operationReceipts'],stores=>{
   const rr=stores.operationReceipts.get(operationId);
   rr.onsuccess=()=>{
    if(rr.result){result={...rr.result,duplicate:true};return;}
    const docsReq=stores.paymentDocuments.getAll();
    docsReq.onsuccess=()=>{
     const allDocs=docsReq.result;
     const oldReq=checkId==null?null:stores.checks.get(Number(checkId));
     const apply=old=>{
      if(!old&&replacement.id==null){
       const createReq=stores.checks.add(replacement);
       createReq.onsuccess=()=>{replacement.id=createReq.result;apply(null);};
       return;
      }
      const id=old?.id??replacement.id;
      const linked=allDocs.find(d=>Number(d.checkId)===Number(id))||
       (old?.paymentDocumentId?allDocs.find(d=>Number(d.id)===Number(old.paymentDocumentId)):null);
      const isSupplier=party&&party.type==='supplier';
      const isCustomer=party&&party.type==='customer';
      let doc=linked||null,invoice=null;
      const issueDate=replacement.issueDate||replacement.date||Date.now();
      const dueLabel=replacement.dueDate||'';
      const status=replacement.status||old?.status||'pending';
      const finish=(savedDoc,updatedInvoice=null)=>{
       const baseRevision=Number.isInteger(old?.syncRevision)?old.syncRevision:0,localRevision=baseRevision+1;
       const saved={...(old||{}),...replacement,id,status,syncRevision:localRevision};
       if(savedDoc)saved.paymentDocumentId=savedDoc.id;
       else delete saved.paymentDocumentId;
       stores.checks.put(saved);
       if(updatedInvoice)stores.invoices.put(updatedInvoice);
       result={checkId:id,duplicate:false};
       stores.operationReceipts.put({operationId,checkId:id,operationType:old?'check-update':'check-create'});
       enqueue(stores.syncQueue,{operationId,entityType:'check',entityId:id,operationType:old?'check-update':'check-create',baseRevision,localRevision,payload:{check:saved,paymentDocument:savedDoc,invoice:updatedInvoice}});
      };
      if(doc&&doc.invoiceId!=null&&doc.kind!=='partyPayment'){
       const updatedDoc={...doc,amount:Number(replacement.amount||0),method:'check',checkNum:replacement.number||'',checkDue:dueLabel,date:Number(replacement.date||doc.date||Date.now()),checkId:Number(id),checkStatus:status,checkStatusDate:replacement.statusDate||doc.checkStatusDate||'',note:replacement.note||doc.note||''};
       const invoiceReq=stores.invoices.get(Number(doc.invoiceId));
       invoiceReq.onsuccess=()=>{
        if(!invoiceReq.result){stores.invoices.transaction.abort();return;}
        const checksReq=stores.checks.getAll();
        checksReq.onsuccess=()=>{
         try{
          const updatedChecks=checksReq.result.map(c=>Number(c.id)===Number(id)?{...c,...replacement,id,status}:c);
          const updatedDocs=allDocs.map(d=>Number(d.id)===Number(doc.id)?updatedDoc:d);
          invoice=recomputeInvoice(invoiceReq.result,updatedDocs,updatedChecks);
          stores.paymentDocuments.put(updatedDoc);
          finish(updatedDoc,invoice);
         }catch(_){stores.invoices.transaction.abort();}
        };
       };
       return;
      }
      if(isSupplier||isCustomer){
       const data={kind:'partyPayment',partyId:Number(party.id),partyName:party.name,direction:isSupplier?'pay':'receive',amount:Number(replacement.amount||0),method:'check',date:Number(replacement.date||Date.now()),jalaliDate:issueDate,info:replacement.number||'',note:[replacement.note,dueLabel?'سررسید: '+dueLabel:''].filter(Boolean).join(' · '),invoiceId:null,invoiceType:isSupplier?'purchase':'sale',checkId:Number(id),checkNum:replacement.number||'',checkDue:dueLabel,checkStatus:status,checkStatusDate:replacement.statusDate||''};
       if(doc){doc={...doc,...data};stores.paymentDocuments.put(doc);finish(doc);return;}
       const addReq=stores.paymentDocuments.add(data);
       addReq.onsuccess=()=>{doc={...data,id:addReq.result};finish(doc);};
       return;
      }
      if(doc&&doc.kind==='partyPayment'){stores.paymentDocuments.delete(doc.id);doc=null;}
      finish(doc);
     };
     if(oldReq)oldReq.onsuccess=()=>{if(!oldReq.result){stores.checks.transaction.abort();return;}apply(oldReq.result);};
     else apply(null);
    };
   };
  }).then(()=>result);
 }
 function deleteCheckV21(db,checkId,operationId){
  if(checkId==null||!operationId)return Promise.reject(new TypeError('Check id and operationId are required'));
  let result;
  return runAtomic(db,['checks','paymentDocuments','syncQueue','operationReceipts'],stores=>{
   const rr=stores.operationReceipts.get(operationId);
   rr.onsuccess=()=>{
    if(rr.result){result={...rr.result,duplicate:true};return;}
    const cr=stores.checks.get(Number(checkId));
    cr.onsuccess=()=>{
     const check=cr.result;if(!check){stores.checks.transaction.abort();return;}
     const docs=stores.paymentDocuments.getAll();
     docs.onsuccess=()=>{
      const doc=docs.result.find(d=>Number(d.checkId)===Number(checkId))||
       (check.paymentDocumentId?docs.result.find(d=>Number(d.id)===Number(check.paymentDocumentId)):null);
      if(doc&&doc.kind==='partyPayment')stores.paymentDocuments.delete(doc.id);
      else if(doc){const unlinked={...doc};delete unlinked.checkId;stores.paymentDocuments.put(unlinked);}
      stores.checks.delete(Number(checkId));
      const baseRevision=Number.isInteger(check.syncRevision)?check.syncRevision:0,localRevision=baseRevision+1;
      result={checkId:Number(checkId),duplicate:false};
      stores.operationReceipts.put({operationId,checkId:Number(checkId),operationType:'check-delete'});
      enqueue(stores.syncQueue,{operationId,entityType:'check',entityId:Number(checkId),operationType:'check-delete',baseRevision,localRevision,payload:{id:Number(checkId),deleted:true,syncRevision:localRevision,paymentDocument:doc&&doc.kind==='partyPayment'?{id:doc.id,deleted:true}:doc?{...doc,checkId:null}:null}});
     };
    };
   };
  }).then(()=>result);
 }
 return {commitCheckV21,deleteCheckV21};
});

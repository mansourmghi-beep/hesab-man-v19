(function(root,factory){
 const atomic=typeof module==='object'&&module.exports?require('./atomic-indexeddb'):root.HesabManAtomicIndexedDB;
 const outbox=typeof module==='object'&&module.exports?require('./sync-outbox-v21'):root.HesabManSyncOutbox;
 const api=factory(atomic,outbox);
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManPartyCommit=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(atomic,outbox){
 'use strict';
 const runAtomic=atomic&&atomic.runAtomic,enqueue=outbox&&outbox.enqueue;
 function upsertPartyV21(db,partyId,replacement,operationId){
  if(!replacement||!String(replacement.name||'').trim()||!operationId)return Promise.reject(new TypeError('Party name and operationId are required'));
  let result;
  return runAtomic(db,['parties','syncQueue','operationReceipts'],stores=>{
   const receipt=stores.operationReceipts.get(operationId);
   receipt.onsuccess=()=>{
    if(receipt.result){result={id:receipt.result.partyId,duplicate:true};return;}
    const commit=old=>{
     const baseRevision=Number.isInteger(old?.syncRevision)?old.syncRevision:0,localRevision=baseRevision+1;
     const saved={...(old||{}),...replacement,...(old?{id:old.id}:{}),syncRevision:localRevision};
     const persist=()=>{
      result={id:saved.id,duplicate:false};
      stores.operationReceipts.put({operationId,partyId:saved.id,operationType:old?'party-update':'party-create'});
      enqueue(stores.syncQueue,{operationId,entityType:'party',entityId:saved.id,operationType:old?'party-update':'party-create',baseRevision,localRevision,payload:saved});
     };
     if(old){stores.parties.put(saved);persist();}
     else{const addReq=stores.parties.add(saved);addReq.onsuccess=()=>{saved.id=addReq.result;persist();};}
    };
    if(partyId==null){commit(null);return;}
    const oldReq=stores.parties.get(Number(partyId));
    oldReq.onsuccess=()=>{if(!oldReq.result){stores.parties.transaction.abort();return;}commit(oldReq.result);};
   };
  }).then(()=>result);
 }
 function deletePartyV21(db,partyId,operationId){
  if(partyId==null||!operationId)return Promise.reject(new TypeError('Party id and operationId are required'));
  let result;
  return runAtomic(db,['parties','invoices','paymentDocuments','syncQueue','operationReceipts'],stores=>{
   const receipt=stores.operationReceipts.get(operationId);
   receipt.onsuccess=()=>{
    if(receipt.result){result={...receipt.result,duplicate:true};return;}
    const partyReq=stores.parties.get(Number(partyId));
    partyReq.onsuccess=()=>{
     const party=partyReq.result;if(!party){stores.parties.transaction.abort();return;}
     const invoicesReq=stores.invoices.getAll();
     invoicesReq.onsuccess=()=>{
      const docsReq=stores.paymentDocuments.getAll();
      docsReq.onsuccess=()=>{
       const hasHistory=invoicesReq.result.some(x=>Number(x.partyId)===Number(partyId))||
        docsReq.result.some(x=>Number(x.partyId)===Number(partyId));
       if(hasHistory){stores.parties.transaction.abort();return;}
       const baseRevision=Number.isInteger(party.syncRevision)?party.syncRevision:0,localRevision=baseRevision+1;
       stores.parties.delete(Number(partyId));
       result={id:Number(partyId),duplicate:false};
       stores.operationReceipts.put({operationId,partyId:Number(partyId),operationType:'party-delete'});
       enqueue(stores.syncQueue,{operationId,entityType:'party',entityId:Number(partyId),operationType:'party-delete',baseRevision,localRevision,payload:{id:Number(partyId),deleted:true,syncRevision:localRevision}});
      };
     };
    };
   };
  }).then(()=>result);
 }
 return {upsertPartyV21,deletePartyV21};
});

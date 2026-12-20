(function(root,factory){
 const atomic=typeof module==='object'&&module.exports?require('./atomic-indexeddb'):root.HesabManAtomicIndexedDB;
 const outbox=typeof module==='object'&&module.exports?require('./sync-outbox-v21'):root.HesabManSyncOutbox;
 const api=factory(atomic,outbox);
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManRecordCommit=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(atomic,outbox){
 'use strict';
 const runAtomic=atomic&&atomic.runAtomic, enqueue=outbox&&outbox.enqueue;
 const ALLOWED=new Set(['staffNotes','staffPersonalExpenses','storeExpenses']);
 function upsertRecordV21(db,storeName,record,operationId){
  if(!ALLOWED.has(storeName))return Promise.reject(new TypeError('Unsupported record store'));
  if(!record||typeof record!=='object'||!operationId)return Promise.reject(new TypeError('Record and operationId are required'));
  let result;
  return runAtomic(db,[storeName,'syncQueue','operationReceipts'],stores=>{
   const receipt=stores.operationReceipts.get(operationId);
   receipt.onsuccess=()=>{
    if(receipt.result){result={...receipt.result,duplicate:true};return;}
    const store=stores[storeName],finish=(old,saved)=>{
     const baseRevision=Number.isInteger(old?.syncRevision)?old.syncRevision:0;
     const localRevision=baseRevision+1;
     const payload={...saved,syncRevision:localRevision};
     const persist=()=>{
      result={id:payload.id,storeName,duplicate:false};
      stores.operationReceipts.add({operationId,storeName,recordId:payload.id,operationType:old?'record-update':'record-create'});
      enqueue(stores.syncQueue,{operationId,entityType:storeName,entityId:payload.id,operationType:old?'record-update':'record-create',baseRevision,localRevision,payload});
     };
     if(old){store.put(payload);persist();}
     else{const addReq=store.add(payload);addReq.onsuccess=()=>{if(store.keyPath==='id')payload.id=addReq.result;persist();};}
    };
    if(record.id==null){finish(null,{...record});return;}
    const oldReq=stores[storeName].get(record.id);
    oldReq.onsuccess=()=>{const old=oldReq.result;if(!old){stores[storeName].transaction.abort();return;}finish(old,{...old,...record,id:old.id});};
   };
  }).then(()=>result);
 }
 function deleteRecordV21(db,storeName,id,operationId){
  if(!ALLOWED.has(storeName))return Promise.reject(new TypeError('Unsupported record store'));
  if(id==null||!operationId)return Promise.reject(new TypeError('Record id and operationId are required'));
  let result;
  return runAtomic(db,[storeName,'syncQueue','operationReceipts'],stores=>{
   const receipt=stores.operationReceipts.get(operationId);
   receipt.onsuccess=()=>{
    if(receipt.result){result={...receipt.result,duplicate:true};return;}
    const req=stores[storeName].get(id);
    req.onsuccess=()=>{
     const old=req.result;if(!old){stores[storeName].transaction.abort();return;}
     const baseRevision=Number.isInteger(old.syncRevision)?old.syncRevision:0,localRevision=baseRevision+1;
     stores[storeName].delete(id);
     const payload={id,deleted:true,syncRevision:localRevision};
     result={id,storeName,duplicate:false};
     stores.operationReceipts.add({operationId,storeName,recordId:id,operationType:'record-delete'});
     enqueue(stores.syncQueue,{operationId,entityType:storeName,entityId:id,operationType:'record-delete',baseRevision,localRevision,payload});
    };
   };
  }).then(()=>result);
 }
 return {upsertRecordV21,deleteRecordV21};
});

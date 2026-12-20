(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManSyncOutbox=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const STORE_NAME='syncQueue';
 function createDeviceId(storage){
  const target=storage||(typeof localStorage!=='undefined'?localStorage:null);
  const key='hesab-man-device-id-v1';
  if(target){let id=target.getItem(key);if(!id){id='device-'+(typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));target.setItem(key,id);}return id;}
  return 'device-test';
 }
 function enqueue(store,entry){
  if(!store||typeof store.add!=='function')throw new TypeError('syncQueue object store is required');
  if(!entry||typeof entry.operationId!=='string'||!entry.operationId)throw new TypeError('A stable operationId is required');
  if(!entry.entityType||!entry.entityId||!entry.operationType)throw new TypeError('Entity identity and operation type are required');
  const row={
   operationId:entry.operationId,deviceId:entry.deviceId||createDeviceId(),
   entityType:String(entry.entityType),entityId:String(entry.entityId),entityKey:String(entry.entityType)+':'+String(entry.entityId),
   operationType:String(entry.operationType),payload:entry.payload,
   baseRevision:Number.isInteger(entry.baseRevision)?entry.baseRevision:0,
   localRevision:Number.isInteger(entry.localRevision)?entry.localRevision:1,
   status:'pending',attempts:0,createdAt:entry.createdAt||new Date().toISOString(),
   lastError:null
  };
  return store.add(row);
 }
 function classifyRemote(remote,local){
  if(!remote)return {action:'insert',reason:'remote-missing'};
  const remoteRevision=Number(remote.revision||0);
  const base=Number(local.baseRevision||0);
  if(remoteRevision===base)return {action:'apply',reason:'same-base-revision'};
  if(remote.operationId===local.operationId)return {action:'already-applied',reason:'idempotent-operation'};
  return {action:'conflict',reason:'remote-changed-since-local-base',remoteRevision,baseRevision:base};
 }
 function markConflict(store,id,details){
  const req=store.get(id);
  req.onsuccess=()=>{if(!req.result)return;const row=req.result;row.status='conflict';row.conflict=details;row.lastError='Remote record changed since local base revision';store.put(row);};
  return req;
 }
 return {STORE_NAME,createDeviceId,enqueue,classifyRemote,markConflict};
});

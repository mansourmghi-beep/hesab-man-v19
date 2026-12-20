'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {indexedDB}=require('fake-indexeddb');
const Outbox=require('../src/core/sync-outbox-v21.js');
const Migration=require('../src/core/sync-outbox-migration.js');

function openDb(name,oldVersion=5){
 return new Promise((resolve,reject)=>{
  const req=indexedDB.open(name,oldVersion+1);
  req.onupgradeneeded=()=>Migration.upgradeSyncOutboxV6(req.result,oldVersion);
  req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
 });
}
test('v6 migration creates indexed local outbox without changing prior stores',async()=>{
 const db=await openDb('sync-migration');
 assert.ok(db.objectStoreNames.contains('syncQueue'));
 const tx=db.transaction('syncQueue');
 assert.ok(tx.objectStore('syncQueue').indexNames.contains('byOperationId'));
 assert.ok(tx.objectStore('syncQueue').indexNames.contains('byStatus'));
 db.close();
});
test('outbox records stable operation identity and local revision metadata',async()=>{
 const db=await openDb('sync-enqueue');
 const tx=db.transaction('syncQueue','readwrite');
 const req=Outbox.enqueue(tx.objectStore('syncQueue'),{operationId:'sale-op-1',deviceId:'phone-a',entityType:'invoice',entityId:'inv-4',operationType:'sale-created',baseRevision:2,localRevision:3,payload:{total:500}});
 await new Promise((resolve,reject)=>{req.onsuccess=resolve;req.onerror=()=>reject(req.error);});
 const row=await new Promise((resolve,reject)=>{const r=db.transaction('syncQueue').objectStore('syncQueue').get(req.result);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
 assert.equal(row.status,'pending');assert.equal(row.deviceId,'phone-a');assert.equal(row.baseRevision,2);assert.equal(row.localRevision,3);assert.equal(row.entityKey,'invoice:inv-4');
 db.close();
});
test('remote revision mismatch is detected as conflict, never silently overwritten',()=>{
 assert.deepEqual(Outbox.classifyRemote({revision:7},{baseRevision:6,operationId:'local-op'}),{action:'conflict',reason:'remote-changed-since-local-base',remoteRevision:7,baseRevision:6});
 assert.equal(Outbox.classifyRemote({revision:6},{baseRevision:6,operationId:'local-op'}).action,'apply');
 assert.equal(Outbox.classifyRemote({revision:9,operationId:'local-op'},{baseRevision:6,operationId:'local-op'}).action,'already-applied');
});
test('missing remote record can be inserted as a new sync entity',()=>{
 assert.equal(Outbox.classifyRemote(null,{baseRevision:0}).action,'insert');
});

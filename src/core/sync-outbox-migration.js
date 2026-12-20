(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManSyncOutboxMigration=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 function upgradeSyncOutboxV6(database,oldVersion){
  if(oldVersion>=6||database.objectStoreNames.contains('syncQueue'))return;
  const queue=database.createObjectStore('syncQueue',{keyPath:'id',autoIncrement:true});
  queue.createIndex('byOperationId','operationId',{unique:true});
  queue.createIndex('byStatus','status',{unique:false});
  queue.createIndex('byCreatedAt','createdAt',{unique:false});
  queue.createIndex('byEntity','entityKey',{unique:false});
 }
 return {upgradeSyncOutboxV6};
});

(function(root,factory){
 const atomicApi=typeof module==='object'&&module.exports?require('./atomic-indexeddb.js'):root.HesabManAtomicIndexedDB;
 const api=factory(atomicApi);
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManStockLedgerV21=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(atomicApi){
 'use strict';
 const {runAtomic}=atomicApi||{};
 const AUTHORITY_MIGRATION_ID='stock-ledger-authority-v1';
 function balanceForProduct(movements,productId){
  let balance=0;
  for(const movement of(movements||[])){
   if(Number(movement.productId)!==Number(productId))continue;
   const delta=Number(movement.delta);
   if(!Number.isFinite(delta))throw new Error('Invalid stock movement delta for product '+productId);
   balance+=delta;
  }
  return balance;
 }
 function balancesByProduct(movements){
  const balances=new Map();
  for(const movement of(movements||[])){
   const id=Number(movement.productId),delta=Number(movement.delta);
   if(!Number.isFinite(id)||!Number.isFinite(delta))throw new Error('Invalid stock movement in ledger');
   balances.set(id,(balances.get(id)||0)+delta);
  }
  return balances;
 }
 function applyLedgerBalances(products,movements){
  const balances=balancesByProduct(movements);
  return(products||[]).map(product=>({...product,stock:balances.get(Number(product.id))||0}));
 }
 function ensureLedgerAuthority(db){
  if(typeof runAtomic!=='function')return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
  let result={reconciled:0,duplicate:false};
  return runAtomic(db,['products','stockMovements','operationReceipts'],stores=>{
   const marker=stores.operationReceipts.get(AUTHORITY_MIGRATION_ID);
   marker.onsuccess=()=>{
    if(marker.result){result={reconciled:Number(marker.result.reconciled||0),duplicate:true};return;}
    const productRequest=stores.products.getAll(),movementRequest=stores.stockMovements.getAll();
    let pending=2,products,movements;
    const reconcile=()=>{
     if(--pending!==0)return;
     let balances;
     try{balances=balancesByProduct(movements);}catch(error){marker.transaction.abort();return;}
     for(const product of products){
      const snapshot=Number(product.stock??0);
      if(!Number.isFinite(snapshot)){marker.transaction.abort();return;}
      const ledger=balances.get(Number(product.id))||0,difference=snapshot-ledger;
      if(Math.abs(difference)>0.0000001){
       const operationId=AUTHORITY_MIGRATION_ID+':'+String(product.id);
       stores.stockMovements.add({
        productId:product.id,delta:difference,movementType:'reconciliation',source:'migration',
        sourceId:String(product.id),operationId,createdAt:new Date().toISOString(),
        note:'One-time reconciliation from the legacy product stock snapshot'
       });
       result.reconciled++;
      }
     }
     stores.operationReceipts.add({operationId:AUTHORITY_MIGRATION_ID,operationType:'stock-ledger-authority-migration',reconciled:result.reconciled,createdAt:new Date().toISOString()});
    };
    productRequest.onsuccess=()=>{products=productRequest.result||[];reconcile();};
    movementRequest.onsuccess=()=>{movements=movementRequest.result||[];reconcile();};
   };
  }).then(()=>result);
 }
 return{AUTHORITY_MIGRATION_ID,balanceForProduct,balancesByProduct,applyLedgerBalances,ensureLedgerAuthority};
});
(function(root,factory){let atomic=root&&root.HesabManAtomicIndexedDB,outbox=root&&root.HesabManSyncOutbox,cost=root&&root.HesabManInventoryCost;if(typeof module==='object'&&module.exports){atomic=require('./atomic-indexeddb.js');outbox=require('./sync-outbox-v21.js');cost=require('./inventory-cost-v21.js');}const api=factory(atomic,outbox,cost);if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.HesabManSaleCommit=api;})(typeof globalThis!=='undefined'?globalThis:this,function(atomicApi,outboxApi,costApi){'use strict';const {runAtomic}=atomicApi||{};const {consumeCostLayers,recalculateProduct}=costApi||{};
function commitSaleV21(db,invoice,paymentTemplates,operationId){
 if(typeof runAtomic!=='function')return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
 if(!outboxApi||typeof outboxApi.enqueue!=='function')return Promise.reject(new Error('Sync outbox is unavailable'));
 if(!invoice||invoice.type!=='sale'||!Array.isArray(invoice.items)||!invoice.items.length||!operationId)return Promise.reject(new TypeError('A valid sale invoice and operation ID are required'));
 if(!consumeCostLayers||!recalculateProduct)return Promise.reject(new Error('Inventory cost layer helper unavailable'));
 const lines=invoice.items.map((line,index)=>{const qty=Number(line&&line.qty),productId=line&&line.productId;if(productId==null||!Number.isFinite(qty)||qty<=0)throw new Error('Sale invoice contains an invalid product or quantity');return {...line,productId:Number(productId),qty,lineKey:String(line.lineKey||('line-'+operationId+'-'+index))};});
 const grouped=new Map();for(const line of lines)grouped.set(line.productId,(grouped.get(line.productId)||0)+line.qty);
 const result={invoiceId:null,duplicate:false};
 return runAtomic(db,['products','invoices','stockMovements','operationReceipts','paymentDocuments','syncQueue'],stores=>{
  const receipt=stores.operationReceipts.get(operationId);
  receipt.onsuccess=()=>{
   if(receipt.result){result.invoiceId=receipt.result.invoiceId;result.duplicate=true;return;}
   const ids=[...grouped.keys()],found=new Map();let pending=ids.length;
   const commit=()=>{
    for(const [id,qty] of grouped){const p=found.get(id);if(!p||Number(p.stock||0)<qty){receipt.transaction.abort();return;}}
    const savedLines=[];
    for(const line of lines){const p=found.get(line.productId),allocations=consumeCostLayers(p,line.qty),cost=allocations.reduce((n,a)=>n+a.qty*a.unitCost,0)/line.qty;savedLines.push({...line,costPrice:cost,costAllocations:allocations});}
    for(const p of found.values())stores.products.put(p);
    const saved={...invoice,items:savedLines,createdAt:invoice.createdAt||new Date().toISOString(),syncRevision:1};
    const add=stores.invoices.add(saved);
    add.onsuccess=()=>{
     const invoiceId=add.result;result.invoiceId=invoiceId;
     for(const [productId,qty] of grouped)stores.stockMovements.add({productId,delta:-qty,movementType:'sale',source:'invoice',sourceId:String(invoiceId),operationId,createdAt:new Date().toISOString(),note:'Sale invoice stock-out'});
     for(const template of(paymentTemplates||[]))stores.paymentDocuments.add({...template,invoiceId,invoiceType:'sale',partyId:invoice.partyId||null,partyName:invoice.partyName||'',date:template.date||invoice.date,balance:Number(invoice.total||0)-Number(invoice.paidAmount||0)});
     outboxApi.enqueue(stores.syncQueue,{operationId,entityType:'invoice',entityId:invoiceId,operationType:'sale',payload:{...saved,id:invoiceId},baseRevision:0,localRevision:1});
     stores.operationReceipts.add({operationId,operationType:'sale',invoiceId,createdAt:new Date().toISOString()});
    };
   };
   for(const id of ids){const req=stores.products.get(id);req.onsuccess=()=>{if(req.result)found.set(id,recalculateProduct(req.result));pending--;if(!pending){if(ids.some(x=>!found.has(x))){receipt.transaction.abort();return;}commit();}};}
  };
  return result;
 }).then(()=>result);
}
return {commitSaleV21};});
(function(root,factory){let atomic=root&&root.HesabManAtomicIndexedDB,outbox=root&&root.HesabManSyncOutbox,cost=root&&root.HesabManInventoryCost;if(typeof module==='object'&&module.exports){atomic=require('./atomic-indexeddb.js');outbox=require('./sync-outbox-v21.js');cost=require('./inventory-cost-v21.js');}const api=factory(atomic,outbox,cost);if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.HesabManPurchaseCommit=api;})(typeof globalThis!=='undefined'?globalThis:this,function(atomicApi,outboxApi,costApi){'use strict';const {runAtomic}=atomicApi||{};const {addCostLayer,recalculateProduct}=costApi||{};
function commitPurchaseV21(db,invoice,paymentTemplates,operationId){
 if(typeof runAtomic!=='function')return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
 if(!outboxApi||typeof outboxApi.enqueue!=='function')return Promise.reject(new Error('Sync outbox is unavailable'));
 if(!invoice||invoice.type!=='purchase'||!Array.isArray(invoice.items)||!invoice.items.length||!operationId)return Promise.reject(new TypeError('A valid purchase invoice and operation ID are required'));
 if(!addCostLayer||!recalculateProduct)return Promise.reject(new Error('Inventory cost layer helper unavailable'));
 const factor=Number(invoice.subtotal)>0?Math.max(0,1-Math.max(0,Number(invoice.discountAmount||0))/Number(invoice.subtotal)):1;
 const lines=invoice.items.map((line,index)=>{const qty=Number(line&&line.qty),productId=line&&line.productId,raw=Number(line&& (line.costPrice??line.price??0));if(productId==null||!Number.isFinite(qty)||qty<=0||!Number.isFinite(raw)||raw<0)throw new Error('Purchase invoice contains an invalid product, quantity or unit cost');return {...line,productId,qty,unitCost:raw*factor,costLayerId:'purchase-'+operationId+'-'+index,lineKey:String(line.lineKey||('line-'+operationId+'-'+index))};});
 const result={invoiceId:null,duplicate:false};
 return runAtomic(db,['products','invoices','stockMovements','operationReceipts','paymentDocuments','checks','syncQueue'],stores=>{
  const receipt=stores.operationReceipts.get(operationId);
  receipt.onsuccess=()=>{
   if(receipt.result){result.invoiceId=receipt.result.invoiceId;result.duplicate=true;return;}
   const ids=[...new Set(lines.map(x=>Number(x.productId)))],found=new Map();let pending=ids.length;
   const commit=()=>{
    for(const line of lines){const p=found.get(Number(line.productId));if(!p){receipt.transaction.abort();return;}addCostLayer(p,{layerId:line.costLayerId,qty:line.qty,unitCost:line.unitCost,sourceType:'purchase',sourceId:operationId,sourceLineKey:line.lineKey,createdAt:new Date().toISOString()});}
    for(const p of found.values())stores.products.put(p);
    const saved={...invoice,items:lines.map(({unitCost,...line})=>({...line,costPrice:unitCost})),createdAt:invoice.createdAt||new Date().toISOString(),syncRevision:1};
    const add=stores.invoices.add(saved);
    add.onsuccess=()=>{
     const invoiceId=add.result;result.invoiceId=invoiceId;
     for(const line of lines)stores.stockMovements.add({productId:line.productId,delta:line.qty,movementType:'purchase',source:'invoice',sourceId:String(invoiceId),operationId,createdAt:new Date().toISOString(),note:'Purchase invoice stock-in',unitCost:line.unitCost,costLayerId:line.costLayerId});
     for(const template of(paymentTemplates||[])){
      const payment={...template,invoiceId,invoiceType:'purchase',direction:'pay',partyId:invoice.partyId||null,partyName:invoice.partyName||'',date:template.date||invoice.date,balance:Math.max(0,Number(invoice.total||0)-Math.min(Number(invoice.total||0),Number(invoice.paidAmount||0)))};
      if(template.method==='check'){
       const check={amount:Number(template.amount||0),partyId:invoice.partyId||null,partyName:invoice.partyName||'',number:String(template.checkNum||template.number||''),issueDate:template.issueDate||template.jalaliDate||'',dueDate:template.checkDue||template.dueDate||'',date:Number(template.date||invoice.date||Date.now()),note:template.note||'',status:'pending',statusDate:'',direction:'pay',invoiceId,invoiceType:'purchase'};
       const cr=stores.checks.add(check);cr.onsuccess=()=>{const checkId=cr.result;const pr=stores.paymentDocuments.add({...payment,checkId,checkStatus:'pending'});pr.onsuccess=()=>stores.checks.put({...check,id:checkId,paymentDocumentId:pr.result});};
      }else stores.paymentDocuments.add(payment);
     }
     outboxApi.enqueue(stores.syncQueue,{operationId,entityType:'invoice',entityId:invoiceId,operationType:'purchase',payload:{...saved,id:invoiceId},baseRevision:0,localRevision:1});
     stores.operationReceipts.add({operationId,operationType:'purchase',invoiceId,createdAt:new Date().toISOString()});
    };
   };
   for(const id of ids){const req=stores.products.get(id);req.onsuccess=()=>{if(req.result){const p=recalculateProduct(req.result);found.set(id,p);}pending--;if(!pending){if(ids.some(x=>!found.has(x))){receipt.transaction.abort();return;}commit();}};}
  };
  return result;
 }).then(()=>result);
}
return {commitPurchaseV21};});
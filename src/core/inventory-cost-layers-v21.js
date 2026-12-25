(function(root,factory){
 let atomicApi=root&&root.HesabManAtomicIndexedDB;
 let stockLedgerApi=root&&root.HesabManStockLedgerV21;
 if(typeof module==='object'&&module.exports){atomicApi=require('./atomic-indexeddb.js');stockLedgerApi=require('./stock-ledger-v21.js');}
 const api=factory(atomicApi,stockLedgerApi);
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManInventoryCostLayersV21=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(atomicApi,stockLedgerApi){
 'use strict';
 const {runAtomic}=atomicApi||{};
 const {balancesByProduct}=stockLedgerApi||{};
 const EPS=0.0000001;
 function layerValue(layers,productId){
  return(layers||[]).filter(x=>Number(x.productId)===Number(productId)&&Number(x.remainingQty)>EPS)
   .reduce((sum,x)=>sum+Number(x.remainingQty)*Number(x.unitCost||0),0);
 }
 function layerQuantity(layers,productId){
  return(layers||[]).filter(x=>Number(x.productId)===Number(productId))
   .reduce((sum,x)=>sum+Number(x.remainingQty||0),0);
 }
 function costOfAllocations(allocations){
  let qty=0,totalCost=0;
  for(const a of(allocations||[])){const q=Number(a.qty||0),c=Number(a.unitCost||0);qty+=q;totalCost+=q*c;}
  return{qty,totalCost,unitCost:qty>EPS?totalCost/qty:0};
 }
 function allocateCheapest(layers,productId,quantity){
  let needed=Number(quantity);
  if(!Number.isFinite(needed)||needed<0)throw new TypeError('Invalid inventory allocation quantity');
  const candidates=(layers||[]).filter(x=>Number(x.productId)===Number(productId)&&Number(x.remainingQty)>EPS)
   .sort((a,b)=>Number(a.unitCost||0)-Number(b.unitCost||0)||String(a.createdAt||'').localeCompare(String(b.createdAt||''))||String(a.id).localeCompare(String(b.id)));
  const allocations=[];
  for(const layer of candidates){
   if(needed<=EPS)break;
   const available=Number(layer.remainingQty||0),take=Math.min(available,needed);
   if(take<=EPS)continue;
   layer.remainingQty=available-take;
   allocations.push({layerId:layer.id,qty:take,unitCost:Number(layer.unitCost||0)});
   needed-=take;
  }
  if(needed>EPS)throw new Error('Insufficient actual-cost inventory layers for product '+productId);
  return allocations;
 }
 function restoreAllocations(layers,allocations){
  for(const allocation of(allocations||[])){
   const layer=(layers||[]).find(x=>String(x.id)===String(allocation.layerId));
   if(!layer)throw new Error('Cost layer not found: '+allocation.layerId);
   const qty=Number(allocation.qty||0);
   if(!Number.isFinite(qty)||qty<0)throw new Error('Invalid cost layer restoration quantity');
   layer.remainingQty=Number(layer.remainingQty||0)+qty;
  }
 }
 function consumeAllocations(layers,allocations){
  for(const allocation of(allocations||[])){
   const layer=(layers||[]).find(x=>String(x.id)===String(allocation.layerId));
   if(!layer)throw new Error('Cost layer not found: '+allocation.layerId);
   const qty=Number(allocation.qty||0),available=Number(layer.remainingQty||0);
   if(!Number.isFinite(qty)||qty<0||available+EPS<qty)throw new Error('Insufficient quantity in cost layer '+allocation.layerId);
   layer.remainingQty=available-qty;
  }
 }
 function addIncomingStock(layers,productId,quantity,unitCost,metadata,layerId){
  let remaining=Number(quantity),cost=Number(unitCost);
  if(!Number.isFinite(remaining)||remaining<0||!Number.isFinite(cost)||cost<0)throw new TypeError('Invalid incoming inventory layer');
  const created=[];
  const deficits=(layers||[]).filter(x=>Number(x.productId)===Number(productId)&&Number(x.remainingQty)<-EPS)
   .sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||''))||String(a.id).localeCompare(String(b.id)));
  for(const layer of deficits){
   if(remaining<=EPS)break;
   const deficit=-Number(layer.remainingQty),take=Math.min(deficit,remaining);
   layer.remainingQty=Number(layer.remainingQty)+take;
   remaining-=take;
  }
  if(remaining>EPS){
   const id=layerId||('layer:'+String(metadata&&metadata.operationId||'manual')+':'+String(productId)+':'+String((layers||[]).length));
   if((layers||[]).some(x=>String(x.id)===String(id)))throw new Error('Duplicate cost layer id '+id);
   const layer={id,productId:Number(productId),unitCost:cost,initialQty:remaining,remainingQty:remaining,
    sourceType:metadata&&metadata.sourceType||'adjustment',sourceInvoiceId:metadata&&metadata.sourceInvoiceId||null,
    sourceOperationId:metadata&&metadata.operationId||'',sourceLineIndex:(metadata&&metadata.sourceLineIndex)??null,
    createdAt:metadata&&metadata.createdAt||new Date().toISOString(),note:metadata&&metadata.note||''};
   layers.push(layer);created.push(layer);
  }
  return{createdLayers:created,unlayeredQty:remaining<=EPS?0:remaining};
 }
 function applyProductCostFields(product,layers,stock){
  const qty=Number(stock),value=layerValue(layers,product.id);
  product.stock=qty;product.inventoryValue=value;product.averageCost=qty>EPS?value/qty:0;
  return product;
 }
 function ensureCostLayers(db){
  if(typeof runAtomic!=='function'||typeof balancesByProduct!=='function')return Promise.reject(new Error('Cost-layer migration dependencies unavailable'));
  let result={created:0,reconciled:0,duplicate:false};
  return runAtomic(db,['products','stockMovements','inventoryCostLayers','operationReceipts'],stores=>{
   const marker=stores.operationReceipts.get('inventory-cost-layers-v1');
   marker.onsuccess=()=>{
    if(marker.result){result={created:Number(marker.result.created||0),reconciled:Number(marker.result.reconciled||0),duplicate:true};return;}
    const pr=stores.products.getAll(),mr=stores.stockMovements.getAll(),lr=stores.inventoryCostLayers.getAll();
    let pending=3,products,movements,layers;
    const finish=()=>{
     if(--pending!==0)return;
     let balances;
     try{balances=balancesByProduct(movements);}catch(_){marker.transaction.abort();return;}
     for(const product of products){
      const stock=balances.get(Number(product.id))||0;
      let productLayers=layers.filter(x=>Number(x.productId)===Number(product.id));
      if(!productLayers.length&&Math.abs(stock)>EPS){
       const raw=Number(product.averageCost??product.buyPrice??0),unitCost=Number.isFinite(raw)&&raw>=0?raw:0;
       const added=addIncomingStock(layers,product.id,Math.abs(stock),unitCost,{sourceType:stock<0?'opening-deficit':'opening',note:'Opening inventory cost layer migrated from legacy stock'},'opening:'+String(product.id));
       if(stock<0&&added.createdLayers.length)added.createdLayers[0].remainingQty=-Math.abs(stock);
       result.created+=added.createdLayers.length;
       productLayers=layers.filter(x=>Number(x.productId)===Number(product.id));
      }
      const layerQty=layerQuantity(layers,product.id),difference=stock-layerQty;
      if(Math.abs(difference)>EPS){
       const raw=Number(product.averageCost??product.buyPrice??0),unitCost=Number.isFinite(raw)&&raw>=0?raw:0;
       if(difference>0){
        const added=addIncomingStock(layers,product.id,difference,unitCost,{sourceType:'reconciliation',note:'One-time reconciliation to stock movement balance'},'reconcile:'+String(product.id));
        result.created+=added.createdLayers.length;
       }else{
        try{const allocations=allocateCheapest(layers,product.id,-difference);result.reconciled+=allocations.length;}
        catch(_){marker.transaction.abort();return;}
       }
       result.reconciled++;
      }
      applyProductCostFields(product,layers,stock);
      stores.products.put(product);
     }
     stores.operationReceipts.add({operationId:'inventory-cost-layers-v1',operationType:'inventory-cost-layer-migration',created:Number(result.created),reconciled:Number(result.reconciled),createdAt:new Date().toISOString()});
    };
    pr.onsuccess=()=>{products=pr.result||[];finish();};
    mr.onsuccess=()=>{movements=mr.result||[];finish();};
    lr.onsuccess=()=>{layers=lr.result||[];finish();};
   };
  }).then(()=>result);
 }
 return{EPS,layerValue,layerQuantity,costOfAllocations,allocateCheapest,restoreAllocations,consumeAllocations,addIncomingStock,applyProductCostFields,ensureCostLayers};
});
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
  const rows=allocations||[];let qty=0,totalCost=0;
  for(const a of rows){const q=Number(a.qty||0),c=Number(a.unitCost||0);qty+=q;totalCost+=q*c;}
  const unitCosts=new Set(rows.map(a=>Number(a.unitCost)));
  return{qty,totalCost,unitCost:unitCosts.size===1?Number(rows[0].unitCost):null};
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
 function buildSaleReturnAllocations(layers,originalInvoice,allInvoices,productId,quantity,operationId,lineIndex,excludeReturnId){
  let needed=Number(quantity);
  if(!Number.isFinite(needed)||needed<=0)throw new TypeError('Invalid sale return quantity');
  const originals=(originalInvoice.items||[]).filter(x=>Number(x.productId)===Number(productId)).flatMap(x=>Array.isArray(x.costAllocations)?x.costAllocations:[]);
  if(!originals.length){
   const originalLine=(originalInvoice.items||[]).find(x=>Number(x.productId)===Number(productId));
   const fallbackCost=Number(originalLine&&originalLine.costPrice||0);
   const id='sale-return:'+String(operationId)+':'+String(lineIndex);
   const added=addIncomingStock(layers,productId,needed,fallbackCost,{sourceType:'sale-return',sourceInvoiceId:null,operationId,sourceLineIndex:lineIndex,note:'Legacy sale return cost layer'},id);
   const allocations=added.createdLayers.map(x=>({layerId:x.id,qty:Number(x.initialQty||0),unitCost:Number(x.unitCost||0)}));
   if(costOfAllocations(allocations).qty+EPS<needed)throw new Error('Legacy return could not be represented in cost layers');
   return allocations;
  }
  const returnedByLayer=new Map(),legacyByProduct=new Map();
  for(const row of(allInvoices||[])){
   if(row.voided||Number(row.originalInvoiceId)!==Number(originalInvoice.id)||row.type!=='saleReturn'||Number(row.id)===Number(excludeReturnId))continue;
   for(const line of(row.items||[])){
    if(Number(line.productId)!==Number(productId))continue;
    const allocations=Array.isArray(line.costAllocations)?line.costAllocations:[];
    if(allocations.length)for(const a of allocations)returnedByLayer.set(String(a.layerId),(returnedByLayer.get(String(a.layerId))||0)+Number(a.qty||0));
    else legacyByProduct.set(Number(productId),(legacyByProduct.get(Number(productId))||0)+Number(line.qty||0));
   }
  }
  let legacySkip=legacyByProduct.get(Number(productId))||0;
  const allocations=[];
  for(const original of originals){
   if(needed<=EPS)break;
   const key=String(original.layerId),originalQty=Number(original.qty||0);
   let available=Math.max(0,originalQty-(returnedByLayer.get(key)||0));
   if(legacySkip>EPS){const skip=Math.min(available,legacySkip);available-=skip;legacySkip-=skip;returnedByLayer.set(key,(returnedByLayer.get(key)||0)+skip);}
   const take=Math.min(available,needed);
   if(take>EPS){allocations.push({layerId:original.layerId,qty:take,unitCost:Number(original.unitCost||0)});returnedByLayer.set(key,(returnedByLayer.get(key)||0)+take);needed-=take;}
  }
  if(needed>EPS)throw new Error('Return exceeds unreturned original sale cost allocations');
  restoreAllocations(layers,allocations);
  return allocations;
 }
 function buildPurchaseReturnAllocations(layers,originalInvoice,productId,quantity){
  const qty=Number(quantity);
  if(!Number.isFinite(qty)||qty<=0)throw new TypeError('Invalid purchase return quantity');
  const originals=(originalInvoice.items||[]).filter(x=>Number(x.productId)===Number(productId)).flatMap(x=>Array.isArray(x.costAllocations)?x.costAllocations:(x.costLayerId?[{layerId:x.costLayerId,qty:Number(x.layeredQty??x.qty),unitCost:Number(x.costPrice||0)}]:[]));
  let allocations=[];
  if(originals.length){
   let needed=qty;
   for(const original of originals){
    if(needed<=EPS)break;
    const layer=(layers||[]).find(x=>String(x.id)===String(original.layerId));
    if(!layer)throw new Error('Original purchase cost layer is missing');
    const take=Math.min(Math.max(0,Number(layer.remainingQty||0)),Number(original.qty||0),needed);
    if(take>EPS){allocations.push({layerId:layer.id,qty:take,unitCost:Number(layer.unitCost??original.unitCost??0)});needed-=take;}
   }
   if(needed>EPS)throw new Error('Original purchase layer no longer contains enough stock to return');
   consumeAllocations(layers,allocations);
  }else{
   allocations=allocateCheapest(layers,productId,qty);
  }
  return allocations;
 }
 function applyInvoiceLifecycleCostLayers({kind,oldInvoice,replacement,cascadeReturns,allInvoices,layers,operationId}){
  const type=oldInvoice&&oldInvoice.type;
  const originalForReturn=(returnInvoice)=>(allInvoices||[]).find(x=>Number(x.id)===Number(returnInvoice.originalInvoiceId));
  const consumeLegacy=(items,sourceTag)=>{
   for(let i=0;i<(items||[]).length;i++){
    const item=items[i],allocations=Array.isArray(item.costAllocations)?item.costAllocations:[];
    if(allocations.length)consumeAllocations(layers,allocations);
    else consumeAllocations(layers,allocateCheapest(layers,Number(item.productId),Number(item.qty||0)));
   }
  };
  const restoreLegacy=(items,sourceTag)=>{
   for(let i=0;i<(items||[]).length;i++){
    const item=items[i],allocations=Array.isArray(item.costAllocations)?item.costAllocations:[];
    if(allocations.length)restoreAllocations(layers,allocations);
    else addIncomingStock(layers,Number(item.productId),Number(item.qty||0),Number(item.costPrice||0),
     {sourceType:'lifecycle-restore',operationId,note:sourceTag+' restored from legacy invoice'},
     'lifecycle-restore:'+String(operationId)+':'+String(sourceTag)+':'+String(i));
   }
  };
  if(kind==='void'){
   if(type==='sale'){
    restoreLegacy(oldInvoice.items,'sale-void');
    for(const row of(cascadeReturns||[]))consumeLegacy(row.items,'sale-return-void');
   }else if(type==='purchase'){
    for(const item of(oldInvoice.items||[])){
     const allocations=Array.isArray(item.costAllocations)?item.costAllocations:[];
     if(allocations.length){consumeAllocations(layers,allocations);continue;}
     const pid=Number(item.productId),qty=Number(item.qty||0),recordedCost=Number(item.costPrice??item.price??0);
     const beforeValue=layerValue(layers,pid);
     allocateCheapest(layers,pid,qty);
     const targetValue=beforeValue-qty*recordedCost,afterValue=layerValue(layers,pid),remainingQty=layerQuantity(layers,pid);
     const correction=targetValue-afterValue;
     if(Math.abs(correction)>EPS){
      const candidates=layers.filter(x=>Number(x.productId)===pid&&Number(x.remainingQty)>EPS);
      if(!candidates.length||targetValue<-EPS)throw new Error('Legacy purchase void cannot preserve inventory cost value');
      const layer=candidates.sort((a,b)=>Number(b.remainingQty)-Number(a.remainingQty))[0];
      const nextCost=Number(layer.unitCost||0)+correction/Number(layer.remainingQty);
      if(nextCost<-EPS)throw new Error('Legacy purchase void would create a negative cost layer');
      layer.unitCost=Math.max(0,nextCost);
     }
    }
   }else if(type==='saleReturn')consumeLegacy(oldInvoice.items,'sale-return-void');
   else if(type==='purchaseReturn')restoreLegacy(oldInvoice.items,'purchase-return-void');
   return{replacementItems:null};
  }
  if(kind!=='edit'||!replacement||!Array.isArray(replacement.items))throw new Error('Unsupported cost-layer lifecycle operation');
  if(type==='sale'){
   const activeReturns=(allInvoices||[]).filter(x=>!x.voided&&Number(x.originalInvoiceId)===Number(oldInvoice.id)&&x.type==='saleReturn');
   const returnedByLayer=new Map(),returnedQtyByProduct=new Map(),legacyReturnsByProduct=new Map();
   for(const row of activeReturns)for(const item of(row.items||[])){
    const pid=Number(item.productId);
    returnedQtyByProduct.set(pid,(returnedQtyByProduct.get(pid)||0)+Number(item.qty||0));
    const allocations=Array.isArray(item.costAllocations)?item.costAllocations:[];
    if(allocations.length)for(const allocation of allocations)returnedByLayer.set(String(allocation.layerId),(returnedByLayer.get(String(allocation.layerId))||0)+Number(allocation.qty||0));
    else legacyReturnsByProduct.set(pid,(legacyReturnsByProduct.get(pid)||0)+Number(item.qty||0));
   }
   const oldByProduct=new Map(),newByProduct=new Map();
   for(const item of(oldInvoice.items||[])){const id=Number(item.productId);if(!oldByProduct.has(id))oldByProduct.set(id,[]);oldByProduct.get(id).push(item);}
   for(const item of(replacement.items||[])){const id=Number(item.productId);if(!newByProduct.has(id))newByProduct.set(id,[]);newByProduct.get(id).push(item);}
   const productInfo=new Map(),allIds=new Set([...oldByProduct.keys(),...newByProduct.keys()]);
   for(const pid of allIds){
    const oldItems=oldByProduct.get(pid)||[],newItems=newByProduct.get(pid)||[];
    const oldQty=oldItems.reduce((n,x)=>n+Number(x.qty||0),0),newQty=newItems.reduce((n,x)=>n+Number(x.qty||0),0);
    const returnedQty=returnedQtyByProduct.get(pid)||0;
    if(newQty+EPS<returnedQty)throw new Error('Edited sale quantity is below already returned quantity');
    let allocations=oldItems.flatMap(x=>Array.isArray(x.costAllocations)?x.costAllocations.map(v=>({...v})):[]);
    if(!allocations.length&&oldQty>EPS){
     if(returnedQty>EPS)throw new Error('Legacy sale with existing returns cannot be safely re-costed');
     const oldCost=oldItems.reduce((n,x)=>n+Number(x.qty||0)*Number(x.costPrice||0),0)/oldQty;
     const id='legacy-sale:'+String(oldInvoice.id)+':'+String(operationId)+':'+String(pid);
     layers.push({id,productId:pid,unitCost:oldCost,initialQty:oldQty,remainingQty:0,sourceType:'legacy-sale-snapshot',sourceInvoiceId:oldInvoice.id,sourceOperationId:operationId,createdAt:new Date().toISOString()});
     allocations=[{layerId:id,qty:oldQty,unitCost:oldCost}];
    }
    if(legacyReturnsByProduct.get(pid)>EPS)throw new Error('Legacy sale return allocation is missing; source invoice edit is blocked to protect cost history');
    if(newQty>oldQty+EPS){
     allocations=allocations.concat(allocateCheapest(layers,pid,newQty-oldQty));
    }else if(newQty<oldQty-EPS){
     let remove=oldQty-newQty;
     const candidates=allocations.slice().sort((x,y)=>Number(y.unitCost||0)-Number(x.unitCost||0));
     for(const allocation of candidates){
      if(remove<=EPS)break;
      const returned=returnedByLayer.get(String(allocation.layerId))||0;
      const unreturned=Math.max(0,Number(allocation.qty||0)-returned);
      const take=Math.min(remove,unreturned);
      if(take>EPS){restoreAllocations(layers,[{layerId:allocation.layerId,qty:take,unitCost:allocation.unitCost}]);allocation.qty-=take;remove-=take;}
     }
     if(remove>EPS)throw new Error('Sale quantity cannot be reduced below already returned or unavailable cost allocations');
     allocations=allocations.filter(x=>Number(x.qty)>EPS);
    }
    const cost=costOfAllocations(allocations),unitCosts=new Set(allocations.map(x=>Number(x.unitCost)));
    productInfo.set(pid,{allocations,costTotal:cost.totalCost,unitCost:unitCosts.size===1?Number(allocations[0].unitCost):null});
   }
   const assigned=new Set(),items=(replacement.items||[]).map(item=>{
    const pid=Number(item.productId),info=productInfo.get(pid);
    if(!info)return{...item,costPrice:0,costAllocations:[]};
    const first=!assigned.has(pid);assigned.add(pid);
    return{...item,costPrice:first?info.unitCost:null,costTotal:first?info.costTotal:0,costAllocations:first?info.allocations:[]};
   });
   return{replacementItems:items};
  }
  if(type==='purchase'){
   const resultItems=[],processedNew=new Set(),max=Math.max((oldInvoice.items||[]).length,(replacement.items||[]).length);
   const processLine=(oldItem,newItem,index)=>{
    const source=newItem||oldItem,pid=Number(source.productId);
    const oldQty=oldItem?Number(oldItem.qty||0):0,newQty=newItem?Number(newItem.qty||0):0;
    const oldAlloc=oldItem&&Array.isArray(oldItem.costAllocations)?oldItem.costAllocations.map(x=>({...x})):[];
    const rawCost=newItem?(newItem.costPrice??newItem.price??((oldItem&&oldItem.costPrice)??0)):((oldItem&&oldItem.costPrice)??0);
    const newCost=Number(rawCost);
    if(!Number.isFinite(newCost)||newCost<0)throw new Error('Invalid edited purchase unit cost');
    let allocations=oldAlloc;
    if(oldAlloc.length){
     let used=0;
     for(const allocation of oldAlloc){
      const layer=layers.find(x=>String(x.id)===String(allocation.layerId));
      if(!layer)throw new Error('Purchase cost layer missing');
      used+=Math.max(0,Number(allocation.qty||0)-Number(layer.remainingQty||0));
     }
     if(newQty+EPS<used)throw new Error('Purchase quantity cannot be reduced below quantities already consumed or returned');
     const delta=newQty-oldQty;
     if(delta>EPS){
      const added=addIncomingStock(layers,pid,delta,newCost,{sourceType:'purchase-edit',operationId,sourceLineIndex:index,note:'Additional quantity from edited purchase'},'purchase-edit:'+String(operationId)+':'+String(index));
      allocations=allocations.concat(added.createdLayers.map(x=>({layerId:x.id,qty:Number(x.initialQty||0),unitCost:newCost})));
     }else if(delta<-EPS){
      let remove=-delta;
      const candidates=allocations.slice().sort((x,y)=>Number(y.unitCost||0)-Number(x.unitCost||0));
      for(const allocation of candidates){
       if(remove<=EPS)break;
       const layer=layers.find(x=>String(x.id)===String(allocation.layerId));
       const take=Math.min(remove,Math.max(0,Number(layer.remainingQty||0)),Number(allocation.qty||0));
       if(take>EPS){layer.remainingQty-=take;layer.initialQty=Math.max(0,Number(layer.initialQty||0)-take);allocation.qty-=take;remove-=take;}
      }
      if(remove>EPS)throw new Error('Edited purchase cannot remove stock already sold or returned');
      allocations=allocations.filter(x=>Number(x.qty)>EPS);
     }
     for(const allocation of allocations){
      const layer=layers.find(x=>String(x.id)===String(allocation.layerId));
      if(layer){layer.unitCost=newCost;allocation.unitCost=newCost;}
     }
    }else{
     const delta=newQty-oldQty;
     if(delta>EPS){
      const added=addIncomingStock(layers,pid,delta,newCost,{sourceType:'purchase-edit',operationId,sourceLineIndex:index,note:'Additional quantity from legacy purchase edit'},'purchase-edit:'+String(operationId)+':'+String(index));
      allocations=added.createdLayers.map(x=>({layerId:x.id,qty:Number(x.initialQty||0),unitCost:newCost}));
     }else if(delta<-EPS){allocateCheapest(layers,pid,-delta);allocations=[];}
    }
    if(newItem){
     processedNew.add(index);
     resultItems[index]={...newItem,costPrice:newCost,costTotal:newQty*newCost,costAllocations:allocations,costLayerId:allocations[0]?.layerId||null,layeredQty:allocations.reduce((n,x)=>n+Number(x.qty||0),0)};
    }
   };
   for(let i=0;i<(oldInvoice.items||[]).length;i++){
    const oldItem=oldInvoice.items[i],candidate=replacement.items[i],same=!!candidate&&Number(candidate.productId)===Number(oldItem.productId);
    processLine(oldItem,same?candidate:null,i);
   }
   for(let i=0;i<(replacement.items||[]).length;i++)if(!processedNew.has(i))processLine(null,replacement.items[i],i);
   return{replacementItems:resultItems.filter(Boolean)};
  }
  if(type==='saleReturn'){
   consumeLegacy(oldInvoice.items,'sale-return-edit-reversal');
   const original=originalForReturn(oldInvoice);if(!original||original.voided)throw new Error('Original sale invoice is unavailable');
   const items=(replacement.items||[]).map((item,index)=>{
    const allocations=buildSaleReturnAllocations(layers,original,allInvoices,Number(item.productId),Number(item.qty),operationId,index,oldInvoice.id);
    const cost=costOfAllocations(allocations),unitCosts=new Set(allocations.map(x=>Number(x.unitCost)));
    return{...item,costAllocations:allocations,costPrice:unitCosts.size===1?Number(allocations[0].unitCost):null,costTotal:cost.totalCost};
   });
   return{replacementItems:items};
  }
  if(type==='purchaseReturn'){
   restoreLegacy(oldInvoice.items,'purchase-return-edit-reversal');
   const original=originalForReturn(oldInvoice);if(!original||original.voided)throw new Error('Original purchase invoice is unavailable');
   const items=(replacement.items||[]).map(item=>{
    const allocations=buildPurchaseReturnAllocations(layers,original,Number(item.productId),Number(item.qty));
    const cost=costOfAllocations(allocations),unitCosts=new Set(allocations.map(x=>Number(x.unitCost)));
    return{...item,costAllocations:allocations,costPrice:unitCosts.size===1?Number(allocations[0].unitCost):null,costTotal:cost.totalCost};
   });
   return{replacementItems:items};
  }
  throw new Error('Unsupported invoice type for cost-layer lifecycle');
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
      for(const layer of layers)if(Number(layer.productId)===Number(product.id))stores.inventoryCostLayers.put(layer);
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
 return{EPS,layerValue,layerQuantity,costOfAllocations,allocateCheapest,restoreAllocations,consumeAllocations,addIncomingStock,applyProductCostFields,buildSaleReturnAllocations,buildPurchaseReturnAllocations,applyInvoiceLifecycleCostLayers,ensureCostLayers};
});
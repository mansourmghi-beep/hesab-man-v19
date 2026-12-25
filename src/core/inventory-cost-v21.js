(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManInventoryCost=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 function validQty(v){const n=Number(v);return Number.isFinite(n)&&n>0?n:0;}
 function validCost(v){const n=Number(v);return Number.isFinite(n)&&n>=0?n:0;}
 function normalizeCostLayers(product){
  const p=product||{};
  if(Array.isArray(p.costLayers)){
   return p.costLayers.map((x,i)=>({layerId:String(x.layerId||('layer-'+i)),qty:validQty(x.qty),unitCost:validCost(x.unitCost),sourceType:x.sourceType||'opening',sourceId:x.sourceId??null,sourceLineKey:x.sourceLineKey??null,createdAt:x.createdAt||''})).filter(x=>x.qty>0);
  }
  const stock=validQty(p.stock);
  if(!stock)return [];
  const cost=Number.isFinite(Number(p.buyPrice))&&Number(p.buyPrice)>=0?Number(p.buyPrice):validCost(p.averageCost);
  return [{layerId:'legacy-opening-'+String(p.id??'new'),qty:stock,unitCost:cost,sourceType:'opening',sourceId:'legacy-opening',sourceLineKey:null,createdAt:''}];
 }
 function recalculateProduct(product){
  const p=product;
  const layers=normalizeCostLayers(p);
  p.costLayers=layers;
  p.stock=layers.reduce((n,x)=>n+x.qty,0);
  p.inventoryValue=layers.reduce((n,x)=>n+x.qty*x.unitCost,0);
  // Kept only as a display/backward-compatibility field; never used to price a sale.
  p.averageCost=p.stock>0?p.inventoryValue/p.stock:0;
  return p;
 }
 function getInventoryValue(product){return normalizeCostLayers(product).reduce((n,x)=>n+x.qty*x.unitCost,0);}
 function getAverageCost(product){const layers=normalizeCostLayers(product),qty=layers.reduce((n,x)=>n+x.qty,0);return qty?layers.reduce((n,x)=>n+x.qty*x.unitCost,0)/qty:0;}
 function addCostLayer(product,layer){
  if(!product||!layer||!validQty(layer.qty)||!Number.isFinite(Number(layer.unitCost))||Number(layer.unitCost)<0)throw new TypeError('Invalid inventory cost layer');
  const p=recalculateProduct(product);
  const layerId=String(layer.layerId||('layer-'+Date.now()+'-'+Math.random().toString(36).slice(2)));
  if(p.costLayers.some(x=>x.layerId===layerId))throw new Error('Duplicate inventory cost layer');
  p.costLayers.push({layerId,qty:validQty(layer.qty),unitCost:Number(layer.unitCost),sourceType:layer.sourceType||'purchase',sourceId:layer.sourceId??null,sourceLineKey:layer.sourceLineKey??null,createdAt:layer.createdAt||new Date().toISOString()});
  return recalculateProduct(p);
 }
 function consumeCostLayers(product,quantity){
  const qty=validQty(quantity);if(!qty)throw new TypeError('Invalid quantity to consume');
  const p=recalculateProduct(product);
  if(p.stock+1e-9<qty)throw new Error('Insufficient stock');
  const ordered=[...p.costLayers].sort((a,b)=>a.unitCost-b.unitCost||String(a.createdAt).localeCompare(String(b.createdAt))||a.layerId.localeCompare(b.layerId));
  let remaining=qty;const allocations=[];
  for(const layer of ordered){
   if(remaining<=1e-9)break;
   const take=Math.min(layer.qty,remaining);if(take<=0)continue;
   layer.qty-=take;remaining-=take;
   allocations.push({layerId:layer.layerId,qty:take,unitCost:layer.unitCost,sourceType:layer.sourceType,sourceId:layer.sourceId,sourceLineKey:layer.sourceLineKey});
  }
  p.costLayers=p.costLayers.filter(x=>x.qty>1e-9);
  recalculateProduct(p);
  return allocations;
 }
 function restoreCostAllocations(product,allocations){
  if(!product||!Array.isArray(allocations)||!allocations.length)throw new TypeError('Cost allocations are required');
  const p=recalculateProduct(product);
  for(const a of allocations){
   const qty=validQty(a.qty);if(!qty||!Number.isFinite(Number(a.unitCost))||Number(a.unitCost)<0)throw new TypeError('Invalid cost allocation');
   let layer=p.costLayers.find(x=>x.layerId===String(a.layerId));
   if(!layer){layer={layerId:String(a.layerId||('restored-'+Date.now())),qty:0,unitCost:Number(a.unitCost),sourceType:a.sourceType||'purchase',sourceId:a.sourceId??null,sourceLineKey:a.sourceLineKey??null,createdAt:''};p.costLayers.push(layer);}
   if(Math.abs(layer.unitCost-Number(a.unitCost))>1e-7)throw new Error('Cost layer unit price mismatch');
   layer.qty+=qty;
  }
  return recalculateProduct(p);
 }
 function removePurchaseLayer(product,layerId,quantity){
  const qty=validQty(quantity);if(!qty)throw new TypeError('Invalid purchase return quantity');
  const p=recalculateProduct(product),layer=p.costLayers.find(x=>x.layerId===String(layerId));
  if(!layer||layer.sourceType!=='purchase'||layer.qty+1e-9<qty)throw new Error('Purchase layer stock is no longer available');
  const allocation={layerId:layer.layerId,qty,unitCost:layer.unitCost,sourceType:layer.sourceType,sourceId:layer.sourceId,sourceLineKey:layer.sourceLineKey};
  layer.qty-=qty;p.costLayers=p.costLayers.filter(x=>x.qty>1e-9);recalculateProduct(p);return allocation;
 }
 function applyValueDelta(product,delta){
  const p=recalculateProduct(product),value=Number(delta);
  if(!Number.isFinite(value))throw new TypeError('Invalid inventory value delta');
  if(Math.abs(value)<1e-9)return p;
  if(value>0){const qty=validQty(p.stock);if(!qty)throw new Error('A positive value delta requires a stock layer');addCostLayer(p,{qty,unitCost:value/qty,sourceType:'adjustment'});}
  else throw new Error('Negative value deltas must be represented by removing cost layers');
  return p;
 }
 function lineCost(item,product){if(item&&item.costPrice!=null)return validCost(item.costPrice);return getAverageCost(product);}
 function invoiceValueByProduct(items,products){const out=new Map();for(const item of(items||[])){const id=Number(item.productId),p=products.get(id),v=Number(item.qty||0)*lineCost(item,p);out.set(id,(out.get(id)||0)+v);}return out;}
 return {normalizeCostLayers,recalculateProduct,getAverageCost,getInventoryValue,addCostLayer,consumeCostLayers,restoreCostAllocations,removePurchaseLayer,applyValueDelta,lineCost,invoiceValueByProduct};
});
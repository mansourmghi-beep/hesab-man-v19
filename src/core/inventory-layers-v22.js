(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 if(root)root.HesabManInventoryLayersV22=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 function number(value,label){const n=Number(value);if(!Number.isFinite(n)||n<0)throw new TypeError('Invalid '+label);return n;}
 function barcodeKey(value){return String(value??'').trim();}
 function sameIdentity(a,b){
  const aa=barcodeKey(a&&a.barcode),bb=barcodeKey(b&&b.barcode);
  return aa===bb;
 }
 function makeLayer({productId,barcode='',qty,costPrice,sourceType='opening',sourceId=null,createdAt=new Date().toISOString(),allocations=[]}){
  const quantity=number(qty,'layer quantity'),cost=number(costPrice,'layer cost');
  if(!Number.isFinite(Number(productId)))throw new TypeError('Invalid product ID');
  if(quantity<=0)throw new TypeError('Layer quantity must be greater than zero');
  return {productId:Number(productId),barcode:barcodeKey(barcode),remainingQty:quantity,initialQty:quantity,unitCost:cost,sourceType,sourceId:sourceId==null?null:String(sourceId),createdAt,allocations:Array.isArray(allocations)?allocations.map(x=>({...x})):[]};
 }
 function sortCheapestFirst(layers){return [...layers].filter(x=>number(x.remainingQty,'remaining quantity')>0).sort((a,b)=>number(a.unitCost,'unit cost')-number(b.unitCost,'unit cost')||String(a.createdAt||'').localeCompare(String(b.createdAt||''))||Number(a.id||0)-Number(b.id||0));}
 function consumeCheapest(layers,qty,{productId,barcode}={}){
  let remaining=number(qty,'sale quantity');if(remaining<=0)throw new TypeError('Sale quantity must be greater than zero');
  const candidates=sortCheapestFirst(layers).filter(x=>(productId==null||Number(x.productId)===Number(productId))&&(barcode===undefined||barcodeKey(x.barcode)===barcodeKey(barcode)));
  const total=candidates.reduce((n,x)=>n+Number(x.remainingQty),0);
  if(total+1e-9<remaining)throw new Error('Insufficient layered stock');
  const allocations=[];
  for(const layer of candidates){if(remaining<=1e-9)break;const take=Math.min(remaining,Number(layer.remainingQty));layer.remainingQty=Number(layer.remainingQty)-take;remaining-=take;allocations.push({layerId:layer.id??null,productId:Number(layer.productId),barcode:barcodeKey(layer.barcode),qty:take,unitCost:Number(layer.unitCost),sourceType:layer.sourceType||'',sourceId:layer.sourceId??null});}
  return {allocations,costTotal:allocations.reduce((n,x)=>n+x.qty*x.unitCost,0),unitCost:allocations.reduce((n,x)=>n+x.qty*x.unitCost,0)/qty};
 }
 function restoreAllocations(layers,allocations){
  if(!Array.isArray(allocations)||!allocations.length)throw new TypeError('Original cost allocations are required');
  const byId=new Map(layers.map(x=>[String(x.id),x]));
  for(const a of allocations){const layer=byId.get(String(a.layerId));if(!layer)throw new Error('Original inventory layer is missing');const q=number(a.qty,'restore quantity');if(q<=0)throw new TypeError('Restore quantity must be positive');layer.remainingQty=Number(layer.remainingQty||0)+q;}
  return layers;
 }
 function inventorySummary(layers,productId){
  const rows=layers.filter(x=>Number(x.productId)===Number(productId)&&Number(x.remainingQty)>0);
  const quantity=rows.reduce((n,x)=>n+Number(x.remainingQty),0),value=rows.reduce((n,x)=>n+Number(x.remainingQty)*Number(x.unitCost),0);
  return {quantity,value,lowestCost:rows.length?Math.min(...rows.map(x=>Number(x.unitCost))):0,layerCount:rows.length};
 }
 function canMergeProducts(a,b){return Number(a&&a.id)===Number(b&&b.id)&&sameIdentity(a,b);}
 return {barcodeKey,sameIdentity,canMergeProducts,makeLayer,sortCheapestFirst,consumeCheapest,restoreAllocations,inventorySummary};
});
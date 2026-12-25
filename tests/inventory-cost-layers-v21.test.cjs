'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
require('fake-indexeddb/auto');
const Layers=require('../src/core/inventory-cost-layers-v21.js');
function open(name){return new Promise((resolve,reject)=>{const r=indexedDB.open(name,1);r.onupgradeneeded=()=>{const d=r.result;d.createObjectStore('products',{keyPath:'id'});d.createObjectStore('stockMovements',{keyPath:'id',autoIncrement:true});d.createObjectStore('inventoryCostLayers',{keyPath:'id'});d.createObjectStore('operationReceipts',{keyPath:'operationId'});};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
function seed(db,store,value){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(value);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}
function all(db,store){return new Promise((resolve,reject)=>{const tx=db.transaction(store),r=tx.objectStore(store).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
test('sales consume the cheapest available purchase layer first, not an average or FIFO layer',()=>{
 const layers=[
  {id:'expensive-old',productId:1,unitCost:90,initialQty:4,remainingQty:4,createdAt:'2026-01-01'},
  {id:'cheap-new',productId:1,unitCost:50,initialQty:2,remainingQty:2,createdAt:'2026-02-01'},
  {id:'mid',productId:1,unitCost:70,initialQty:3,remainingQty:3,createdAt:'2026-01-15'}
 ];
 const allocations=Layers.allocateCheapest(layers,1,4);
 assert.deepEqual(allocations.map(x=>[x.layerId,x.qty,x.unitCost]),[['cheap-new',2,50],['mid',2,70]]);
 assert.equal(Layers.costOfAllocations(allocations).totalCost,240);
 assert.equal(Layers.layerQuantity(layers,1),5);
});
test('sale return restores the exact original layers and does not restore a layer twice',()=>{
 const layers=[{id:'a',productId:1,unitCost:20,initialQty:2,remainingQty:0},{id:'b',productId:1,unitCost:40,initialQty:2,remainingQty:0}];
 const original={id:10,type:'sale',items:[{productId:1,qty:4,costAllocations:[{layerId:'a',qty:2,unitCost:20},{layerId:'b',qty:2,unitCost:40}]}]};
 const first=Layers.buildSaleReturnAllocations(layers,original,[],1,1,'return-1',0,null);
 assert.deepEqual(first,[{layerId:'a',qty:1,unitCost:20}]);
 const prior={id:11,type:'saleReturn',originalInvoiceId:10,items:[{productId:1,qty:1,costAllocations:first}]};
 const second=Layers.buildSaleReturnAllocations(layers,original,[prior],1,2,'return-2',0,null);
 assert.deepEqual(second,[{layerId:'a',qty:1,unitCost:20},{layerId:'b',qty:1,unitCost:40}]);
 assert.equal(Layers.layerQuantity(layers,1),3);
});
test('purchase return consumes only the cost layers linked to the original purchase',()=>{
 const layers=[
  {id:'purchase-layer',productId:1,unitCost:80,initialQty:4,remainingQty:4},
  {id:'other-cheaper-layer',productId:1,unitCost:20,initialQty:3,remainingQty:3}
 ];
 const original={id:7,type:'purchase',items:[{productId:1,qty:4,costAllocations:[{layerId:'purchase-layer',qty:4,unitCost:80}]}]};
 const allocations=Layers.buildPurchaseReturnAllocations(layers,original,1,2);
 assert.deepEqual(allocations,[{layerId:'purchase-layer',qty:2,unitCost:80}]);
 assert.equal(layers.find(x=>x.id==='purchase-layer').remainingQty,2);
 assert.equal(layers.find(x=>x.id==='other-cheaper-layer').remainingQty,3);
});
test('legacy stock is migrated to one opening cost layer using the ledger balance and only once',async()=>{
 const db=await open('cost-layer-migration');
 await seed(db,'products',{id:1,name:'A',stock:99,buyPrice:10,averageCost:12});
 await seed(db,'stockMovements',{productId:1,delta:8,movementType:'opening'});
 await seed(db,'stockMovements',{productId:1,delta:-3,movementType:'sale'});
 const first=await Layers.ensureCostLayers(db);
 assert.equal(first.duplicate,false);
 const rows=await all(db,'inventoryCostLayers');
 assert.equal(rows.length,1);assert.equal(rows[0].remainingQty,5);assert.equal(rows[0].unitCost,12);
 const product=(await all(db,'products'))[0];assert.equal(product.stock,5);assert.equal(product.inventoryValue,60);
 const second=await Layers.ensureCostLayers(db);assert.equal(second.duplicate,true);
 assert.equal((await all(db,'inventoryCostLayers')).length,1);
 db.close();
});
test('incoming stock fills a negative opening balance before creating a new priced layer',()=>{
 const layers=[{id:'deficit',productId:1,unitCost:30,initialQty:3,remainingQty:-3,sourceType:'opening-deficit'}];
 const result=Layers.addIncomingStock(layers,1,5,50,{sourceType:'purchase',operationId:'p1'},'purchase-layer');
 assert.equal(layers.find(x=>x.id==='deficit').remainingQty,0);
 assert.equal(layers.find(x=>x.id==='purchase-layer').remainingQty,2);
 assert.equal(result.createdLayers.length,1);
});

'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const api=require('../src/core/inventory-layers-v22.js');
test('sale consumes the cheapest available purchase layers first',()=>{
 const layers=[{id:1,productId:4,barcode:'123',remainingQty:2,unitCost:700,createdAt:'2026-01-02'},{id:2,productId:4,barcode:'123',remainingQty:3,unitCost:500,createdAt:'2026-01-01'}];
 const out=api.consumeCheapest(layers,4,{productId:4,barcode:'123'});
 assert.deepEqual(out.allocations.map(x=>[x.layerId,x.qty,x.unitCost]),[[2,3,500],[1,1,700]]);
 assert.equal(out.costTotal,2200);
 assert.equal(layers[0].remainingQty,1);
 assert.equal(layers[1].remainingQty,0);
});
test('sale refuses insufficient stock without changing any layer',()=>{
 const layers=[{id:1,productId:4,barcode:'123',remainingQty:1,unitCost:500}];
 assert.throws(()=>api.consumeCheapest(layers,2,{productId:4,barcode:'123'}),/Insufficient/);
 assert.equal(layers[0].remainingQty,1);
});
test('barcode identity never merges blank barcodes with a real barcode or different barcodes',()=>{
 assert.equal(api.canMergeProducts({id:1,barcode:''},{id:1,barcode:'123'}),false);
 assert.equal(api.canMergeProducts({id:1,barcode:'123'},{id:1,barcode:'456'}),false);
 assert.equal(api.canMergeProducts({id:1,barcode:''},{id:1,barcode:''}),true);
});
test('inventory valuation is calculated from remaining real-cost layers',()=>{
 const layers=[{productId:4,remainingQty:2,unitCost:500},{productId:4,remainingQty:1,unitCost:700}];
 assert.deepEqual(api.inventorySummary(layers,4),{quantity:3,value:1700,lowestCost:500,layerCount:2});
});

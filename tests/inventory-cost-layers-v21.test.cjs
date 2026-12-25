'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const cost=require('../src/core/inventory-cost-v21.js');
test('inventory valuation is the sum of remaining acquisition layers, not a weighted-cost pricing rule',()=>{
 const p={id:1,stock:0,costLayers:[{layerId:'cheap',qty:2,unitCost:100,sourceType:'purchase'},{layerId:'dear',qty:3,unitCost:200,sourceType:'purchase'}]};
 assert.equal(cost.getInventoryValue(p),800);
});
test('sale consumes the lowest unit-cost layer first and preserves exact allocations',()=>{
 const p={id:1,costLayers:[{layerId:'high',qty:3,unitCost:200,sourceType:'purchase'},{layerId:'low',qty:2,unitCost:100,sourceType:'purchase'}]};
 const used=cost.consumeCostLayers(p,3);
 assert.deepEqual(used.map(x=>[x.layerId,x.qty,x.unitCost]),[['low',2,100],['high',1,200]]);
 assert.equal(p.stock,2);assert.equal(p.inventoryValue,400);
});
test('sale return restores the exact original acquisition layers',()=>{
 const p={id:1,costLayers:[{layerId:'high',qty:2,unitCost:200,sourceType:'purchase'}]};
 cost.restoreCostAllocations(p,[{layerId:'low',qty:1,unitCost:100,sourceType:'purchase'},{layerId:'high',qty:1,unitCost:200,sourceType:'purchase'}]);
 assert.equal(p.stock,4);assert.equal(p.inventoryValue,700);
});
test('purchase return can only remove its own still-available purchase layer',()=>{
 const p={id:1,costLayers:[{layerId:'purchase-a',qty:1,unitCost:100,sourceType:'purchase'},{layerId:'purchase-b',qty:2,unitCost:200,sourceType:'purchase'}]};
 const removed=cost.removePurchaseLayer(p,'purchase-b',1);
 assert.equal(removed.unitCost,200);assert.equal(p.stock,2);assert.equal(p.inventoryValue,300);
 assert.throws(()=>cost.removePurchaseLayer(p,'purchase-a',2),/no longer available/);
});
test('legacy test stock can be normalized to one explicit opening layer without preserving weighted average logic',()=>{
 const p={id:8,stock:4,buyPrice:125,averageCost:999};
 cost.recalculateProduct(p);assert.equal(p.costLayers.length,1);assert.equal(p.costLayers[0].unitCost,125);assert.equal(p.inventoryValue,500);
});

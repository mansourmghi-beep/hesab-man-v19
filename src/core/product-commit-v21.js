(function (root, factory) {
  let atomicApi = root && root.HesabManAtomicIndexedDB;
  let outboxApi = root && root.HesabManSyncOutbox;
  let stockLedgerApi = root && root.HesabManStockLedgerV21;
  let costLayersApi = root && root.HesabManInventoryCostLayersV21;
  if (typeof module === 'object' && module.exports) {
    atomicApi = require('./atomic-indexeddb.js');
    outboxApi = require('./sync-outbox-v21.js');
    stockLedgerApi = require('./stock-ledger-v21.js');
    costLayersApi = require('./inventory-cost-layers-v21.js');
  }
  const api = factory(atomicApi, outboxApi, stockLedgerApi, costLayersApi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HesabManProductCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi, outboxApi, stockLedgerApi, costLayersApi) {
  'use strict';

  const { runAtomic } = atomicApi || {};
  const {balanceForProduct}=stockLedgerApi||{};
  const {layerValue,allocateCheapest,addIncomingStock,applyProductCostFields}=costLayersApi||{};

  function commitProductV21(db, product, existingId, operationId) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!outboxApi || typeof outboxApi.enqueue !== 'function') return Promise.reject(new Error('Sync outbox is unavailable'));
    if(typeof balanceForProduct!=='function')return Promise.reject(new Error('Stock ledger helper unavailable'));
    if(!layerValue||!allocateCheapest||!addIncomingStock||!applyProductCostFields)return Promise.reject(new Error('Actual-cost layer helper unavailable'));
    if (!product || !String(product.name || '').trim()) return Promise.reject(new Error('A product name is required'));
    if (!Number.isFinite(Number(product.stock))||Number(product.stock)<0) return Promise.reject(new Error('Product stock must be a non-negative finite number'));
    for(const field of['buyPrice','salePrice']){const value=Number(product[field]??0);if(!Number.isFinite(value)||value<0)return Promise.reject(new Error('Product '+field+' must be a non-negative finite number'));}
    if (!operationId) return Promise.reject(new TypeError('A stable operation ID is required'));

    const result = { productId: existingId ?? null, duplicate: false };
    return runAtomic(db, ['products', 'stockMovements', 'inventoryCostLayers', 'operationReceipts', 'syncQueue'], stores => {
      const receiptRequest = stores.operationReceipts.get(operationId);
      receiptRequest.onsuccess = () => {
        if (receiptRequest.result) {
          result.productId = receiptRequest.result.productId;
          result.duplicate = true;
          return;
        }

        const saveReceipt = (productId, operationType) => {
          stores.operationReceipts.add({
            operationId, operationType, productId, createdAt: new Date().toISOString()
          });
        };
        const writeMovement = (productId, delta, movementType, note) => {
          if (delta === 0) return;
          stores.stockMovements.add({
            productId, delta, movementType, source: 'product-form', sourceId: String(productId),
            operationId, createdAt: new Date().toISOString(), note
          });
        };
        const queueProduct = (savedProduct, operationType, baseRevision) => {
          const localRevision = baseRevision + 1;
          const queuedProduct = { ...savedProduct, syncRevision: localRevision };
          stores.products.put(queuedProduct);
          outboxApi.enqueue(stores.syncQueue, {
            operationId,
            entityType: 'product',
            entityId: savedProduct.id,
            operationType,
            payload: queuedProduct,
            baseRevision,
            localRevision
          });
          saveReceipt(savedProduct.id, operationType);
        };

        if (existingId != null) {
          const getRequest = stores.products.get(existingId);
          getRequest.onsuccess = () => {
            const previous = getRequest.result;
            if (!previous) { receiptRequest.transaction.abort(); return; }
            const movementRequest=stores.stockMovements.getAll(),layersRequest=stores.inventoryCostLayers.getAll();
            let movements,layers,pending=2;
            const updateFromLedger=()=>{
              if(--pending!==0)return;
              let oldStock;
              try{oldStock=balanceForProduct(movements,existingId);}catch(_){receiptRequest.transaction.abort();return;}
              const newStock=Number(product.stock),stockDelta=newStock-oldStock;
              if(!Number.isFinite(oldStock)||newStock<0){receiptRequest.transaction.abort();return;}
              try{
                if(stockDelta>0)addIncomingStock(layers,existingId,stockDelta,Number(product.buyPrice??previous.buyPrice??0),{sourceType:'manual-adjustment',operationId,note:'Manual stock increase'},'adjustment:'+operationId);
                else if(stockDelta<0)allocateCheapest(layers,existingId,-stockDelta);
              }catch(_){receiptRequest.transaction.abort();return;}
              for(const layer of layers)if(Number(layer.productId)===Number(existingId))stores.inventoryCostLayers.put(layer);
              const baseRevision=Number.isInteger(previous.syncRevision)?previous.syncRevision:0;
              const updated={...previous,...product,id:existingId};
              applyProductCostFields(updated,layers,newStock);
              result.productId=existingId;
              writeMovement(existingId,stockDelta,'manual-adjustment','Stock changed from product edit form');
              queueProduct(updated,'product-update',baseRevision);
            };
            movementRequest.onsuccess=()=>{movements=movementRequest.result||[];updateFromLedger();};
            layersRequest.onsuccess=()=>{layers=layersRequest.result||[];updateFromLedger();};
          };
        } else {
          const newProduct={...product};
          newProduct.averageCost=0;newProduct.inventoryValue=0;
          delete newProduct.id;
          const addRequest=stores.products.add(newProduct);
          addRequest.onsuccess=()=>{
            const productId=addRequest.result;
            result.productId=productId;
            const savedProduct={...newProduct,id:productId};
            const openingCost=Number(product.buyPrice||0),openingQty=Number(product.stock||0);
            const layers=[];
            if(openingQty>0){
              const layer={id:'opening:'+String(productId),productId:Number(productId),unitCost:openingCost,initialQty:openingQty,remainingQty:openingQty,sourceType:'opening',sourceInvoiceId:null,sourceOperationId:operationId,sourceLineIndex:null,createdAt:new Date().toISOString(),note:'Opening inventory'};
              stores.inventoryCostLayers.add(layer);layers.push(layer);
            }
            applyProductCostFields(savedProduct,layers,openingQty);
            writeMovement(productId,openingQty,'opening','Opening stock entered when creating product');
            queueProduct(savedProduct,'product-create',0);
          };
        }
      };
      return result;
    });
  }


  function updateProductCategoryBatchV21(db,oldName,newName,operationId){
    if(!String(oldName||'').trim()||typeof newName!=='string'||!operationId)return Promise.reject(new TypeError('Category names and operationId are required'));
    let result={changedCount:0};
    return runAtomic(db,['products','operationReceipts','syncQueue'],stores=>{
      const receipt=stores.operationReceipts.get(operationId);
      receipt.onsuccess=()=>{
        if(receipt.result){result={changedCount:receipt.result.changedCount||0,duplicate:true};return;}
        const all=stores.products.getAll();
        all.onsuccess=()=>{
          const matches=all.result.filter(p=>String(p.category||'').trim().toLocaleLowerCase('fa')===oldName.toLocaleLowerCase('fa'));
          for(const product of matches){
            const baseRevision=Number.isInteger(product.syncRevision)?product.syncRevision:0,localRevision=baseRevision+1;
            const saved={...product,category:newName,syncRevision:localRevision};
            const op=operationId+'-product-'+product.id;
            stores.products.put(saved);
            stores.operationReceipts.add({operationId:op,productId:product.id,operationType:'product-category-update'});
            outboxApi.enqueue(stores.syncQueue,{operationId:op,entityType:'product',entityId:product.id,operationType:'product-category-update',payload:saved,baseRevision,localRevision});
          }
          stores.operationReceipts.add({operationId,operationType:'product-category-batch',changedCount:matches.length});
          result={changedCount:matches.length,duplicate:false};
        };
      };
    }).then(()=>result);
  }

  function deleteProductV21(db,productId,operationId){
    if(productId==null||!operationId)return Promise.reject(new TypeError('Product id and operationId are required'));
    let result;
    return runAtomic(db,['products','invoices','stockMovements','inventoryCostLayers','operationReceipts','syncQueue'],stores=>{
      const receipt=stores.operationReceipts.get(operationId);
      receipt.onsuccess=()=>{
        if(receipt.result){result={productId:Number(productId),duplicate:true};return;}
        const productReq=stores.products.get(Number(productId));
        productReq.onsuccess=()=>{
          const product=productReq.result;if(!product){stores.products.transaction.abort();return;}
          const movementsReq=stores.stockMovements.getAll();
          movementsReq.onsuccess=()=>{
            let ledgerBalance;
            try{ledgerBalance=balanceForProduct(movementsReq.result,productId);}catch(_){stores.products.transaction.abort();return;}
            if(!Number.isFinite(ledgerBalance)||Math.abs(ledgerBalance)>0.0001||Math.abs(Number(product.stock||0))>0.0001){stores.products.transaction.abort();return;}
            const invoicesReq=stores.invoices.getAll();
            invoicesReq.onsuccess=()=>{
             const referenced=invoicesReq.result.some(inv=>(inv.items||[]).some(item=>Number(item.productId)===Number(productId)));
             if(referenced){stores.products.transaction.abort();return;}
             const hasHistory=movementsReq.result.some(m=>Number(m.productId)===Number(productId));
             const layersReq=stores.inventoryCostLayers.getAll();
             layersReq.onsuccess=()=>{
             const hasLayerHistory=layersReq.result.some(layer=>Number(layer.productId)===Number(productId));
             if(hasHistory||hasLayerHistory){stores.products.transaction.abort();return;}
             const baseRevision=Number.isInteger(product.syncRevision)?product.syncRevision:0,localRevision=baseRevision+1;
            stores.products.delete(Number(productId));
            result={productId:Number(productId),duplicate:false};
            stores.operationReceipts.add({operationId,productId:Number(productId),operationType:'product-delete'});
            outboxApi.enqueue(stores.syncQueue,{operationId,entityType:'product',entityId:Number(productId),operationType:'product-delete',payload:{id:Number(productId),deleted:true,syncRevision:localRevision,name:product.name},baseRevision,localRevision});
             };
            };
          };
        };
      };
    }).then(()=>result);
  }

  return { commitProductV21, updateProductCategoryBatchV21, deleteProductV21 };
});

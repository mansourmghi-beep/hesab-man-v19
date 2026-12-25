(function (root, factory) {
  let atomicApi = root && root.HesabManAtomicIndexedDB;
  let outboxApi = root && root.HesabManSyncOutbox;
  let costApi = root && root.HesabManInventoryCost;
  let stockLedgerApi = root && root.HesabManStockLedgerV21;
  if (typeof module === 'object' && module.exports) {
    atomicApi = require('./atomic-indexeddb.js');
    outboxApi = require('./sync-outbox-v21.js');
    costApi = require('./inventory-cost-v21.js');
    stockLedgerApi = require('./stock-ledger-v21.js');
  }
  const api = factory(atomicApi, outboxApi, costApi, stockLedgerApi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HesabManProductCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi, outboxApi, costApi, stockLedgerApi) {
  'use strict';

  const { runAtomic } = atomicApi || {};
  const {getAverageCost,getInventoryValue,applyValueDelta}=costApi||{};
  const {balanceForProduct}=stockLedgerApi||{};

  function commitProductV21(db, product, existingId, operationId) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!outboxApi || typeof outboxApi.enqueue !== 'function') return Promise.reject(new Error('Sync outbox is unavailable'));
    if(typeof balanceForProduct!=='function')return Promise.reject(new Error('Stock ledger helper unavailable'));
    if (!product || !String(product.name || '').trim()) return Promise.reject(new Error('A product name is required'));
    if (!Number.isFinite(Number(product.stock))) return Promise.reject(new Error('Product stock must be a finite number'));
    if (!operationId) return Promise.reject(new TypeError('A stable operation ID is required'));

    const result = { productId: existingId ?? null, duplicate: false };
    return runAtomic(db, ['products', 'stockMovements', 'operationReceipts', 'syncQueue'], stores => {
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
            const movementRequest=stores.stockMovements.getAll();
            movementRequest.onsuccess=()=>{
              let oldStock;
              try{oldStock=balanceForProduct(movementRequest.result,existingId);}catch(_){receiptRequest.transaction.abort();return;}
              const newStock = Number(product.stock);
              if (!Number.isFinite(oldStock)) { receiptRequest.transaction.abort(); return; }
              const baseRevision = Number.isInteger(previous.syncRevision) ? previous.syncRevision : 0;
              const updated = { ...previous, ...product, id: existingId };
              const oldCost=getAverageCost({...previous,stock:oldStock}),oldValue=getInventoryValue({...previous,stock:oldStock}),stockDelta=newStock-oldStock;
              updated.stock=newStock;updated.inventoryValue=oldValue+(stockDelta>0?stockDelta*Number(product.buyPrice??previous.buyPrice??oldCost):stockDelta*oldCost);updated.averageCost=newStock>0?updated.inventoryValue/newStock:0;
              result.productId = existingId;
              writeMovement(existingId, stockDelta, 'manual-adjustment', 'Stock changed from product edit form');
              queueProduct(updated, 'product-update', baseRevision);
            };
          };
        } else {
          const newProduct = { ...product };
          const openingCost=Number(product.buyPrice||0);newProduct.averageCost=openingCost;newProduct.inventoryValue=Math.max(0,Number(product.stock||0))*openingCost;
          delete newProduct.id;
          const addRequest = stores.products.add(newProduct);
          addRequest.onsuccess = () => {
            const productId = addRequest.result;
            result.productId = productId;
            const savedProduct = { ...newProduct, id: productId };
            writeMovement(productId, Number(product.stock), 'opening', 'Opening stock entered when creating product');
            queueProduct(savedProduct, 'product-create', 0);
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
    return runAtomic(db,['products','invoices','stockMovements','operationReceipts','syncQueue'],stores=>{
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
             if(hasHistory){stores.products.transaction.abort();return;}
             const baseRevision=Number.isInteger(product.syncRevision)?product.syncRevision:0,localRevision=baseRevision+1;
            stores.products.delete(Number(productId));
            result={productId:Number(productId),duplicate:false};
            stores.operationReceipts.add({operationId,productId:Number(productId),operationType:'product-delete'});
            outboxApi.enqueue(stores.syncQueue,{operationId,entityType:'product',entityId:Number(productId),operationType:'product-delete',payload:{id:Number(productId),deleted:true,syncRevision:localRevision,name:product.name},baseRevision,localRevision});
            };
          };
        };
      };
    }).then(()=>result);
  }

  return { commitProductV21, updateProductCategoryBatchV21, deleteProductV21 };
});

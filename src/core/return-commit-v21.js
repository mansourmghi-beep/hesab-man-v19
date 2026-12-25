(function (root, factory) {
  let atomicApi = root && root.HesabManAtomicIndexedDB;
  let outboxApi = root && root.HesabManSyncOutbox;
  let costApi = root && root.HesabManInventoryCost;
  let stockLedgerApi = root && root.HesabManStockLedgerV21;
  let costLayersApi = root && root.HesabManInventoryCostLayersV21;
  if (typeof module === 'object' && module.exports) {
    atomicApi = require('./atomic-indexeddb.js');
    outboxApi = require('./sync-outbox-v21.js');
    costApi = require('./inventory-cost-v21.js');
    stockLedgerApi = require('./stock-ledger-v21.js');
    costLayersApi = require('./inventory-cost-layers-v21.js');
  }
  const api = factory(atomicApi, outboxApi, costApi, stockLedgerApi, costLayersApi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HesabManReturnCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi, outboxApi, costApi, stockLedgerApi, costLayersApi) {
  'use strict';
  const { runAtomic } = atomicApi || {};
  const {getAverageCost,getInventoryValue,applyValueDelta}=costApi||{};
  const {balanceForProduct}=stockLedgerApi||{};
  const {costOfAllocations,applyProductCostFields,buildSaleReturnAllocations,buildPurchaseReturnAllocations}=costLayersApi||{};

  function commitReturnV21(db, invoice, operationId, returnKind) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!outboxApi || typeof outboxApi.enqueue !== 'function') return Promise.reject(new Error('Sync outbox is unavailable'));
    if (typeof balanceForProduct !== 'function') return Promise.reject(new Error('Stock ledger helper unavailable'));
    if (!costOfAllocations || !applyProductCostFields || !buildSaleReturnAllocations || !buildPurchaseReturnAllocations) return Promise.reject(new Error('Actual-cost layer helper unavailable'));
    if (!['sale', 'purchase'].includes(returnKind)) return Promise.reject(new TypeError('returnKind must be sale or purchase'));
    const expectedType=returnKind,returnType=returnKind==='sale'?'saleReturn':'purchaseReturn';
    if(!invoice||invoice.type!==returnType)return Promise.reject(new TypeError('Return invoice type does not match return kind'));
    if(!Number.isInteger(Number(invoice.originalInvoiceId))||!Array.isArray(invoice.items)||!invoice.items.length)return Promise.reject(new TypeError('A return requires an original invoice and items'));
    if(!operationId||typeof operationId!=='string')return Promise.reject(new TypeError('A stable operation ID is required'));
    const grouped=new Map();
    for(const line of invoice.items){
      const id=line&&line.productId,qty=Number(line&&line.qty);
      if(id===undefined||id===null||!Number.isFinite(qty)||qty<=0)return Promise.reject(new Error('Return contains an invalid product or quantity'));
      grouped.set(id,(grouped.get(id)||0)+qty);
    }
    const result={invoiceId:null,duplicate:false};
    return runAtomic(db,['products','invoices','stockMovements','inventoryCostLayers','operationReceipts','syncQueue'],stores=>{
      const receiptRequest=stores.operationReceipts.get(operationId);
      receiptRequest.onsuccess=()=>{
        if(receiptRequest.result){result.invoiceId=receiptRequest.result.invoiceId;result.duplicate=true;return;}
        const allInvoicesRequest=stores.invoices.getAll();
        allInvoicesRequest.onsuccess=()=>{
          const allInvoices=allInvoicesRequest.result,original=allInvoices.find(row=>Number(row.id)===Number(invoice.originalInvoiceId));
          if(!original||original.voided||original.type!==expectedType||!Array.isArray(original.items)){receiptRequest.transaction.abort();return;}
          const purchasedOrSold=new Map();
          for(const line of original.items){
            const qty=Number(line&&line.qty),id=line&&line.productId;
            if(id===undefined||id===null||!Number.isFinite(qty)||qty<=0){receiptRequest.transaction.abort();return;}
            purchasedOrSold.set(id,(purchasedOrSold.get(id)||0)+qty);
          }
          const returnedAlready=new Map();
          for(const row of allInvoices){
            if(row.voided||Number(row.originalInvoiceId)!==Number(invoice.originalInvoiceId)||row.type!==returnType)continue;
            for(const line of(row.items||[])){
              const qty=Number(line&&line.qty),id=line&&line.productId;
              if(id===undefined||id===null||!Number.isFinite(qty)||qty<0){receiptRequest.transaction.abort();return;}
              returnedAlready.set(id,(returnedAlready.get(id)||0)+qty);
            }
          }
          for(const [id,qty] of grouped){
            if(!purchasedOrSold.has(id)||qty+(returnedAlready.get(id)||0)>purchasedOrSold.get(id)){receiptRequest.transaction.abort();return;}
          }
          const movementRequest=stores.stockMovements.getAll(),layerRequest=stores.inventoryCostLayers.getAll();
          let movements,layers,pendingReads=2;
          const afterReads=()=>{
            if(--pendingReads!==0)return;
            const ids=[...grouped.keys()],found=new Map();let pendingProducts=ids.length;
            const commit=()=>{
              const ledgerStocks=new Map(),invoiceItems=[];
              try{
                for(let lineIndex=0;lineIndex<invoice.items.length;lineIndex++){
                  const line=invoice.items[lineIndex],productId=Number(line.productId),qty=Number(line.qty);
                  const allocations=returnKind==='purchase'
                    ? buildPurchaseReturnAllocations(layers,original,productId,qty)
                    : buildSaleReturnAllocations(layers,original,allInvoices,productId,qty,operationId,lineIndex,null);
                  const cost=costOfAllocations(allocations),unitCosts=new Set(allocations.map(x=>Number(x.unitCost)));
                  invoiceItems.push({...line,costPrice:unitCosts.size===1?Number(allocations[0].unitCost):null,costTotal:cost.totalCost,costAllocations:allocations});
                }
              }catch(_){receiptRequest.transaction.abort();return;}
              for(const [id,qty] of grouped){
                const product=found.get(id);let ledgerStock;
                try{ledgerStock=balanceForProduct(movements,id);}catch(_){receiptRequest.transaction.abort();return;}
                if(!product||!Number.isFinite(ledgerStock)||(returnKind==='purchase'&&ledgerStock<qty)){receiptRequest.transaction.abort();return;}
                ledgerStocks.set(id,ledgerStock);
              }
              for(const [id,qty] of grouped){
                const product=found.get(id),newStock=ledgerStocks.get(id)+(returnKind==='sale'?qty:-qty);
                applyProductCostFields(product,layers,newStock);stores.products.put(product);
              }
              for(const layer of layers)stores.inventoryCostLayers.put(layer);
              const invoiceToSave={...invoice,items:invoiceItems,type:returnType,operationId,syncRevision:1};
              if(returnKind==='sale')invoiceToSave.profitAmount=invoiceItems.reduce((sum,line)=>sum+Number(line.price||0)*Number(line.qty||0)-Number(line.costTotal||0),0)-Number(invoice.discountAmount||0);
              const addInvoice=stores.invoices.add(invoiceToSave);
              addInvoice.onsuccess=()=>{
                const invoiceId=addInvoice.result;result.invoiceId=invoiceId;
                for(const [productId,qty] of grouped)stores.stockMovements.add({
                  productId,delta:returnKind==='sale'?qty:-qty,movementType:returnType,source:'return',
                  sourceId:String(invoiceId),originalInvoiceId:invoice.originalInvoiceId,operationId,
                  createdAt:new Date().toISOString(),note:'Return invoice stock movement'
                });
                outboxApi.enqueue(stores.syncQueue,{operationId,entityType:'invoice',entityId:invoiceId,
                  operationType:returnType,payload:{...invoiceToSave,id:invoiceId},baseRevision:0,localRevision:1});
                stores.operationReceipts.add({operationId,operationType:returnType,invoiceId,originalInvoiceId:invoice.originalInvoiceId,createdAt:new Date().toISOString()});
              };
            };
            for(const id of ids){
              const request=stores.products.get(id);
              request.onsuccess=()=>{if(request.result)found.set(id,request.result);if(--pendingProducts===0){
                if(ids.some(id=>!found.has(id))){receiptRequest.transaction.abort();return;}
                try{commit();}catch(_){receiptRequest.transaction.abort();}
              }};
            }
          };
          movementRequest.onsuccess=()=>{movements=movementRequest.result||[];afterReads();};
          layerRequest.onsuccess=()=>{layers=layerRequest.result||[];afterReads();};
        };
      };
      return result;
    });
  }
  return { commitReturnV21 };
});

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
  if (root) root.HesabManSaleCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi, outboxApi, costApi, stockLedgerApi, costLayersApi) {
  'use strict';
  const { runAtomic } = atomicApi || {};
  const {getAverageCost,getInventoryValue,applyValueDelta}=costApi||{};
  const {balanceForProduct}=stockLedgerApi||{};
  const {allocateCheapest,costOfAllocations,applyProductCostFields}=costLayersApi||{};
  function commitSaleV21(db, invoice, paymentTemplates, operationId) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!outboxApi || typeof outboxApi.enqueue !== 'function') return Promise.reject(new Error('Sync outbox is unavailable'));
    if (typeof balanceForProduct !== 'function') return Promise.reject(new Error('Stock ledger helper unavailable'));
    if (!allocateCheapest || !costOfAllocations || !applyProductCostFields) return Promise.reject(new Error('Actual-cost layer helper unavailable'));
    if (!invoice || invoice.type !== 'sale') return Promise.reject(new TypeError('A sale invoice is required'));
    if (!Array.isArray(invoice.items) || invoice.items.length === 0) return Promise.reject(new Error('Sale invoice has no items'));
    if (!operationId) return Promise.reject(new TypeError('A stable operation ID is required'));
    const allowedReceiptMethods = new Set(['cash', 'card', 'card2card', 'transfer']);
    let templateTotal=0;
    for(const payment of(paymentTemplates||[])){
      const amount=Number(payment&&payment.amount||0);
      if(!payment||!allowedReceiptMethods.has(String(payment.method||''))||!Number.isFinite(amount)||amount<=0){
        return Promise.reject(new Error('Customer sales accept positive cash, card, card-to-card, or transfer receipts only'));
      }
      templateTotal+=amount;
    }
    if(invoice.paidAmount!=null||(paymentTemplates||[]).length){
      const expectedPaid=Number(invoice.paidAmount??(invoice.payMethod==='credit'?0:invoice.total||0));
      if(!Number.isFinite(expectedPaid)||expectedPaid<0||Math.abs(templateTotal-expectedPaid)>0.0001){
        return Promise.reject(new Error('Sale payment documents must exactly match the actual received amount'));
      }
    }
    const grouped = new Map();
    for (const line of invoice.items) {
      const productId = line && line.productId, qty = Number(line && line.qty);
      if (productId === undefined || productId === null || !Number.isFinite(qty) || qty <= 0) {
        return Promise.reject(new Error('Sale invoice contains an invalid product or quantity'));
      }
      grouped.set(productId, (grouped.get(productId) || 0) + qty);
    }
    const result = { invoiceId: null, duplicate: false };
    return runAtomic(db, ['products','invoices','stockMovements','inventoryCostLayers','operationReceipts','paymentDocuments','syncQueue'], stores => {
      const receiptRequest = stores.operationReceipts.get(operationId);
      receiptRequest.onsuccess = () => {
        if (receiptRequest.result) { result.invoiceId = receiptRequest.result.invoiceId; result.duplicate = true; return; }
        const movementRequest=stores.stockMovements.getAll(),layerRequest=stores.inventoryCostLayers.getAll();
        let movements,layers,pendingReads=2;
        const afterReads=()=>{
          if(--pendingReads!==0)return;
          const ids=[...grouped.keys()],found=new Map();let pendingProducts=ids.length;
          const commit=()=>{
            const ledgerStocks=new Map();
            for(const [id,qty] of grouped){
              const product=found.get(id);let ledgerStock;
              try{ledgerStock=balanceForProduct(movements,id);}catch(_){receiptRequest.transaction.abort();return;}
              if(!product||!Number.isFinite(ledgerStock)||ledgerStock<qty){receiptRequest.transaction.abort();return;}
              ledgerStocks.set(id,ledgerStock);
            }
            let invoiceItems;
            try{
              invoiceItems=invoice.items.map(line=>{
                const allocations=allocateCheapest(layers,Number(line.productId),Number(line.qty));
                const cost=costOfAllocations(allocations),unitCosts=new Set(allocations.map(x=>Number(x.unitCost)));
                return{...line,costPrice:unitCosts.size===1?Number(allocations[0].unitCost):null,costTotal:cost.totalCost,costAllocations:allocations};
              });
            }catch(_){receiptRequest.transaction.abort();return;}
            for(const [id,qty] of grouped){
              const product=found.get(id),newStock=ledgerStocks.get(id)-qty;
              applyProductCostFields(product,layers,newStock);
              stores.products.put(product);
            }
            for(const layer of layers)stores.inventoryCostLayers.put(layer);
            const invoiceToSave={...invoice,items:invoiceItems,syncRevision:1};
            const invoiceRequest=stores.invoices.add(invoiceToSave);
            invoiceRequest.onsuccess=()=>{
              const invoiceId=invoiceRequest.result;result.invoiceId=invoiceId;
              for(const [productId,qty] of grouped)stores.stockMovements.add({
                productId,delta:-qty,movementType:'sale',source:'invoice',sourceId:String(invoiceId),
                operationId,createdAt:new Date().toISOString(),note:'Sale invoice stock-out'
              });
              for(const template of(paymentTemplates||[]))stores.paymentDocuments.add({
                ...template,invoiceId,invoiceType:'sale',partyId:invoice.partyId||null,
                partyName:invoice.partyName||'',date:template.date||invoice.date,
                balance:Number(invoice.total||0)-Number(invoice.paidAmount||0)
              });
              outboxApi.enqueue(stores.syncQueue,{operationId,entityType:'invoice',entityId:invoiceId,
                operationType:'sale',payload:{...invoiceToSave,id:invoiceId},baseRevision:0,localRevision:1});
              stores.operationReceipts.add({operationId,operationType:'sale',invoiceId,createdAt:new Date().toISOString()});
            };
          };
          for(const id of ids){
            const request=stores.products.get(id);
            request.onsuccess=()=>{if(request.result)found.set(id,request.result);if(--pendingProducts===0){
              if(ids.some(productId=>!found.has(productId))){receiptRequest.transaction.abort();return;}
              try{commit();}catch(_){receiptRequest.transaction.abort();}
            }};
          }
        };
        movementRequest.onsuccess=()=>{movements=movementRequest.result||[];afterReads();};
        layerRequest.onsuccess=()=>{layers=layerRequest.result||[];afterReads();};
      };
      return result;
    });
  }
  return { commitSaleV21 };
});

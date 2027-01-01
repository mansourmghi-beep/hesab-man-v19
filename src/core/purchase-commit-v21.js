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
  if (root) root.HesabManPurchaseCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi, outboxApi, stockLedgerApi, costLayersApi) {
  'use strict';

  const { runAtomic } = atomicApi || {};
  const {balanceForProduct}=stockLedgerApi||{};
  const {addIncomingStock,applyProductCostFields}=costLayersApi||{};

  function commitPurchaseV21(db, invoice, paymentTemplates, operationId) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!outboxApi || typeof outboxApi.enqueue !== 'function') return Promise.reject(new Error('Sync outbox is unavailable'));
    if (typeof balanceForProduct !== 'function') return Promise.reject(new Error('Stock ledger helper unavailable'));
    if (!addIncomingStock || !applyProductCostFields) return Promise.reject(new Error('Actual-cost layer helper unavailable'));
    if (!invoice || invoice.type !== 'purchase') return Promise.reject(new TypeError('A purchase invoice is required'));
    if (!Array.isArray(invoice.items) || invoice.items.length === 0) return Promise.reject(new Error('Purchase invoice has no items'));
    if (!operationId) return Promise.reject(new TypeError('A stable operation ID is required'));
    const grouped = new Map();
    const purchaseCostFactor = Number(invoice.subtotal) > 0
      ? Math.max(0, 1 - Math.max(0, Number(invoice.discountAmount || 0)) / Number(invoice.subtotal)) : 1;
    for (const line of invoice.items) {
      const productId = line && line.productId, qty = Number(line && line.qty);
      if (productId === undefined || productId === null || !Number.isFinite(qty) || qty <= 0) {
        return Promise.reject(new Error('Purchase invoice contains an invalid product or quantity'));
      }
      grouped.set(productId, (grouped.get(productId) || 0) + qty);
      const unitCost = Number(line.costPrice ?? line.price ?? 0) * purchaseCostFactor;
      if (!Number.isFinite(unitCost) || unitCost < 0) return Promise.reject(new Error('Invalid purchase unit cost'));
    }
    const names = ['products','invoices','stockMovements','inventoryCostLayers','operationReceipts','paymentDocuments','checks','checkbooks','syncQueue'];
    const result = { invoiceId: null, duplicate: false };
    return runAtomic(db, names, stores => {
      const receiptRequest = stores.operationReceipts.get(operationId);
      receiptRequest.onsuccess = () => {
        if (receiptRequest.result) {
          result.invoiceId = receiptRequest.result.invoiceId;
          result.duplicate = true;
          return;
        }
        const movementRequest = stores.stockMovements.getAll(), layerRequest = stores.inventoryCostLayers.getAll();
        let movements,layers,pendingReads=2;
        const afterLayerReads=()=>{
          if(--pendingReads!==0)return;
          const productIds=[...grouped.keys()],found=new Map();
          let pendingProducts=productIds.length;
          const commitAfterReads=()=>{
            const ledgerStocks=new Map();
            for(const productId of productIds){
              const product=found.get(productId);let ledgerStock;
              try{ledgerStock=balanceForProduct(movements,productId);}catch(_){receiptRequest.transaction.abort();return;}
              if(!product||!Number.isFinite(ledgerStock)){receiptRequest.transaction.abort();return;}
              ledgerStocks.set(productId,ledgerStock);
            }
            const now=new Date().toISOString(),newLayers=[],invoiceItems=invoice.items.map((line,index)=>{
              const unitCost=Number(line.costPrice??line.price??0)*purchaseCostFactor;
              const layerId='purchase:'+String(operationId)+':'+String(index);
              const added=addIncomingStock(layers,Number(line.productId),Number(line.qty),unitCost,{
                sourceType:'purchase',sourceInvoiceId:null,operationId,sourceLineIndex:index,createdAt:now,note:'Purchase invoice actual-cost layer'
              },layerId);
              for(const layer of added.createdLayers)newLayers.push(layer);
              const created=added.createdLayers[0]||null;
              return{...line,costPrice:unitCost,costTotal:Number(line.qty||0)*unitCost,costLayerId:created?created.id:null,layeredQty:created?Number(created.initialQty||0):0,costAllocations:created?[{layerId:created.id,qty:Number(created.initialQty||0),unitCost}]:[]};
            });
            for(const [productId,qty] of grouped){
              const product=found.get(productId),ledgerStock=ledgerStocks.get(productId);
              product.stock=ledgerStock+qty;
              const lastLine=invoiceItems.filter(x=>Number(x.productId)===Number(productId)).slice(-1)[0];
              if(lastLine)product.buyPrice=Number(lastLine.costPrice||0);
              applyProductCostFields(product,layers,product.stock);
              stores.products.put(product);
            }
            const newLayerIds=new Set(newLayers.map(x=>String(x.id)));
            for(const layer of layers){
              if(newLayerIds.has(String(layer.id)))continue;
              // Existing deficit layers may have been filled by this purchase.
              if(layer.sourceType==='opening-deficit'||Math.abs(Number(layer.remainingQty||0)-Number(layer.initialQty||0))>0.0000001)stores.inventoryCostLayers.put(layer);
            }
            const invoiceToSave={...invoice,items:invoiceItems,syncRevision:1};
            const invoiceRequest=stores.invoices.add(invoiceToSave);
            invoiceRequest.onsuccess=()=>{
              const invoiceId=invoiceRequest.result;result.invoiceId=invoiceId;
              for(const layer of newLayers){layer.sourceInvoiceId=invoiceId;stores.inventoryCostLayers.put(layer);}
              for(const [productId,qty] of grouped)stores.stockMovements.add({
                productId,delta:qty,movementType:'purchase',source:'invoice',sourceId:String(invoiceId),
                operationId,createdAt:now,note:'Purchase invoice stock-in'
              });
              for(const template of(paymentTemplates||[])){
                const payment={...template,invoiceId,invoiceType:'purchase',direction:'pay',partyId:invoice.partyId||null,
                  partyName:invoice.partyName||'',date:template.date||invoice.date,bankAccountId:template.bankAccountId??null,
                  balance:Math.max(0,Number(invoice.total||0)-Math.min(Number(invoice.total||0),Number(invoice.paidAmount||0)))};
                if(template.method==='check'){
                  const check={amount:Number(template.amount||0),partyId:invoice.partyId||null,partyName:invoice.partyName||'',
                    number:String(template.checkNum||template.number||''),issueDate:template.issueDate||template.jalaliDate||'',
                    dueDate:template.checkDue||template.dueDate||'',date:Number(template.date||invoice.date||Date.now()),
                    note:template.note||'',status:'pending',statusDate:'',direction:'pay',invoiceId,invoiceType:'purchase',bankAccountId:template.bankAccountId??null,checkbookId:template.checkbookId??null,checkLeafNumber:template.checkLeafNumber??null};
                  const checkRequest=stores.checks.add(check);
                  checkRequest.onsuccess=()=>{
                    const checkId=checkRequest.result,linkedPayment={...payment,checkId,checkStatus:'pending'};
                    const paymentRequest=stores.paymentDocuments.add(linkedPayment);
                    paymentRequest.onsuccess=()=>{
                      stores.checks.put({...check,id:checkId,paymentDocumentId:paymentRequest.result});
                      if(template.checkbookId!=null&&template.checkLeafNumber!=null){
                        const bookReq=stores.checkbooks.get(Number(template.checkbookId));
                        bookReq.onsuccess=()=>{const book=bookReq.result;if(!book){receiptRequest.transaction.abort();return;}let found=false;const leaves=(book.leaves||[]).map(leaf=>{if(String(leaf.number)===String(template.checkLeafNumber)&&leaf.status==='available'){found=true;return{...leaf,status:'used',checkId,history:[...(leaf.history||[]),{action:'issued',checkId,at:Date.now()}]};}return leaf;});if(!found){receiptRequest.transaction.abort();return;}stores.checkbooks.put({...book,leaves});};
                      }
                    };
                  };
                }else stores.paymentDocuments.add(payment);
              }
              outboxApi.enqueue(stores.syncQueue,{operationId,entityType:'invoice',entityId:invoiceId,operationType:'purchase',
                payload:{...invoiceToSave,id:invoiceId},baseRevision:0,localRevision:1});
              stores.operationReceipts.add({operationId,operationType:'purchase',invoiceId,createdAt:now});
            };
          };
          for(const productId of productIds){
            const request=stores.products.get(productId);
            request.onsuccess=()=>{if(request.result)found.set(productId,request.result);if(--pendingProducts===0){
              if(productIds.some(id=>!found.has(id))){receiptRequest.transaction.abort();return;}
              try{commitAfterReads();}catch(_){receiptRequest.transaction.abort();}
            }};
          }
        };
        movementRequest.onsuccess=()=>{movements=movementRequest.result||[];afterLayerReads();};
        layerRequest.onsuccess=()=>{layers=layerRequest.result||[];afterLayerReads();};
      };
      return result;
    });
  }
  return { commitPurchaseV21 };
});

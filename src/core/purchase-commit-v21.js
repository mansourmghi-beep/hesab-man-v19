(function (root, factory) {
  let atomicApi = root && root.HesabManAtomicIndexedDB;
  let outboxApi = root && root.HesabManSyncOutbox;
  let costApi = root && root.HesabManInventoryCost;
  if (typeof module === 'object' && module.exports) {
    atomicApi = require('./atomic-indexeddb.js');
    outboxApi = require('./sync-outbox-v21.js');
    costApi = require('./inventory-cost-v21.js');
  }
  const api = factory(atomicApi, outboxApi, costApi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HesabManPurchaseCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi, outboxApi, costApi) {
  'use strict';

  const { runAtomic } = atomicApi || {};
  const {getAverageCost,getInventoryValue,applyValueDelta}=costApi||{};

  function commitPurchaseV21(db, invoice, paymentTemplates, operationId) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!outboxApi || typeof outboxApi.enqueue !== 'function') return Promise.reject(new Error('Sync outbox is unavailable'));
    if (!invoice || invoice.type !== 'purchase') return Promise.reject(new TypeError('A purchase invoice is required'));
    if (!Array.isArray(invoice.items) || invoice.items.length === 0) return Promise.reject(new Error('Purchase invoice has no items'));
    if (!operationId) return Promise.reject(new TypeError('A stable operation ID is required'));

    if(!getAverageCost||!getInventoryValue||!applyValueDelta)return Promise.reject(new Error('Inventory cost helper unavailable'));
    const groupedCost = new Map();
    const grouped = new Map();
    const purchaseCostFactor=Number(invoice.subtotal)>0?Math.max(0,1-Math.max(0,Number(invoice.discountAmount||0))/Number(invoice.subtotal)):1;

    for (const line of invoice.items) {
      const productId = line && line.productId;
      const qty = Number(line && line.qty);
      if (productId === undefined || productId === null || !Number.isFinite(qty) || qty <= 0) {
        return Promise.reject(new Error('Purchase invoice contains an invalid product or quantity'));
      }
      grouped.set(productId, (grouped.get(productId) || 0) + qty);
      const unitCost=Number(line.costPrice??line.price??0)*purchaseCostFactor;if(!Number.isFinite(unitCost)||unitCost<0)return Promise.reject(new Error('Invalid purchase unit cost'));
      groupedCost.set(productId,(groupedCost.get(productId)||0)+qty*unitCost);
    }

    const names = ['products', 'invoices', 'stockMovements', 'inventoryLayers', 'operationReceipts', 'paymentDocuments', 'checks', 'syncQueue'];
    const result = { invoiceId: null, duplicate: false };
    return runAtomic(db, names, stores => {
      const receiptRequest = stores.operationReceipts.get(operationId);
      receiptRequest.onsuccess = () => {
        if (receiptRequest.result) {
          result.invoiceId = receiptRequest.result.invoiceId;
          result.duplicate = true;
          return;
        }

        const productIds = [...grouped.keys()];
        const found = new Map();
        let pending = productIds.length;
        const commitAfterReads = () => {
          for (const [productId, qty] of grouped) {
            const product = found.get(productId);
            if (!product) {
              // Abort the enclosing transaction through the request's transaction.
              receiptRequest.transaction.abort();
              return;
            }
            const oldStock = Number(product.stock || 0);
            if (!Number.isFinite(oldStock)) {
              receiptRequest.transaction.abort();
              return;
            }
            product.stock = oldStock + qty;
            stores.products.put(product);
          }

          const invoiceToSave = { ...invoice, items: invoice.items.map(line=>({...line,costPrice:Number(line.costPrice??line.price??0)*purchaseCostFactor})), syncRevision: 1 };
          const invoiceRequest = stores.invoices.add(invoiceToSave);
          invoiceRequest.onsuccess = () => {
            const invoiceId = invoiceRequest.result;
            result.invoiceId = invoiceId;
            for (const line of invoiceToSave.items) {
              const product = found.get(line.productId);
              const qty = Number(line.qty);
              const unitCost = Number(line.costPrice ?? line.price ?? 0);
              stores.inventoryLayers.add({ productId: Number(line.productId), barcode: String(product && product.barcode || '').trim(), remainingQty: qty, initialQty: qty, unitCost, sourceType: 'purchase', sourceId: String(invoiceId), createdAt: new Date().toISOString(), allocations: [] });
            }
            for (const [productId, qty] of grouped) {
              stores.stockMovements.add({
                productId,
                delta: qty,
                movementType: 'purchase',
                source: 'invoice',
                sourceId: String(invoiceId),
                operationId,
                createdAt: new Date().toISOString(),
                note: 'Purchase invoice stock-in'
              });
            }
            for (const template of (paymentTemplates || [])) {
              const payment = {
                ...template,
                invoiceId,
                invoiceType: 'purchase',
                direction: 'pay',
                partyId: invoice.partyId || null,
                partyName: invoice.partyName || '',
                date: template.date || invoice.date,
                balance: Math.max(0, Number(invoice.total || 0) - Math.min(Number(invoice.total || 0), Number(invoice.paidAmount || 0)))
              };
              if (template.method === 'check') {
                const check = {
                  amount: Number(template.amount || 0),
                  partyId: invoice.partyId || null,
                  partyName: invoice.partyName || '',
                  number: String(template.checkNum || template.number || ''),
                  issueDate: template.issueDate || template.jalaliDate || '',
                  dueDate: template.checkDue || template.dueDate || '',
                  date: Number(template.date || invoice.date || Date.now()),
                  note: template.note || '',
                  status: 'pending',
                  statusDate: '',
                  direction: 'pay',
                  invoiceId,
                  invoiceType: 'purchase'
                };
                const checkRequest = stores.checks.add(check);
                checkRequest.onsuccess = () => {
                  const checkId = checkRequest.result;
                  const linkedPayment = { ...payment, checkId, checkStatus: 'pending' };
                  const paymentRequest = stores.paymentDocuments.add(linkedPayment);
                  paymentRequest.onsuccess = () => {
                    stores.checks.put({ ...check, id: checkId, paymentDocumentId: paymentRequest.result });
                  };
                };
              } else {
                stores.paymentDocuments.add(payment);
              }
            }
            outboxApi.enqueue(stores.syncQueue, {
              operationId, entityType: 'invoice', entityId: invoiceId,
              operationType: 'purchase', payload: { ...invoiceToSave, id: invoiceId },
              baseRevision: 0, localRevision: 1
            });
            stores.operationReceipts.add({
              operationId,
              operationType: 'purchase',
              invoiceId,
              createdAt: new Date().toISOString()
            });
          };
        };

        for (const productId of productIds) {
          const request = stores.products.get(productId);
          request.onsuccess = () => {
            if (request.result) found.set(productId, request.result);
            pending -= 1;
            if (pending === 0) {
              for (const id of productIds) {
                if (!found.has(id)) {
                  receiptRequest.transaction.abort();
                  return;
                }
              }
              commitAfterReads();
            }
          };
        }
      };
      return result;
    });
  }

  return { commitPurchaseV21 };
});

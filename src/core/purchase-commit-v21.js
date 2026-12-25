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
  if (root) root.HesabManPurchaseCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi, outboxApi, costApi, stockLedgerApi) {
  'use strict';

  const { runAtomic } = atomicApi || {};
  const {getAverageCost,getInventoryValue,applyValueDelta}=costApi||{};
  const {balanceForProduct}=stockLedgerApi||{};

  function commitPurchaseV21(db, invoice, paymentTemplates, operationId) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!outboxApi || typeof outboxApi.enqueue !== 'function') return Promise.reject(new Error('Sync outbox is unavailable'));
    if (typeof balanceForProduct !== 'function') return Promise.reject(new Error('Stock ledger helper unavailable'));
    if (!invoice || invoice.type !== 'purchase') return Promise.reject(new TypeError('A purchase invoice is required'));
    if (!Array.isArray(invoice.items) || invoice.items.length === 0) return Promise.reject(new Error('Purchase invoice has no items'));
    if (!operationId) return Promise.reject(new TypeError('A stable operation ID is required'));
    if (!getAverageCost || !getInventoryValue || !applyValueDelta) return Promise.reject(new Error('Inventory cost helper unavailable'));
    const groupedCost = new Map(), grouped = new Map();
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
      groupedCost.set(productId, (groupedCost.get(productId) || 0) + qty * unitCost);
    }
    const names = ['products', 'invoices', 'stockMovements', 'operationReceipts', 'paymentDocuments', 'checks', 'syncQueue'];
    const result = { invoiceId: null, duplicate: false };
    return runAtomic(db, names, stores => {
      const receiptRequest = stores.operationReceipts.get(operationId);
      receiptRequest.onsuccess = () => {
        if (receiptRequest.result) {
          result.invoiceId = receiptRequest.result.invoiceId;
          result.duplicate = true;
          return;
        }
        const movementRequest = stores.stockMovements.getAll();
        movementRequest.onsuccess = () => {
          const movements = movementRequest.result || [];
          const productIds = [...grouped.keys()], found = new Map();
          let pending = productIds.length;
          const commitAfterReads = () => {
            const ledgerStocks = new Map();
            for (const [productId] of grouped) {
              const product = found.get(productId);
              let ledgerStock;
              try { ledgerStock = balanceForProduct(movements, productId); } catch (_) { receiptRequest.transaction.abort(); return; }
              if (!product || !Number.isFinite(ledgerStock)) { receiptRequest.transaction.abort(); return; }
              ledgerStocks.set(productId, ledgerStock);
            }
            for (const [productId, qty] of grouped) {
              const product = found.get(productId), ledgerStock = ledgerStocks.get(productId);
              product.stock = ledgerStock;
              product.inventoryValue = getInventoryValue(product);
              product.averageCost = getAverageCost(product);
              product.stock = ledgerStock + qty;
              applyValueDelta(product, groupedCost.get(productId) || 0);
              stores.products.put(product);
            }
            const invoiceToSave = {
              ...invoice,
              items: invoice.items.map(line => ({ ...line, costPrice: Number(line.costPrice ?? line.price ?? 0) * purchaseCostFactor })),
              syncRevision: 1
            };
            const invoiceRequest = stores.invoices.add(invoiceToSave);
            invoiceRequest.onsuccess = () => {
              const invoiceId = invoiceRequest.result;
              result.invoiceId = invoiceId;
              for (const [productId, qty] of grouped) stores.stockMovements.add({
                productId, delta: qty, movementType: 'purchase', source: 'invoice',
                sourceId: String(invoiceId), operationId, createdAt: new Date().toISOString(),
                note: 'Purchase invoice stock-in'
              });
              for (const template of (paymentTemplates || [])) {
                const payment = {
                  ...template, invoiceId, invoiceType: 'purchase', direction: 'pay',
                  partyId: invoice.partyId || null, partyName: invoice.partyName || '',
                  date: template.date || invoice.date,
                  balance: Math.max(0, Number(invoice.total || 0) - Math.min(Number(invoice.total || 0), Number(invoice.paidAmount || 0)))
                };
                if (template.method === 'check') {
                  const check = {
                    amount: Number(template.amount || 0), partyId: invoice.partyId || null,
                    partyName: invoice.partyName || '', number: String(template.checkNum || template.number || ''),
                    issueDate: template.issueDate || template.jalaliDate || '',
                    dueDate: template.checkDue || template.dueDate || '',
                    date: Number(template.date || invoice.date || Date.now()), note: template.note || '',
                    status: 'pending', statusDate: '', direction: 'pay', invoiceId, invoiceType: 'purchase'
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
                } else stores.paymentDocuments.add(payment);
              }
              outboxApi.enqueue(stores.syncQueue, {
                operationId, entityType: 'invoice', entityId: invoiceId,
                operationType: 'purchase', payload: { ...invoiceToSave, id: invoiceId },
                baseRevision: 0, localRevision: 1
              });
              stores.operationReceipts.add({ operationId, operationType: 'purchase', invoiceId, createdAt: new Date().toISOString() });
            };
          };
          for (const productId of productIds) {
            const request = stores.products.get(productId);
            request.onsuccess = () => {
              if (request.result) found.set(productId, request.result);
              pending -= 1;
              if (pending === 0) {
                if (productIds.some(id => !found.has(id))) { receiptRequest.transaction.abort(); return; }
                commitAfterReads();
              }
            };
          }
        };
      };
      return result;
    });
  }
  return { commitPurchaseV21 };
});

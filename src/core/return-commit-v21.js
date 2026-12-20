(function (root, factory) {
  let atomicApi = root && root.HesabManAtomicIndexedDB;
  if (typeof module === 'object' && module.exports) atomicApi = require('./atomic-indexeddb.js');
  const api = factory(atomicApi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HesabManReturnCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi) {
  'use strict';
  const { runAtomic } = atomicApi || {};

  function commitReturnV21(db, invoice, operationId, returnKind) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!['sale', 'purchase'].includes(returnKind)) return Promise.reject(new TypeError('returnKind must be sale or purchase'));
    const expectedType = returnKind;
    const returnType = returnKind === 'sale' ? 'saleReturn' : 'purchaseReturn';
    if (!invoice || invoice.type !== returnType) return Promise.reject(new TypeError('Return invoice type does not match return kind'));
    if (!Number.isInteger(Number(invoice.originalInvoiceId)) || !Array.isArray(invoice.items) || !invoice.items.length) {
      return Promise.reject(new TypeError('A return requires an original invoice and items'));
    }
    if (!operationId || typeof operationId !== 'string') return Promise.reject(new TypeError('A stable operation ID is required'));

    const grouped = new Map();
    for (const line of invoice.items) {
      const id = line && line.productId, qty = Number(line && line.qty);
      if (id === undefined || id === null || !Number.isFinite(qty) || qty <= 0) {
        return Promise.reject(new Error('Return contains an invalid product or quantity'));
      }
      grouped.set(id, (grouped.get(id) || 0) + qty);
    }

    const result = { invoiceId: null, duplicate: false };
    return runAtomic(db, ['products', 'invoices', 'stockMovements', 'operationReceipts'], stores => {
      const receiptRequest = stores.operationReceipts.get(operationId);
      receiptRequest.onsuccess = () => {
        if (receiptRequest.result) {
          result.invoiceId = receiptRequest.result.invoiceId;
          result.duplicate = true;
          return;
        }
        const allInvoicesRequest = stores.invoices.getAll();
        allInvoicesRequest.onsuccess = () => {
          const allInvoices = allInvoicesRequest.result;
          const original = allInvoices.find(row => Number(row.id) === Number(invoice.originalInvoiceId));
          if (!original || original.type !== expectedType || !Array.isArray(original.items)) {
            receiptRequest.transaction.abort();
            return;
          }
          const purchasedOrSold = new Map();
          for (const line of original.items) {
            const qty = Number(line && line.qty), id = line && line.productId;
            if (id === undefined || id === null || !Number.isFinite(qty) || qty <= 0) {
              receiptRequest.transaction.abort(); return;
            }
            purchasedOrSold.set(id, (purchasedOrSold.get(id) || 0) + qty);
          }
          const returnedAlready = new Map();
          for (const row of allInvoices) {
            if (Number(row.originalInvoiceId) !== Number(invoice.originalInvoiceId) || row.type !== returnType) continue;
            for (const line of (row.items || [])) {
              const qty = Number(line && line.qty), id = line && line.productId;
              if (id === undefined || id === null || !Number.isFinite(qty) || qty < 0) {
                receiptRequest.transaction.abort(); return;
              }
              returnedAlready.set(id, (returnedAlready.get(id) || 0) + qty);
            }
          }
          for (const [id, qty] of grouped) {
            if (!purchasedOrSold.has(id) || qty + (returnedAlready.get(id) || 0) > purchasedOrSold.get(id)) {
              receiptRequest.transaction.abort(); return;
            }
          }

          const ids = [...grouped.keys()], found = new Map();
          let pending = ids.length;
          const commit = () => {
            for (const [id, qty] of grouped) {
              const product = found.get(id);
              if (!product || !Number.isFinite(Number(product.stock || 0)) ||
                  (returnKind === 'purchase' && Number(product.stock || 0) < qty)) {
                receiptRequest.transaction.abort(); return;
              }
            }
            for (const [id, qty] of grouped) {
              const product = found.get(id);
              product.stock = Number(product.stock || 0) + (returnKind === 'sale' ? qty : -qty);
              stores.products.put(product);
            }
            const addInvoice = stores.invoices.add({ ...invoice, type: returnType, operationId });
            addInvoice.onsuccess = () => {
              const invoiceId = addInvoice.result;
              result.invoiceId = invoiceId;
              for (const [productId, qty] of grouped) {
                const delta = returnKind === 'sale' ? qty : -qty;
                stores.stockMovements.add({
                  productId, delta, movementType: returnType, source: 'return',
                  sourceId: String(invoiceId), originalInvoiceId: invoice.originalInvoiceId,
                  operationId, createdAt: new Date().toISOString(), note: 'Return invoice stock movement'
                });
              }
              stores.operationReceipts.add({
                operationId, operationType: returnType, invoiceId,
                originalInvoiceId: invoice.originalInvoiceId, createdAt: new Date().toISOString()
              });
            };
          };
          for (const id of ids) {
            const request = stores.products.get(id);
            request.onsuccess = () => {
              if (request.result) found.set(id, request.result);
              pending -= 1;
              if (pending === 0) {
                if (ids.some(id => !found.has(id))) { receiptRequest.transaction.abort(); return; }
                commit();
              }
            };
          }
        };
      };
      return result;
    });
  }

  return { commitReturnV21 };
});

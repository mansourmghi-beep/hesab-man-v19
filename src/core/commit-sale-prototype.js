'use strict';

const { runAtomic } = require('./atomic-indexeddb');

/**
 * Isolated proof of concept only; it is not connected to the production UI.
 * Stores expected: products, invoices, movements, receipts.
 * receipts must use operationId as keyPath.
 */
function commitSalePrototype(db, invoice, operationId) {
  if (!operationId || typeof operationId !== 'string') {
    return Promise.reject(new TypeError('operationId is required'));
  }
  if (!invoice || !Array.isArray(invoice.items) || invoice.items.length === 0) {
    return Promise.reject(new TypeError('A sale must contain at least one item'));
  }

  let savedInvoiceId;
  return runAtomic(db, ['products', 'invoices', 'movements', 'receipts'], stores => {
    const receiptRequest = stores.receipts.get(operationId);
    receiptRequest.onsuccess = () => {
      const existing = receiptRequest.result;
      if (existing) {
        savedInvoiceId = existing.invoiceId;
        return;
      }

      const totals = new Map();
      for (const item of invoice.items) {
        const qty = Number(item.qty);
        if (!item.productId || !Number.isFinite(qty) || qty <= 0) {
          stores.products.transaction.abort();
          return;
        }
        totals.set(item.productId, (totals.get(item.productId) || 0) + qty);
      }

      const loaded = new Map();
      let remaining = totals.size;
      for (const [productId] of totals) {
        const request = stores.products.get(productId);
        request.onsuccess = () => {
          loaded.set(productId, request.result);
          remaining -= 1;
          if (remaining !== 0) return;

          for (const [id, qty] of totals) {
            const product = loaded.get(id);
            if (!product || !Number.isFinite(Number(product.stock)) || Number(product.stock) < qty) {
              stores.products.transaction.abort();
              return;
            }
          }

          const addInvoice = stores.invoices.add({
            ...invoice,
            operationId,
            type: 'sale'
          });
          addInvoice.onsuccess = () => {
            savedInvoiceId = addInvoice.result;
            for (const [id, qty] of totals) {
              const product = loaded.get(id);
              product.stock = Number(product.stock) - qty;
              stores.products.put(product);
              stores.movements.add({
                operationId,
                invoiceId: savedInvoiceId,
                productId: id,
                delta: -qty,
                type: 'sale'
              });
            }
            stores.receipts.add({ operationId, invoiceId: savedInvoiceId });
          };
        };
      }
    };
  }).then(() => ({ invoiceId: savedInvoiceId }));
}

module.exports = { commitSalePrototype };

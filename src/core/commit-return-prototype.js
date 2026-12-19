'use strict';

const { runAtomic } = require('./atomic-indexeddb');

/**
 * Isolated return-invoice proof of concept; not connected to the application UI.
 * returnKind is "sale" (customer return; stock increases) or
 * "purchase" (return to supplier; stock decreases).
 * Original invoice items must use productId and qty.
 */
function commitReturnPrototype(db, invoice, operationId, returnKind) {
  if (!operationId || typeof operationId !== 'string') {
    return Promise.reject(new TypeError('operationId is required'));
  }
  if (!['sale', 'purchase'].includes(returnKind)) {
    return Promise.reject(new TypeError('returnKind must be sale or purchase'));
  }
  if (!invoice || !Number.isInteger(invoice.originalInvoiceId) ||
      !Array.isArray(invoice.items) || invoice.items.length === 0) {
    return Promise.reject(new TypeError('A return requires an original invoice and items'));
  }

  let savedInvoiceId;
  return runAtomic(db, ['products', 'invoices', 'movements', 'receipts'], stores => {
    const receiptRequest = stores.receipts.get(operationId);
    receiptRequest.onsuccess = () => {
      if (receiptRequest.result) {
        savedInvoiceId = receiptRequest.result.invoiceId;
        return;
      }

      const allInvoicesRequest = stores.invoices.getAll();
      allInvoicesRequest.onsuccess = () => {
        const original = allInvoicesRequest.result.find(row => row.id === invoice.originalInvoiceId);
        const expectedType = returnKind === 'sale' ? 'sale' : 'purchase';
        if (!original || original.type !== expectedType || !Array.isArray(original.items)) {
          stores.products.transaction.abort();
          return;
        }

        const originalQty = new Map();
        for (const item of original.items) {
          const qty = Number(item.qty);
          if (!item.productId || !Number.isFinite(qty) || qty <= 0) {
            stores.products.transaction.abort();
            return;
          }
          originalQty.set(item.productId, (originalQty.get(item.productId) || 0) + qty);
        }

        const alreadyReturned = new Map();
        for (const row of allInvoicesRequest.result) {
          if (row.originalInvoiceId !== invoice.originalInvoiceId ||
              !['saleReturn', 'purchaseReturn'].includes(row.type)) continue;
          for (const item of row.items || []) {
            alreadyReturned.set(item.productId,
              (alreadyReturned.get(item.productId) || 0) + Number(item.qty || 0));
          }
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

        for (const [id, qty] of totals) {
          if (!originalQty.has(id) ||
              qty + (alreadyReturned.get(id) || 0) > originalQty.get(id)) {
            stores.products.transaction.abort();
            return;
          }
        }

        const loaded = new Map();
        let remaining = totals.size;
        for (const [id] of totals) {
          const request = stores.products.get(id);
          request.onsuccess = () => {
            loaded.set(id, request.result);
            remaining -= 1;
            if (remaining !== 0) return;

            for (const [productId, qty] of totals) {
              const product = loaded.get(productId);
              if (!product || !Number.isFinite(Number(product.stock)) ||
                  (returnKind === 'purchase' && Number(product.stock) < qty)) {
                stores.products.transaction.abort();
                return;
              }
            }

            const type = returnKind === 'sale' ? 'saleReturn' : 'purchaseReturn';
            const addInvoice = stores.invoices.add({
              ...invoice, operationId, type, originalInvoiceId: invoice.originalInvoiceId
            });
            addInvoice.onsuccess = () => {
              savedInvoiceId = addInvoice.result;
              for (const [productId, qty] of totals) {
                const product = loaded.get(productId);
                const delta = returnKind === 'sale' ? qty : -qty;
                product.stock = Number(product.stock) + delta;
                stores.products.put(product);
                stores.movements.add({
                  operationId, invoiceId: savedInvoiceId,
                  originalInvoiceId: invoice.originalInvoiceId,
                  productId, delta, type
                });
              }
              stores.receipts.add({ operationId, invoiceId: savedInvoiceId });
            };
          };
        }
      };
    };
  }).then(() => ({ invoiceId: savedInvoiceId }));
}

module.exports = { commitReturnPrototype };

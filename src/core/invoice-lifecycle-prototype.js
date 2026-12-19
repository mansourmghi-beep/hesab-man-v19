'use strict';

const { runAtomic } = require('./atomic-indexeddb');

function aggregate(items) {
  if (!Array.isArray(items) || items.length === 0) throw new TypeError('Invoice items are required');
  const map = new Map();
  for (const item of items) {
    const qty = Number(item.qty);
    if (!item.productId || !Number.isFinite(qty) || qty <= 0) throw new TypeError('Invalid invoice item');
    map.set(item.productId, (map.get(item.productId) || 0) + qty);
  }
  return map;
}

function stockSign(type) {
  if (type === 'sale') return -1;
  if (type === 'purchase') return 1;
  throw new TypeError('Only sale and purchase invoices can be edited or voided by this prototype');
}

/** Atomically replace invoice lines and apply only the stock difference. */
function editInvoicePrototype(db, invoiceId, replacement, operationId) {
  if (!operationId || typeof operationId !== 'string') return Promise.reject(new TypeError('operationId is required'));
  let resultId;
  return runAtomic(db, ['products', 'invoices', 'movements', 'receipts'], stores => {
    const receipt = stores.receipts.get(operationId);
    receipt.onsuccess = () => {
      if (receipt.result) { resultId = receipt.result.invoiceId; return; }
      const req = stores.invoices.get(invoiceId);
      req.onsuccess = () => {
        const old = req.result;
        if (!old || old.voided) { stores.products.transaction.abort(); return; }
        let before, after, sign;
        try {
          sign = stockSign(old.type);
          before = aggregate(old.items);
          after = aggregate(replacement.items);
        } catch (_) { stores.products.transaction.abort(); return; }
        const ids = new Set([...before.keys(), ...after.keys()]);
        const changes = new Map([...ids].map(id => [id, (after.get(id) || 0) - (before.get(id) || 0)]));
        const loaded = new Map();
        let remaining = ids.size;
        for (const id of ids) {
          const get = stores.products.get(id);
          get.onsuccess = () => {
            loaded.set(id, get.result);
            if (--remaining) return;
            for (const [productId, change] of changes) {
              const p = loaded.get(productId);
              if (!p || !Number.isFinite(Number(p.stock)) || Number(p.stock) + sign * change < 0) {
                stores.products.transaction.abort(); return;
              }
            }
            const updated = { ...old, ...replacement, id: invoiceId, type: old.type, operationId };
            const putInvoice = stores.invoices.put(updated);
            putInvoice.onsuccess = () => {
              resultId = invoiceId;
              for (const [productId, change] of changes) {
                if (!change) continue;
                const p = loaded.get(productId);
                const delta = sign * change;
                p.stock = Number(p.stock) + delta;
                stores.products.put(p);
                stores.movements.add({ operationId, invoiceId, productId, delta, type: 'invoiceEdit' });
              }
              stores.receipts.add({ operationId, invoiceId });
            };
          };
        }
      };
    };
  }).then(() => ({ invoiceId: resultId }));
}

/** Soft-void an invoice and write compensating stock movements atomically. */
function voidInvoicePrototype(db, invoiceId, operationId) {
  if (!operationId || typeof operationId !== 'string') return Promise.reject(new TypeError('operationId is required'));
  let resultId;
  return runAtomic(db, ['products', 'invoices', 'movements', 'receipts'], stores => {
    const receipt = stores.receipts.get(operationId);
    receipt.onsuccess = () => {
      if (receipt.result) { resultId = receipt.result.invoiceId; return; }
      const req = stores.invoices.get(invoiceId);
      req.onsuccess = () => {
        const invoice = req.result;
        if (!invoice || invoice.voided) { stores.products.transaction.abort(); return; }
        let quantities, sign;
        try { quantities = aggregate(invoice.items); sign = stockSign(invoice.type); }
        catch (_) { stores.products.transaction.abort(); return; }
        const loaded = new Map();
        let remaining = quantities.size;
        for (const [id] of quantities) {
          const get = stores.products.get(id);
          get.onsuccess = () => {
            loaded.set(id, get.result);
            if (--remaining) return;
            for (const [productId, qty] of quantities) {
              const p = loaded.get(productId);
              if (!p || !Number.isFinite(Number(p.stock)) || Number(p.stock) - sign * qty < 0) {
                stores.products.transaction.abort(); return;
              }
            }
            const put = stores.invoices.put({ ...invoice, voided: true, voidOperationId: operationId });
            put.onsuccess = () => {
              resultId = invoiceId;
              for (const [productId, qty] of quantities) {
                const p = loaded.get(productId);
                const delta = -sign * qty;
                p.stock = Number(p.stock) + delta;
                stores.products.put(p);
                stores.movements.add({ operationId, invoiceId, productId, delta, type: 'invoiceVoid' });
              }
              stores.receipts.add({ operationId, invoiceId });
            };
          };
        }
      };
    };
  }).then(() => ({ invoiceId: resultId }));
}

module.exports = { editInvoicePrototype, voidInvoicePrototype };

(function (root, factory) {
  let atomicApi = root && root.HesabManAtomicIndexedDB;
  if (typeof module === 'object' && module.exports) atomicApi = require('./atomic-indexeddb.js');
  const api = factory(atomicApi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HesabManProductCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi) {
  'use strict';

  const { runAtomic } = atomicApi || {};

  function commitProductV21(db, product, existingId, operationId) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!product || !String(product.name || '').trim()) return Promise.reject(new Error('A product name is required'));
    if (!Number.isFinite(Number(product.stock))) return Promise.reject(new Error('Product stock must be a finite number'));
    if (!operationId) return Promise.reject(new TypeError('A stable operation ID is required'));

    const result = { productId: existingId ?? null, duplicate: false };
    return runAtomic(db, ['products', 'stockMovements', 'operationReceipts'], stores => {
      const receiptRequest = stores.operationReceipts.get(operationId);
      receiptRequest.onsuccess = () => {
        if (receiptRequest.result) {
          result.productId = receiptRequest.result.productId;
          result.duplicate = true;
          return;
        }

        const saveReceipt = productId => {
          stores.operationReceipts.add({
            operationId,
            operationType: existingId == null ? 'product-create' : 'product-update',
            productId,
            createdAt: new Date().toISOString()
          });
        };
        const writeMovement = (productId, delta, movementType, note) => {
          if (delta === 0) return;
          stores.stockMovements.add({
            productId,
            delta,
            movementType,
            source: 'product-form',
            sourceId: String(productId),
            operationId,
            createdAt: new Date().toISOString(),
            note
          });
        };

        if (existingId != null) {
          const getRequest = stores.products.get(existingId);
          getRequest.onsuccess = () => {
            const previous = getRequest.result;
            if (!previous) {
              receiptRequest.transaction.abort();
              return;
            }
            const oldStock = Number(previous.stock || 0);
            const newStock = Number(product.stock);
            if (!Number.isFinite(oldStock)) {
              receiptRequest.transaction.abort();
              return;
            }
            const updated = { ...previous, ...product, id: existingId };
            stores.products.put(updated);
            result.productId = existingId;
            writeMovement(existingId, newStock - oldStock, 'manual-adjustment', 'Stock changed from product edit form');
            saveReceipt(existingId);
          };
        } else {
          const newProduct = { ...product };
          delete newProduct.id;
          const addRequest = stores.products.add(newProduct);
          addRequest.onsuccess = () => {
            const productId = addRequest.result;
            result.productId = productId;
            writeMovement(productId, Number(product.stock), 'opening', 'Opening stock entered when creating product');
            saveReceipt(productId);
          };
        }
      };
      return result;
    });
  }

  return { commitProductV21 };
});

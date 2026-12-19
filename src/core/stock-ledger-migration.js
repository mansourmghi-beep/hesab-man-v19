(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HesabManStockLedgerMigration = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function upgradeStockLedgerV5(database, transaction, oldVersion) {
    if (oldVersion >= 5) return;

    let movements;
    if (!database.objectStoreNames.contains('stockMovements')) {
      movements = database.createObjectStore('stockMovements', { keyPath: 'id', autoIncrement: true });
    } else {
      movements = transaction.objectStore('stockMovements');
    }

    if (!movements.indexNames.contains('byProductId')) {
      movements.createIndex('byProductId', 'productId', { unique: false });
    }
    if (!movements.indexNames.contains('byCreatedAt')) {
      movements.createIndex('byCreatedAt', 'createdAt', { unique: false });
    }

    if (!database.objectStoreNames.contains('operationReceipts')) {
      database.createObjectStore('operationReceipts', { keyPath: 'operationId' });
    }

    // Existing stock is the only trustworthy opening snapshot. Do not invent
    // historical purchase/sale movements from legacy invoices.
    if (!database.objectStoreNames.contains('products')) return;
    const products = transaction.objectStore('products');
    const cursorRequest = products.openCursor();
    cursorRequest.onsuccess = function () {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      const product = cursor.value || {};
      const quantity = Number(product.stock ?? 0);
      if (Number.isFinite(quantity) && quantity !== 0) {
        movements.add({
          productId: product.id,
          delta: quantity,
          movementType: 'opening',
          source: 'migration-v4-to-v5',
          sourceId: String(product.id),
          operationId: 'migration-v5-opening-' + String(product.id),
          createdAt: new Date().toISOString(),
          note: 'Opening balance migrated from the v4 product stock snapshot'
        });
      }
      cursor.continue();
    };
  }

  return { upgradeStockLedgerV5 };
});

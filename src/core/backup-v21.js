(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HesabManBackupV21 = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORE_NAMES = [
    'products', 'parties', 'invoices', 'checks', 'staffNotes',
    'paymentDocuments', 'staffPersonalExpenses', 'storeExpenses', 'bankAccounts', 'checkbooks',
    'stockMovements', 'inventoryCostLayers', 'operationReceipts', 'syncQueue'
  ];
  const LEGACY_ARRAY_STORES = [
    'products', 'parties', 'invoices', 'checks', 'staffNotes',
    'staffPersonalExpenses', 'storeExpenses', 'paymentDocuments', 'bankAccounts', 'checkbooks'
  ];

  function assertRecordKeys(name, records) {
    const seen = new Set();
    for (const record of records) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw new TypeError('Invalid record in ' + name);
      }
      const key = name === 'operationReceipts' ? record.operationId : record.id;
      if ((typeof key !== 'string' && typeof key !== 'number') || key === '' || !Number.isFinite(typeof key === 'number' ? key : 1)) {
        throw new TypeError('Missing or invalid key in ' + name);
      }
      const token = typeof key + ':' + String(key);
      if (seen.has(token)) throw new TypeError('Duplicate key in ' + name);
      seen.add(token);
    }
  }

  function normalizeBackup(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Invalid backup document');
    if ((input.schemaVersion === 2 || input.schemaVersion === 3) && input.stores && typeof input.stores === 'object') {
      const stores = {};
      for (const name of STORE_NAMES) {
        if (name === 'syncQueue' && input.stores[name] === undefined && input.schemaVersion === 2) { stores[name] = []; continue; }
        if ((name === 'inventoryCostLayers' || name === 'bankAccounts' || name === 'checkbooks') && input.stores[name] === undefined) { stores[name] = []; continue; }
        if (!Array.isArray(input.stores[name])) throw new TypeError('Missing or invalid store: ' + name);
        stores[name] = input.stores[name];
      }
      return { schemaVersion: 2, stores };
    }

    // Backward compatibility with the app's original version-1 JSON backups.
    if (input.version === 1) {
      const stores = {};
      for (const name of LEGACY_ARRAY_STORES) {
        stores[name] = input[name] === undefined ? [] : input[name];
        if (!Array.isArray(stores[name])) throw new TypeError('Invalid legacy store: ' + name);
      }
      stores.stockMovements = [];
      stores.inventoryCostLayers = [];
      stores.operationReceipts = [];
      stores.syncQueue = [];
      // A v1 backup did not contain the stock ledger. Preserve the only
      // trustworthy stock snapshot as explicit legacy opening movements.
      for (let productIndex = 0; productIndex < stores.products.length; productIndex += 1) {
        const product = stores.products[productIndex];
        const quantity = Number(product && product.stock || 0);
        if (quantity !== 0) {
          stores.stockMovements.push({
            id: productIndex + 1,
            productId: product.id, delta: quantity, movementType: 'opening',
            source: 'legacy-backup-v1', sourceId: String(product.id),
            operationId: 'legacy-backup-v1-opening-' + String(product.id),
            createdAt: input.exportedAt || new Date(0).toISOString(),
            note: 'Opening balance reconstructed from a version-1 backup'
          });
        }
      }
      return { schemaVersion: 2, stores };
    }
    throw new TypeError('Unsupported backup format');
  }

  function validateBackup(input) {
    const normalized = normalizeBackup(input);
    for (const name of STORE_NAMES) assertRecordKeys(name, normalized.stores[name]);
    return normalized;
  }

  function transactionResult(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('Backup transaction aborted'));
      tx.onerror = () => reject(tx.error || new Error('Backup transaction failed'));
    });
  }

  async function exportBackup(db) {
    const tx = db.transaction(STORE_NAMES, 'readonly');
    const done = transactionResult(tx);
    const requests = STORE_NAMES.map(name => new Promise((resolve, reject) => {
      const request = tx.objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error('Could not read ' + name));
    }));
    const rows = await Promise.all(requests);
    const stores = Object.fromEntries(STORE_NAMES.map((name, index) => [name, rows[index]]));
    await done;
    return {
      app: 'HesabMan',
      schemaVersion: 3,
      databaseVersion: 7,
      exportedAt: new Date().toISOString(),
      stores
    };
  }

  async function restoreBackupAtomic(db, input) {
    const normalized = validateBackup(input);
    const tx = db.transaction(STORE_NAMES, 'readwrite');
    const done = transactionResult(tx);
    try {
      for (const name of STORE_NAMES) {
        const objectStore = tx.objectStore(name);
        objectStore.clear();
        for (const record of normalized.stores[name]) objectStore.put(record);
      }
    } catch (error) {
      try { tx.abort(); } catch (_) {}
      throw error;
    }
    await done;
    return {
      restoredStores: STORE_NAMES.length,
      restoredRecords: STORE_NAMES.reduce((sum, name) => sum + normalized.stores[name].length, 0)
    };
  }

  return { STORE_NAMES, validateBackup, exportBackup, restoreBackupAtomic };
});

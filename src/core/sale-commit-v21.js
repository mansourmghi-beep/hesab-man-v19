(function (root, factory) {
  let atomicApi = root && root.HesabManAtomicIndexedDB;
  let outboxApi = root && root.HesabManSyncOutbox;
  let layersApi = root && root.HesabManInventoryLayersV22;
  if (typeof module === 'object' && module.exports) {
    atomicApi = require('./atomic-indexeddb.js');
    outboxApi = require('./sync-outbox-v21.js');
    layersApi = require('./inventory-layers-v22.js');
  }
  const api = factory(atomicApi, outboxApi, layersApi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HesabManSaleCommit = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (atomicApi, outboxApi, layersApi) {
  'use strict';
  const { runAtomic } = atomicApi || {};
  function commitSaleV21(db, invoice, paymentTemplates, operationId) {
    if (typeof runAtomic !== 'function') return Promise.reject(new Error('Atomic IndexedDB helper is unavailable'));
    if (!outboxApi || typeof outboxApi.enqueue !== 'function') return Promise.reject(new Error('Sync outbox is unavailable'));
    if (!layersApi || typeof layersApi.consumeCheapest !== 'function') return Promise.reject(new Error('Layered inventory helper is unavailable'));
    if (!invoice || invoice.type !== 'sale') return Promise.reject(new TypeError('A sale invoice is required'));
    if (!Array.isArray(invoice.items) || invoice.items.length === 0) return Promise.reject(new Error('Sale invoice has no items'));
    if (!operationId) return Promise.reject(new TypeError('A stable operation ID is required'));
    const grouped = new Map();
    for (const line of invoice.items) {
      const id = line && line.productId, qty = Number(line && line.qty);
      if (id === undefined || id === null || !Number.isFinite(qty) || qty <= 0) return Promise.reject(new Error('Sale invoice contains an invalid product or quantity'));
      grouped.set(Number(id), (grouped.get(Number(id)) || 0) + qty);
    }
    const result = { invoiceId: null, duplicate: false };
    return runAtomic(db, ['products','invoices','stockMovements','inventoryLayers','operationReceipts','paymentDocuments','syncQueue'], stores => {
      const receiptRequest = stores.operationReceipts.get(operationId);
      receiptRequest.onsuccess = () => {
        if (receiptRequest.result) { result.invoiceId = receiptRequest.result.invoiceId; result.duplicate = true; return; }
        const ids = [...grouped.keys()], found = new Map();
        const layerRequest = stores.inventoryLayers.getAll();
        layerRequest.onsuccess = () => {
          const layers = layerRequest.result || [];
          let pending = ids.length;
          const commit = () => {
            for (const [id, qty] of grouped) {
              const product = found.get(id);
              if (!product || !Number.isFinite(Number(product.stock || 0)) || Number(product.stock || 0) < qty) { receiptRequest.transaction.abort(); return; }
            }
            const savedItems = [];
            try {
              for (const line of invoice.items) {
                const product = found.get(Number(line.productId));
                const barcode = String(line.barcode ?? (product && product.barcode) ?? '').trim();
                const consumed = layersApi.consumeCheapest(layers, Number(line.qty), { productId: Number(line.productId), barcode });
                savedItems.push({ ...line, barcode, costPrice: consumed.unitCost, costTotal: consumed.costTotal, costAllocations: consumed.allocations });
              }
            } catch (_) { receiptRequest.transaction.abort(); return; }
            for (const layer of layers) {
              if (layer.id != null) stores.inventoryLayers.put(layer);
            }
            for (const [id, qty] of grouped) {
              const product = found.get(id);
              product.stock = Number(product.stock || 0) - qty;
              stores.products.put(product);
            }
            const invoiceToSave = { ...invoice, items: savedItems, syncRevision: 1 };
            const invoiceRequest = stores.invoices.add(invoiceToSave);
            invoiceRequest.onsuccess = () => {
              const invoiceId = invoiceRequest.result; result.invoiceId = invoiceId;
              for (const [productId, qty] of grouped) stores.stockMovements.add({
                productId, delta: -qty, movementType: 'sale', source: 'invoice', sourceId: String(invoiceId),
                operationId, createdAt: new Date().toISOString(), note: 'Sale invoice stock-out'
              });
              for (const template of (paymentTemplates || [])) stores.paymentDocuments.add({
                ...template, invoiceId, invoiceType: 'sale', partyId: invoice.partyId || null,
                partyName: invoice.partyName || '', date: template.date || invoice.date,
                balance: Number(invoice.total || 0) - Number(invoice.paidAmount || 0)
              });
              outboxApi.enqueue(stores.syncQueue, {
                operationId, entityType: 'invoice', entityId: invoiceId,
                operationType: 'sale', payload: { ...invoiceToSave, id: invoiceId },
                baseRevision: 0, localRevision: 1
              });
              stores.operationReceipts.add({ operationId, operationType: 'sale', invoiceId, createdAt: new Date().toISOString() });
            };
          };
          for (const id of ids) {
            const request = stores.products.get(id);
            request.onsuccess = () => {
              if (request.result) found.set(id, request.result);
              pending -= 1;
              if (pending === 0) {
                if (ids.some(productId => !found.has(productId))) { receiptRequest.transaction.abort(); return; }
                commit();
              }
            };
          }
        };
      };
      return result;
    });
  }
  return { commitSaleV21 };
});

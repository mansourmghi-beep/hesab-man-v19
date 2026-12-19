'use strict';

const { runAtomic } = require('./atomic-indexeddb');

const CHECK_STATES = new Set(['pending', 'passed', 'returned']);

function validAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new TypeError('Payment amount must be a non-negative number');
  return n;
}

function recomputeInvoice(invoice, documents) {
  const linked = documents.filter(d => Number(d.invoiceId) === Number(invoice.id) && !d.voided);
  const paidAmount = linked.reduce((sum, d) => {
    if (d.checkId && d.checkStatus !== 'passed') return sum;
    return sum + Number(d.amount || 0);
  }, 0);
  const total = Number(invoice.total || 0);
  if (paidAmount > total + 0.0001) throw new RangeError('Payments exceed invoice total');
  return { ...invoice, paidAmount, balance: Math.max(0, total - paidAmount), settled: paidAmount >= total - 0.0001 };
}

/**
 * Apply a check-state transition atomically with its payment document and invoice.
 * Policy: pending and returned checks are not recognized as payment; only passed
 * checks contribute to paidAmount. Cash/non-check documents remain recognized.
 */
function setCheckStatusAtomic(db, checkId, status, statusDate, operationId) {
  if (!CHECK_STATES.has(status)) return Promise.reject(new TypeError('Invalid check status'));
  if (!operationId) return Promise.reject(new TypeError('operationId is required'));
  let result;
  return runAtomic(db, ['checks', 'paymentDocuments', 'invoices', 'receipts'], stores => {
    const receipt = stores.receipts.get(operationId);
    receipt.onsuccess = () => {
      if (receipt.result) { result = receipt.result; return; }
      const checkReq = stores.checks.get(checkId);
      checkReq.onsuccess = () => {
        const check = checkReq.result;
        if (!check) { stores.checks.transaction.abort(); return; }
        const docReq = stores.paymentDocuments.get(check.paymentDocumentId);
        docReq.onsuccess = () => {
          const updatedDoc = docReq.result
            ? { ...docReq.result, checkStatus: status, checkStatusDate: statusDate }
            : null;
          stores.checks.put({ ...check, status, statusDate, operationId });
          const commitReceipt = invoiceId => {
            stores.receipts.put({ operationId, checkId, invoiceId: invoiceId ?? null });
            result = { checkId, invoiceId: invoiceId ?? null, status };
          };
          if (!updatedDoc) { commitReceipt(null); return; }
          stores.paymentDocuments.put(updatedDoc);
          if (updatedDoc.invoiceId == null) { commitReceipt(null); return; }
          const invoiceReq = stores.invoices.get(updatedDoc.invoiceId);
          invoiceReq.onsuccess = () => {
            if (!invoiceReq.result) { stores.invoices.transaction.abort(); return; }
            const allReq = stores.paymentDocuments.getAll();
            allReq.onsuccess = () => {
              try {
                const docs = allReq.result.map(d => d.id === updatedDoc.id ? updatedDoc : d);
                const updatedInvoice = recomputeInvoice(invoiceReq.result, docs);
                stores.invoices.put(updatedInvoice);
                commitReceipt(updatedInvoice.id);
              } catch (_) { stores.invoices.transaction.abort(); }
            };
          };
        };
      };
    };
  }).then(() => result);
}

/** Edit a payment document and recompute its invoice in the same transaction. */
function editPaymentAtomic(db, paymentId, patch, operationId) {
  if (!operationId) return Promise.reject(new TypeError('operationId is required'));
  let result;
  return runAtomic(db, ['paymentDocuments', 'invoices', 'receipts'], stores => {
    const receipt = stores.receipts.get(operationId);
    receipt.onsuccess = () => {
      if (receipt.result) { result = receipt.result; return; }
      const docReq = stores.paymentDocuments.get(paymentId);
      docReq.onsuccess = () => {
        const old = docReq.result;
        if (!old || old.voided) { stores.paymentDocuments.transaction.abort(); return; }
        let amount;
        try { amount = validAmount(patch.amount ?? old.amount); }
        catch (_) { stores.paymentDocuments.transaction.abort(); return; }
        const updatedDoc = { ...old, ...patch, amount, operationId };
        // Moving a payment between invoices needs a dedicated two-invoice transfer operation.
        // Reject it here so the original invoice cannot retain a stale paid/balance total.
        if (updatedDoc.invoiceId !== old.invoiceId) {
          stores.paymentDocuments.transaction.abort();
          return;
        }
        if (updatedDoc.invoiceId == null) {
          stores.paymentDocuments.put(updatedDoc);
          stores.receipts.put({ operationId, paymentId, invoiceId: null });
          result = { paymentId, invoiceId: null };
          return;
        }
        const invoiceReq = stores.invoices.get(updatedDoc.invoiceId);
        invoiceReq.onsuccess = () => {
          if (!invoiceReq.result) { stores.invoices.transaction.abort(); return; }
          const allReq = stores.paymentDocuments.getAll();
          allReq.onsuccess = () => {
            try {
              const docs = allReq.result.map(d => d.id === paymentId ? updatedDoc : d);
              const updatedInvoice = recomputeInvoice(invoiceReq.result, docs);
              stores.paymentDocuments.put(updatedDoc);
              stores.invoices.put(updatedInvoice);
              stores.receipts.put({ operationId, paymentId, invoiceId: updatedInvoice.id });
              result = { paymentId, invoiceId: updatedInvoice.id, paidAmount: updatedInvoice.paidAmount };
            } catch (_) { stores.invoices.transaction.abort(); }
          };
        };
      };
    };
  }).then(() => result);
}

/** Void a payment document while preserving its audit record. */
function voidPaymentAtomic(db, paymentId, operationId) {
  if (!operationId) return Promise.reject(new TypeError('operationId is required'));
  let result;
  return runAtomic(db, ['paymentDocuments', 'invoices', 'receipts'], stores => {
    const receipt = stores.receipts.get(operationId);
    receipt.onsuccess = () => {
      if (receipt.result) { result = receipt.result; return; }
      const docReq = stores.paymentDocuments.get(paymentId);
      docReq.onsuccess = () => {
        const old = docReq.result;
        if (!old || old.voided) { stores.paymentDocuments.transaction.abort(); return; }
        const updatedDoc = { ...old, voided: true, voidOperationId: operationId };
        const commit = invoice => {
          stores.paymentDocuments.put(updatedDoc);
          if (invoice) stores.invoices.put(invoice);
          stores.receipts.put({ operationId, paymentId, invoiceId: invoice?.id ?? null });
          result = { paymentId, invoiceId: invoice?.id ?? null };
        };
        if (old.invoiceId == null) { commit(null); return; }
        const invoiceReq = stores.invoices.get(old.invoiceId);
        invoiceReq.onsuccess = () => {
          if (!invoiceReq.result) { stores.invoices.transaction.abort(); return; }
          const allReq = stores.paymentDocuments.getAll();
          allReq.onsuccess = () => {
            try {
              const docs = allReq.result.map(d => d.id === paymentId ? updatedDoc : d);
              commit(recomputeInvoice(invoiceReq.result, docs));
            } catch (_) { stores.invoices.transaction.abort(); }
          };
        };
      };
    };
  }).then(() => result);
}

module.exports = { setCheckStatusAtomic, editPaymentAtomic, voidPaymentAtomic, recomputeInvoice };

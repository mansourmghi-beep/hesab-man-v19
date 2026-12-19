'use strict';

/**
 * Execute synchronous request-queuing work in one IndexedDB readwrite
 * transaction. The returned promise settles only after transaction complete
 * or abort. Do not await network/timers/user interaction inside work().
 *
 * For dependent reads, use request.onsuccess and queue subsequent requests
 * from that callback while the transaction is active.
 */
function runAtomic(db, storeNames, work, options = {}) {
  if (!db || typeof db.transaction !== 'function') {
    return Promise.reject(new TypeError('A valid IndexedDB database is required'));
  }
  if (!Array.isArray(storeNames) || storeNames.length === 0) {
    return Promise.reject(new TypeError('At least one object store is required'));
  }
  if (typeof work !== 'function') {
    return Promise.reject(new TypeError('Transaction work must be a function'));
  }

  return new Promise((resolve, reject) => {
    let tx;
    let result;
    let failure = null;
    try {
      tx = db.transaction([...new Set(storeNames)], options.mode || 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }

    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || tx.error || new Error('IndexedDB transaction aborted'));
    tx.onerror = () => { failure = failure || tx.error || new Error('IndexedDB transaction failed'); };

    const stores = Object.fromEntries(
      [...new Set(storeNames)].map(name => [name, tx.objectStore(name)])
    );

    try {
      result = work(stores, tx);
      if (result && typeof result.then === 'function') {
        failure = new TypeError('runAtomic work must not return a Promise; queue dependent requests in IDB callbacks');
        tx.abort();
      }
    } catch (error) {
      failure = error;
      try { tx.abort(); } catch (_) { reject(error); }
    }
  });
}

module.exports = { runAtomic };

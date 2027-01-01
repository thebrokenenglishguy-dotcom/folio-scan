/**
 * FolioScan IndexedDB Storage
 * Stores documents and scanned page image data offline on the device.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'folioscan_db';
  const DB_VERSION = 2;
  const STORE = 'documents';
  const PDF_META_STORE = 'pdf_meta';
  const PDF_BLOB_STORE = 'pdf_blobs';

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(PDF_META_STORE)) {
          db.createObjectStore(PDF_META_STORE, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(PDF_BLOB_STORE)) {
          db.createObjectStore(PDF_BLOB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function listDocs() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => {
        const rows = req.result || [];
        rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function getDoc(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function saveDoc(doc) {
    const db = await openDB();
    doc.updatedAt = Date.now();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const req = tx.objectStore(STORE).put(doc);
      req.onsuccess = () => resolve(doc);
      req.onerror = () => reject(req.error);
    });
  }

  async function deleteDoc(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const req = tx.objectStore(STORE).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function listPdfMeta() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(PDF_META_STORE, 'readonly');
      const req = tx.objectStore(PDF_META_STORE).getAll();
      req.onsuccess = () => {
        const rows = req.result || [];
        rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function savePdfMeta(meta) {
    const db = await openDB();
    meta.updatedAt = Date.now();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(PDF_META_STORE, 'readwrite');
      const req = tx.objectStore(PDF_META_STORE).put(meta);
      req.onsuccess = () => resolve(meta);
      req.onerror = () => reject(req.error);
    });
  }

  async function savePdfFile(meta, arrayBuffer) {
    const db = await openDB();
    meta.updatedAt = Date.now();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([PDF_META_STORE, PDF_BLOB_STORE], 'readwrite');
      tx.objectStore(PDF_META_STORE).put(meta);
      tx.objectStore(PDF_BLOB_STORE).put({ id: meta.id, data: arrayBuffer });
      tx.oncomplete = () => resolve(meta);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage transaction aborted'));
    });
  }

  async function getPdfFile(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([PDF_META_STORE, PDF_BLOB_STORE], 'readonly');
      const metaReq = tx.objectStore(PDF_META_STORE).get(id);
      const blobReq = tx.objectStore(PDF_BLOB_STORE).get(id);
      let meta = null;
      let blobRow = null;
      metaReq.onsuccess = () => { meta = metaReq.result || null; };
      blobReq.onsuccess = () => { blobRow = blobReq.result || null; };
      tx.oncomplete = () => {
        if (!meta || !blobRow || !blobRow.data) resolve(null);
        else resolve({ meta, data: blobRow.data });
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  async function deletePdfFile(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([PDF_META_STORE, PDF_BLOB_STORE], 'readwrite');
      tx.objectStore(PDF_META_STORE).delete(id);
      tx.objectStore(PDF_BLOB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  global.FolioStorage = {
    listDocs,
    getDoc,
    saveDoc,
    deleteDoc,
    listPdfMeta,
    savePdfMeta,
    savePdfFile,
    getPdfFile,
    deletePdfFile
  };
})(window);

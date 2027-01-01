/**
 * FolioScan Main Application Controller
 * Connects Library, Single Pages mode, Book Spread mode (Left/Right system),
 * Live Camera Capture + Retake, Page Editor, Interactive Reader, and PDF Export.
 */
(function () {
  'use strict';

  const BM = window.BookModel;
  const Store = window.FolioStorage;
  const Img = window.ImageProcessor;
  const Pdf = window.PdfExport;
  const PdfView = window.PdfViewer;

  const state = {
    docs: [],
    pdfs: [],
    activeDoc: null,
    // Camera
    stream: null,
    imageCapture: null,
    facingMode: 'environment',
    torchOn: false,
    camTargetSlot: null, // explicit slot index in Book Mode, or null for next open slot
    camSessionCount: 0,
    sessionFilter: null, // sticky filter kept until user changes it or exports PDF
    pendingShotRaw: null,
    pendingShotFilter: 'magic',
    pendingShotRotation: 0,
    pendingShotQuad: null, // normalized [tl,tr,br,bl] in unrotated raw image coordinates
    pendingAutoCrop: true,
    camEdgeEditing: false,
    // Retake / Upload slot target
    pendingImportSlot: null,
    retakePageId: null,
    retakeFromTray: false,
    savedCamTargetSlot: null,
    camTrayOpen: false,
    camTrayIndex: 0,
    camTrayGrid: false,
    // Arrange modal
    arrangePageId: null,
    arrangeTab: 'relative',
    arrangeSide: 'insert-before',
    arrangeSlotMode: 'shift',
    // Tap-to-swap mode
    swapSourceId: null,
    // Performance caches
    thumbCache: new Map(),
    thumbWarming: false,
    persistTimer: null,
    persistDirty: false,
    // Editor modal
    editorPageId: null,
    editorFilter: 'original',
    editorRotation: 0,
    editorQuad: null,
    editorCrop: { top: 0, bottom: 0, left: 0, right: 0 },
    // Unified Reader / PDF Book Viewer modal
    readerIndex: 0,
    readerTouchX: null,
    readerTouchY: null,
    readerSource: 'doc', // 'doc' | 'pdf'
    readerViewMode: 'double', // 'single' | 'double'
    readerDirection: 'horizontal', // 'horizontal' | 'vertical'
    readerSplitWide: true,
    readerCoverOnRight: false,
    readerZoom: 1,
    readerItems: [],
    readerRenderToken: 0,
    readerObserver: null,
    activePdfSession: null,
    activePdfMeta: null,
    // Export
    exportLayout: 'single',
    lastPdfBlob: null,
    lastPdfName: 'document.pdf',
    // PWA install prompt
    deferredInstall: null
  };

  // Shorthand DOM helper
  const $ = (id) => document.getElementById(id);

  const toastEl = $('toast');
  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
  }

  function makeId(prefix = 'id') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function formatRelative(ts) {
    const diff = Date.now() - (ts || Date.now());
    const min = Math.floor(diff / 60000);
    if (min < 1) return 'Just now';
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const days = Math.floor(hr / 24);
    if (days === 1) return 'Yesterday';
    if (days < 30) return `${days}d ago`;
    return new Date(ts).toLocaleDateString();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function safeFileName(title) {
    return (title || 'FolioScan-Document')
      .trim()
      .replace(/[^a-zA-Z0-9\-_ ]+/g, '')
      .replace(/\s+/g, '-')
      .slice(0, 60) || 'FolioScan-Document';
  }

  /* ----------------------------------------------------------------
     SVG Icon snippets
     ---------------------------------------------------------------- */
  const ICONS = {
    plus: '<svg viewBox="0 0 24 24" class="icon"><path d="M12 5v14M5 12h14"/></svg>',
    swap: '<svg viewBox="0 0 24 24" class="icon"><path d="M7 10h14l-4-4M17 14H3l4 4"/></svg>',
    up: '<svg viewBox="0 0 24 24" class="icon"><path d="m18 15-6-6-6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24" class="icon"><path d="m6 9 6 6 6-6"/></svg>',
    trash: '<svg viewBox="0 0 24 24" class="icon"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
    arrange: '<svg viewBox="0 0 24 24" class="icon"><path d="M2 6h8v12H2zM14 6h8v12h-8z"/></svg>',
    grip: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></svg>',
    close: '<svg viewBox="0 0 24 24" class="icon"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    eye: '<svg viewBox="0 0 24 24" class="icon"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>'
  };

  /* ----------------------------------------------------------------
     View Switching & Persistence
     ---------------------------------------------------------------- */
  function showView(viewId) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('view-active'));
    $(viewId).classList.add('view-active');
    window.scrollTo(0, 0);
  }

  function getPageThumb(page) {
    if (!page || page.type === 'blank') return '';
    if (page.thumbDataUrl) return page.thumbDataUrl;
    const cached = state.thumbCache.get(page.id);
    if (cached && cached.srcLen === (page.displayDataUrl || '').length) {
      return cached.thumb;
    }
    return page.displayDataUrl || '';
  }

  function scheduleThumbWarmup(doc) {
    if (!doc || state.thumbWarming || typeof Img.makeThumbnail !== 'function') return;
    const pending = (doc.pages || []).filter(
      (p) => p && p.type !== 'blank' && !p.thumbDataUrl && p.displayDataUrl
    );
    if (!pending.length) return;
    state.thumbWarming = true;
    const runNext = async (idx) => {
      try {
        if (!state.activeDoc || state.activeDoc.id !== doc.id || idx >= pending.length) {
          state.thumbWarming = false;
          if (state.persistDirty) schedulePersistActiveDoc();
          return;
        }
        const pg = pending[idx];
        const srcLen = (pg.displayDataUrl || '').length;
        const thumb = await Img.makeThumbnail(pg.displayDataUrl, 420, 0.72);
        if (thumb && pg.displayDataUrl && pg.displayDataUrl.length === srcLen) {
          pg.thumbDataUrl = thumb;
          state.thumbCache.set(pg.id, { srcLen, thumb });
          state.persistDirty = true;
          // Swap in-place so we don't re-render the whole page!
          document.querySelectorAll(`img[data-thumb-page-id="${pg.id}"]`).forEach((imgEl) => {
            if (imgEl.src !== thumb) imgEl.src = thumb;
          });
        }
      } catch (_) {}
      setTimeout(() => runNext(idx + 1), 32);
    };
    setTimeout(() => runNext(0), 120);
  }

  async function persistActiveDoc() {
    if (!state.activeDoc) return;
    if (state.persistTimer) {
      clearTimeout(state.persistTimer);
      state.persistTimer = null;
    }
    state.persistDirty = false;
    await Store.saveDoc(state.activeDoc);
    const idx = state.docs.findIndex((d) => d.id === state.activeDoc.id);
    if (idx >= 0) state.docs[idx] = state.activeDoc;
    else state.docs.unshift(state.activeDoc);
  }

  function schedulePersistActiveDoc(delayMs = 180) {
    if (!state.activeDoc) return;
    state.persistDirty = true;
    const idx = state.docs.findIndex((d) => d.id === state.activeDoc.id);
    if (idx >= 0) state.docs[idx] = state.activeDoc;
    else state.docs.unshift(state.activeDoc);
    if (state.persistTimer) clearTimeout(state.persistTimer);
    state.persistTimer = setTimeout(() => {
      state.persistTimer = null;
      if (state.persistDirty && state.activeDoc) {
        state.persistDirty = false;
        const saver = typeof Store.saveDocMeta === 'function'
          ? Store.saveDocMeta(state.activeDoc)
          : Store.saveDoc(state.activeDoc);
        saver.catch((err) => console.warn('Background meta save failed:', err));
      }
    }, delayMs);
  }

  async function flushPersistActiveDoc() {
    if (state.persistTimer || state.persistDirty) {
      if (state.persistTimer) {
        clearTimeout(state.persistTimer);
        state.persistTimer = null;
      }
      state.persistDirty = false;
      if (state.activeDoc) {
        const saver = typeof Store.saveDocMeta === 'function'
          ? Store.saveDocMeta(state.activeDoc)
          : Store.saveDoc(state.activeDoc);
        await saver;
      }
    }
  }

  window.addEventListener('pagehide', () => {
    if (state.persistDirty && state.activeDoc) {
      const saver = typeof Store.saveDocMeta === 'function'
        ? Store.saveDocMeta(state.activeDoc)
        : Store.saveDoc(state.activeDoc);
      saver.catch(() => {});
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && state.persistDirty && state.activeDoc) {
      const saver = typeof Store.saveDocMeta === 'function'
        ? Store.saveDocMeta(state.activeDoc)
        : Store.saveDoc(state.activeDoc);
      saver.catch(() => {});
    }
  });

  /* ----------------------------------------------------------------
     Library View
     ---------------------------------------------------------------- */
  function formatFileSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function loadLibrary() {
    try {
      const [docs, pdfs] = await Promise.all([
        Store.listDocs(),
        Store.listPdfMeta ? Store.listPdfMeta().catch(() => []) : Promise.resolve([])
      ]);
      state.docs = docs || [];
      state.pdfs = pdfs || [];
    } catch (err) {
      console.error(err);
      state.docs = [];
      state.pdfs = [];
    }
    renderLibrary();
  }

  function renderLibrary() {
    const listEl = $('doc-list');
    const emptyEl = $('doc-empty');
    listEl.innerHTML = '';

    const combined = [
      ...state.docs.map((doc) => ({ kind: 'doc', item: doc, updatedAt: doc.updatedAt || 0 })),
      ...state.pdfs.map((pdf) => ({ kind: 'pdf', item: pdf, updatedAt: pdf.updatedAt || 0 }))
    ].sort((a, b) => b.updatedAt - a.updatedAt);

    if (!combined.length) {
      emptyEl.classList.remove('hidden');
      return;
    }
    emptyEl.classList.add('hidden');

    combined.forEach((entry) => {
      if (entry.kind === 'pdf') {
        const pdf = entry.item;
        const card = document.createElement('article');
        card.className = 'doc-card';
        card.setAttribute('tabindex', '0');

        const badge = pdf.hasWideSpreads
          ? '<span class="doc-card-badge is-pdf-book">PDF Book</span>'
          : '<span class="doc-card-badge is-pdf">PDF</span>';

        const thumbHtml = pdf.thumbDataUrl
          ? `<img src="${pdf.thumbDataUrl}" alt="">`
          : '<div class="page-blank-face">PDF File</div>';

        const sheetsLabel = pdf.pageCount === 1 ? '1 sheet' : `${pdf.pageCount || 0} sheets`;
        const pagesLabel = pdf.hasWideSpreads
          ? `${sheetsLabel} · 2-up`
          : `${pdf.pageCount || 0} ${pdf.pageCount === 1 ? 'page' : 'pages'}`;

        card.innerHTML = `
          <div class="doc-card-thumb">
            ${badge}
            ${thumbHtml}
          </div>
          <div class="doc-card-body">
            <div class="doc-card-row">
              <span class="doc-card-title">${escapeHtml(pdf.name || 'Untitled PDF')}</span>
              <button class="doc-card-del" type="button" aria-label="Delete ${escapeHtml(pdf.name)}">${ICONS.trash}</button>
            </div>
            <span class="doc-card-meta">${pagesLabel} · ${formatFileSize(pdf.size)}</span>
          </div>
        `;

        card.addEventListener('click', (e) => {
          if (e.target.closest('.doc-card-del')) return;
          openSavedPdf(pdf.id);
        });
        card.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openSavedPdf(pdf.id);
          }
        });
        card.querySelector('.doc-card-del').addEventListener('click', async (e) => {
          e.stopPropagation();
          await Store.deletePdfFile(pdf.id);
          state.pdfs = state.pdfs.filter((p) => p.id !== pdf.id);
          renderLibrary();
          toast('PDF removed');
        });

        listEl.appendChild(card);
        return;
      }

      const doc = entry.item;
      const actualPages = (doc.pages || []).filter(Boolean);
      const card = document.createElement('article');
      card.className = 'doc-card';
      card.setAttribute('tabindex', '0');

      const badge = doc.mode === 'book'
        ? '<span class="doc-card-badge is-book">Book</span>'
        : '<span class="doc-card-badge">Single</span>';

      let thumbHtml = '';
      if (doc.mode === 'book') {
        const spreads = BM.buildSpreads(doc.pages || [], doc.coverOnRight);
        const firstFilled = spreads.find((s) => (s.left && s.left.displayDataUrl) || (s.right && s.right.displayDataUrl));
        if (firstFilled) {
          const leftHtml = firstFilled.left && firstFilled.left.displayDataUrl
            ? `<img src="${getPageThumb(firstFilled.left)}" data-thumb-page-id="${firstFilled.left.id}" decoding="async" loading="lazy" alt="">`
            : '<div class="thumb-blank"></div>';
          const rightHtml = firstFilled.right && firstFilled.right.displayDataUrl
            ? `<img src="${getPageThumb(firstFilled.right)}" data-thumb-page-id="${firstFilled.right.id}" decoding="async" loading="lazy" alt="">`
            : '<div class="thumb-blank"></div>';
          thumbHtml = `<div class="doc-thumb-spread">${leftHtml}${rightHtml}</div>`;
        } else {
          thumbHtml = '<div class="page-blank-face">Empty Book</div>';
        }
      } else {
        const firstImg = actualPages.find((p) => p.displayDataUrl);
        thumbHtml = firstImg
          ? `<img src="${getPageThumb(firstImg)}" data-thumb-page-id="${firstImg.id}" decoding="async" loading="lazy" alt="">`
          : '<div class="page-blank-face">Empty Scan</div>';
      }

      const countText = `${actualPages.length} ${actualPages.length === 1 ? 'page' : 'pages'}`;

      card.innerHTML = `
        <div class="doc-card-thumb">
          ${badge}
          ${thumbHtml}
        </div>
        <div class="doc-card-body">
          <div class="doc-card-row">
            <span class="doc-card-title">${escapeHtml(doc.title || 'Untitled Scan')}</span>
            <button class="doc-card-del" type="button" aria-label="Delete ${escapeHtml(doc.title)}">${ICONS.trash}</button>
          </div>
          <span class="doc-card-meta">${countText} · ${formatRelative(doc.updatedAt)}</span>
        </div>
      `;

      card.addEventListener('click', (e) => {
        if (e.target.closest('.doc-card-del')) return;
        openDocument(doc.id);
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openDocument(doc.id);
        }
      });
      card.querySelector('.doc-card-del').addEventListener('click', async (e) => {
        e.stopPropagation();
        await Store.deleteDoc(doc.id);
        state.docs = state.docs.filter((d) => d.id !== doc.id);
        renderLibrary();
        toast('Scan deleted');
      });

      listEl.appendChild(card);
    });
  }

  async function createNewDoc(mode) {
    const isBook = mode === 'book';
    const doc = {
      id: makeId('doc'),
      title: isBook ? 'New Book Scan' : 'New Document Scan',
      mode,
      coverOnRight: isBook,
      pages: isBook ? [null] : [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    await Store.saveDoc(doc);
    state.docs.unshift(doc);
    openDocument(doc.id);
  }

  async function loadSampleBook() {
    toast('Loading sample book…');
    try {
      const [coverUrl, leftUrl, rightUrl] = await Promise.all([
        Img.urlToDataUrl('/assets/sample-cover.jpg', 1200, 0.85),
        Img.urlToDataUrl('/assets/sample-left.jpg', 1200, 0.85),
        Img.urlToDataUrl('/assets/sample-right.jpg', 1200, 0.85)
      ]);
      const now = Date.now();
      const doc = {
        id: makeId('doc'),
        title: 'Field Guide (Sample Book)',
        mode: 'book',
        coverOnRight: true,
        pages: [
          null, // Spread 1 Left (front cover verso spacer)
          {
            id: makeId('pg'),
            type: 'image',
            note: 'Front Cover',
            filter: 'original',
            rotation: 0,
            crop: { top: 0, bottom: 0, left: 0, right: 0 },
            rawDataUrl: coverUrl,
            displayDataUrl: coverUrl,
            createdAt: now
          },
          {
            id: makeId('pg'),
            type: 'image',
            note: 'Ch. 1 Field Notes',
            filter: 'original',
            rotation: 0,
            crop: { top: 0, bottom: 0, left: 0, right: 0 },
            rawDataUrl: leftUrl,
            displayDataUrl: leftUrl,
            createdAt: now + 1
          },
          {
            id: makeId('pg'),
            type: 'image',
            note: 'Ch. 4 Navigation',
            filter: 'original',
            rotation: 0,
            crop: { top: 0, bottom: 0, left: 0, right: 0 },
            rawDataUrl: rightUrl,
            displayDataUrl: rightUrl,
            createdAt: now + 2
          }
        ],
        createdAt: now,
        updatedAt: now
      };
      await Store.saveDoc(doc);
      state.docs.unshift(doc);
      openDocument(doc.id);
      toast('Sample book ready — try Arrange or Swap!');
    } catch (err) {
      console.error(err);
      toast('Could not load sample images');
    }
  }

  /* ----------------------------------------------------------------
     Workspace Rendering
     ---------------------------------------------------------------- */
  async function openDocument(docId) {
    const cachedMeta = state.docs.find((d) => d.id === docId) || null;
    if (cachedMeta) {
      state.activeDoc = cachedMeta;
      state.swapSourceId = null;
      $('input-doc-title').value = cachedMeta.title || '';
      showView('view-workspace');
      renderWorkspace();
    }
    const fullDoc = await Store.getDoc(docId);
    if (!fullDoc) return;
    // If migrating from legacy v1/v2 inline format, migrate once cleanly to v3 split store
    const needsMigration = (fullDoc.pages || []).some(
      (p) => p && p.type !== 'blank' && !p.hasExternalImages && (p.rawDataUrl || p.displayDataUrl)
    );
    if (cachedMeta) {
      // Only hydrate onto the live doc if it's still the active doc; merge by id so concurrent drags/edits are kept
      if (state.activeDoc && state.activeDoc.id === docId) {
        const loadedById = new Map((fullDoc.pages || []).filter(Boolean).map((p) => [p.id, p]));
        for (const p of (state.activeDoc.pages || [])) {
          if (!p || p.type === 'blank') continue;
          const src = loadedById.get(p.id);
          if (src) {
            if (!p.rawDataUrl && src.rawDataUrl) p.rawDataUrl = src.rawDataUrl;
            if (!p.displayDataUrl && src.displayDataUrl) p.displayDataUrl = src.displayDataUrl;
            if (src.hasExternalImages) p.hasExternalImages = true;
          }
        }
      } else {
        return;
      }
    } else {
      state.activeDoc = fullDoc;
      const idx = state.docs.findIndex((d) => d.id === fullDoc.id);
      if (idx >= 0) state.docs[idx] = fullDoc;
      else state.docs.unshift(fullDoc);
      state.swapSourceId = null;
      $('input-doc-title').value = fullDoc.title || '';
      showView('view-workspace');
      renderWorkspace();
    }
    if (needsMigration) {
      setTimeout(() => {
        if (state.activeDoc && state.activeDoc.id === fullDoc.id) {
          Store.saveDoc(state.activeDoc).catch(() => {});
        }
      }, 400);
    }
  }

  function renderWorkspace() {
    const doc = state.activeDoc;
    if (!doc) return;

    const actualPages = (doc.pages || []).filter(Boolean);
    const isBook = doc.mode === 'book';
    const spreadsCount = isBook ? BM.buildSpreads(doc.pages || [], doc.coverOnRight).length : 0;

    $('workspace-meta').textContent = isBook
      ? `${actualPages.length} ${actualPages.length === 1 ? 'page' : 'pages'} · ${spreadsCount} ${spreadsCount === 1 ? 'spread' : 'spreads'}`
      : `${actualPages.length} ${actualPages.length === 1 ? 'page' : 'pages'}`;

    $('tab-single').classList.toggle('active', !isBook);
    $('tab-single').setAttribute('aria-selected', String(!isBook));
    $('tab-book').classList.toggle('active', isBook);
    $('tab-book').setAttribute('aria-selected', String(isBook));

    $('cover-toggle-wrap').classList.toggle('hidden', !isBook);
    $('chk-cover-right').checked = Boolean(doc.coverOnRight);

    // Swap banner
    const swapBanner = $('swap-banner');
    if (state.swapSourceId) {
      const pMap = BM.getPageNumberMap(doc.pages || []);
      const srcNum = pMap.get(state.swapSourceId);
      $('swap-banner-text').textContent = `Tap another page to swap with Page ${srcNum || '?'}`;
      swapBanner.classList.remove('hidden');
    } else {
      swapBanner.classList.add('hidden');
    }

    const singleEl = $('single-list');
    const bookEl = $('book-spreads');
    const emptyEl = $('workspace-empty');
    const dragTip = $('drag-tip');
    dragTip.classList.toggle('hidden', actualPages.length < 1);

    if (isBook) {
      singleEl.classList.add('hidden');
      bookEl.classList.remove('hidden');
      renderBookSpreads(doc, bookEl);
      emptyEl.classList.toggle('hidden', actualPages.length > 0);
      $('ws-empty-title').textContent = 'Ready for your Book Spread';
      $('ws-empty-desc').textContent = 'Tap an empty Left or Right page slot above, or tap Scan Page below to start building.';
    } else {
      bookEl.classList.add('hidden');
      singleEl.classList.remove('hidden');
      renderSingleStack(doc, singleEl);
      emptyEl.classList.toggle('hidden', actualPages.length > 0);
      $('ws-empty-title').textContent = 'Ready for Page 1';
      $('ws-empty-desc').textContent = 'Tap Scan Page below to capture one page after another, or pick photos from Gallery.';
    }
  }

  function renderSingleStack(doc, container) {
    container.innerHTML = '';
    const pages = BM.compactPagesOnly(doc.pages || []);
    const frag = document.createDocumentFragment();
    pages.forEach((page, idx) => {
      const isSwapSrc = state.swapSourceId === page.id;
      const isSwapTgt = state.swapSourceId && !isSwapSrc;
      const isBlank = page.type === 'blank';

      const card = document.createElement('article');
      card.className = 'page-card drop-target-zone' + (isSwapSrc ? ' swap-source' : '') + (isSwapTgt ? ' swap-target' : '');
      card.dataset.dropZone = 'single';
      card.dataset.pageId = page.id;
      card.dataset.slotIndex = String(idx);
      card.dataset.isBlank = isBlank ? 'true' : 'false';

      const mediaHtml = isBlank
        ? '<div class="page-blank-face">White Page<small>Tap or drop photo</small></div>'
        : `<img src="${getPageThumb(page)}" data-thumb-page-id="${page.id}" decoding="async" loading="lazy" alt="Page ${idx + 1}" draggable="false">`;

      const delBtnHtml = isBlank
        ? `<button class="blank-del-btn" type="button" aria-label="Delete blank page" title="Delete blank page">${ICONS.close}</button>`
        : '';

      card.innerHTML = `
        <div class="page-card-media">
          <span class="page-num-pill">P.${idx + 1}</span>
          ${delBtnHtml}
          ${mediaHtml}
        </div>
        <div class="page-card-footer">
          <span class="page-card-note">${escapeHtml(page.note || (isBlank ? 'White page' : `Page ${idx + 1}`))}</span>
          <div class="mini-btn-row">
            <button class="drag-grip" type="button" aria-label="Drag Page ${idx + 1}" title="Drag to move">${ICONS.grip}</button>
            <button class="mini-btn btn-up" type="button" aria-label="Move up" ${idx === 0 ? 'disabled' : ''}>${ICONS.up}</button>
            <button class="mini-btn btn-dn" type="button" aria-label="Move down" ${idx === pages.length - 1 ? 'disabled' : ''}>${ICONS.down}</button>
            <button class="mini-btn btn-view-page" type="button" aria-label="View Page ${idx + 1}" title="View full screen">${ICONS.eye}</button>
            <button class="mini-btn accent btn-arr" type="button">Arrange</button>
          </div>
        </div>
      `;

      const mediaEl = card.querySelector('.page-card-media');
      const gripEl = card.querySelector('.drag-grip');
      attachDraggable(card, mediaEl, gripEl, page, idx);

      if (isBlank) {
        card.querySelector('.blank-del-btn').addEventListener('click', (e) => {
          e.stopPropagation();
          doc.pages = BM.removePageById(doc.pages, page.id, 'single');
          renderWorkspace();
          schedulePersistActiveDoc();
          toast('Blank page removed');
        });
      }

      mediaEl.addEventListener('click', (e) => {
        if (e.target.closest('.blank-del-btn')) return;
        if (dragState.suppressClick) return;
        if (isBlank && !state.swapSourceId) {
          openSlotModal(idx, page, null);
          return;
        }
        onPageTap(page.id);
      });
      card.querySelector('.btn-up').addEventListener('click', () => {
        doc.pages = BM.moveSinglePage(doc.pages, page.id, -1);
        renderWorkspace();
        schedulePersistActiveDoc();
      });
      card.querySelector('.btn-dn').addEventListener('click', () => {
        doc.pages = BM.moveSinglePage(doc.pages, page.id, 1);
        renderWorkspace();
        schedulePersistActiveDoc();
      });
      card.querySelector('.btn-view-page').addEventListener('click', () => openReader(idx, 'single'));
      card.querySelector('.btn-arr').addEventListener('click', () => openArrangeModal(page.id));

      frag.appendChild(card);
    });
    container.appendChild(frag);
    scheduleThumbWarmup(doc);
  }

  function isSlotEmptyOrBlank(page) {
    return !page || page.type === 'blank';
  }

  function renderBookSpreads(doc, container) {
    container.innerHTML = '';
    const spreads = BM.buildSpreads(doc.pages || [], doc.coverOnRight);
    const pMap = BM.getPageNumberMap(doc.pages || []);
    const frag = document.createDocumentFragment();

    spreads.forEach((sp, spreadIdx) => {
      const block = document.createElement('section');
      block.className = 'spread-block';

      const bothBlankOrEmpty = isSlotEmptyOrBlank(sp.left) && isSlotEmptyOrBlank(sp.right);
      const canDeleteSpread = bothBlankOrEmpty && spreads.length > 1;
      const canSwap = Boolean(sp.left || sp.right);
      const canView = Boolean(sp.left || sp.right);
      const headerLabel = sp.isCoverSpacer
        ? `Spread ${sp.spreadNumber} · Cover`
        : `Spread ${sp.spreadNumber}`;

      block.innerHTML = `
        <div class="spread-header">
          <span class="spread-title">${headerLabel}</span>
          <div class="spread-actions">
            ${canView ? `<button class="spread-view-btn" type="button" aria-label="View Spread ${sp.spreadNumber}">${ICONS.eye} View</button>` : ''}
            ${canDeleteSpread ? `<button class="spread-del-btn" type="button">${ICONS.trash} Delete</button>` : ''}
            ${canSwap ? `<button class="spread-swap-btn" type="button">${ICONS.swap} Swap L ↔ R</button>` : ''}
          </div>
        </div>
        <div class="open-book"></div>
      `;

      if (canView) {
        block.querySelector('.spread-view-btn').addEventListener('click', () => {
          openReader(spreadIdx, 'double');
        });
      }

      if (canDeleteSpread) {
        block.querySelector('.spread-del-btn').addEventListener('click', () => {
          doc.pages = BM.removeSpread(doc.pages, sp.leftIndex);
          renderWorkspace();
          schedulePersistActiveDoc();
          toast(`Removed empty Spread ${sp.spreadNumber}`);
        });
      }

      if (canSwap) {
        block.querySelector('.spread-swap-btn').addEventListener('click', () => {
          doc.pages = BM.swapSlots(doc.pages, sp.leftIndex, sp.rightIndex);
          renderWorkspace();
          schedulePersistActiveDoc();
          toast(`Swapped Left ↔ Right on Spread ${sp.spreadNumber}`);
        });
      }

      const bookEl = block.querySelector('.open-book');
      bookEl.appendChild(createBookSlotEl(doc, sp.left, sp.leftIndex, 'left', sp.isCoverSpacer, pMap, bothBlankOrEmpty && spreads.length > 1));

      const spine = document.createElement('div');
      spine.className = 'book-spine';
      spine.setAttribute('aria-hidden', 'true');
      bookEl.appendChild(spine);

      bookEl.appendChild(createBookSlotEl(doc, sp.right, sp.rightIndex, 'right', false, pMap, bothBlankOrEmpty && spreads.length > 1));
      frag.appendChild(block);
    });

    // Quick add spread buttons at the bottom of Book Mode
    const addRow = document.createElement('div');
    addRow.className = 'spread-add-row';

    const scanSpreadBtn = document.createElement('button');
    scanSpreadBtn.className = 'btn btn-secondary';
    scanSpreadBtn.type = 'button';
    scanSpreadBtn.innerHTML = `${ICONS.plus} Scan Spread`;
    scanSpreadBtn.addEventListener('click', () => {
      const nextSlot = spreads.length * 2;
      openCamera(nextSlot);
    });

    const blankSpreadBtn = document.createElement('button');
    blankSpreadBtn.className = 'btn btn-secondary';
    blankSpreadBtn.type = 'button';
    blankSpreadBtn.innerHTML = `${ICONS.plus} Blank Spread`;
    blankSpreadBtn.addEventListener('click', () => {
      doc.pages = BM.addBlankSpread(doc.pages, doc.coverOnRight);
      renderWorkspace();
      schedulePersistActiveDoc();
      const blocks = $('book-spreads').querySelectorAll('.spread-block');
      if (blocks.length) blocks[blocks.length - 1].scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('White blank spread added — drag photos onto it!');
    });

    addRow.appendChild(scanSpreadBtn);
    addRow.appendChild(blankSpreadBtn);
    frag.appendChild(addRow);
    container.appendChild(frag);
    scheduleThumbWarmup(doc);
  }

  function createBookSlotEl(doc, page, slotIndex, side, isCoverLeft, pMap, canDeleteSpread) {
    const el = document.createElement('div');
    const sideLabel = side === 'left' ? 'LEFT' : 'RIGHT';
    const isSwapSrc = page && state.swapSourceId === page.id;
    const isSwapTgt = state.swapSourceId && !isSwapSrc;
    const spreadLeftIdx = Math.floor(slotIndex / 2) * 2;

    el.className = `book-slot drop-target-zone ${side}` + (isSwapSrc ? ' swap-source' : '') + (isSwapTgt ? ' swap-target' : '');
    el.dataset.dropZone = 'book';
    el.dataset.slotIndex = String(slotIndex);
    el.dataset.side = side;

    if (!page) {
      el.dataset.isBlank = 'true';
      el.dataset.pageId = '';
      const spMeta = BM.getSpreadMeta(slotIndex);
      const titleText = isCoverLeft ? 'Inside Cover' : `${sideLabel} Page`;
      const hintText = isCoverLeft ? 'Photo or white page' : `Spread ${spMeta.spreadNumber} · Tap or drop`;
      el.innerHTML = `
        <button class="slot-empty" type="button">
          ${ICONS.plus}
          <strong>${titleText}</strong>
          <small>${hintText}</small>
        </button>
      `;
      el.querySelector('.slot-empty').addEventListener('click', () => {
        if (dragState.suppressClick) return;
        if (state.swapSourceId) {
          const srcIdx = doc.pages.findIndex((p) => p && p.id === state.swapSourceId);
          if (srcIdx >= 0) {
            doc.pages = BM.swapSlots(doc.pages, srcIdx, slotIndex);
            state.swapSourceId = null;
            renderWorkspace();
            schedulePersistActiveDoc();
            toast(`Moved to Spread ${spMeta.spreadNumber} · ${sideLabel}`);
          }
          return;
        }
        openSlotModal(slotIndex, null, canDeleteSpread ? spreadLeftIdx : null);
      });
      return el;
    }

    const pNum = pMap.get(page.id);
    const isBlank = page.type === 'blank';
    el.dataset.pageId = page.id;
    el.dataset.isBlank = isBlank ? 'true' : 'false';

    const mediaHtml = isBlank
      ? '<div class="page-blank-face">White Page<small>Tap or drop photo</small></div>'
      : `<img src="${getPageThumb(page)}" data-thumb-page-id="${page.id}" decoding="async" loading="lazy" alt="Page ${pNum} (${sideLabel})" draggable="false">`;

    const delBtnHtml = isBlank
      ? `<button class="blank-del-btn" type="button" aria-label="Delete blank page" title="Delete blank page">${ICONS.close}</button>`
      : '';

    el.innerHTML = `
      <div class="slot-media">
        <span class="slot-side-badge">${sideLabel} · P.${pNum}</span>
        ${delBtnHtml}
        ${mediaHtml}
      </div>
      <div class="slot-footer">
        <span class="slot-page-caption">${escapeHtml(page.note || (isBlank ? 'White page' : `Page ${pNum}`))}</span>
        <div class="slot-footer-actions">
          <button class="drag-grip" type="button" aria-label="Drag Page ${pNum}" title="Drag to move">${ICONS.grip}</button>
          <button class="mini-btn btn-view-page" type="button" aria-label="View Page ${pNum}" title="View full screen">${ICONS.eye}</button>
          <button class="mini-btn accent btn-arr" type="button">Arrange</button>
        </div>
      </div>
    `;

    const mediaEl = el.querySelector('.slot-media');
    const gripEl = el.querySelector('.drag-grip');
    attachDraggable(el, mediaEl, gripEl, page, slotIndex);

    if (isBlank) {
      el.querySelector('.blank-del-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        doc.pages = BM.removePageById(doc.pages, page.id, 'book');
        renderWorkspace();
        schedulePersistActiveDoc();
        toast('Blank page removed');
      });
    }

    mediaEl.addEventListener('click', (e) => {
      if (e.target.closest('.blank-del-btn')) return;
      if (dragState.suppressClick) return;
      if (isBlank && !state.swapSourceId) {
        openSlotModal(slotIndex, page, canDeleteSpread ? spreadLeftIdx : null);
        return;
      }
      onPageTap(page.id);
    });
    el.querySelector('.btn-view-page').addEventListener('click', () => {
      openReader(Math.max(0, (pNum || 1) - 1), 'single');
    });
    el.querySelector('.btn-arr').addEventListener('click', () => openArrangeModal(page.id));
    return el;
  }

  /* ----------------------------------------------------------------
     Slot Action Sheet (Cover Left / Empty / White Blank Slots)
     ---------------------------------------------------------------- */
  function openSlotModal(slotIndex, existingPage, emptySpreadLeftIdx) {
    const doc = state.activeDoc;
    if (!doc) return;
    const isBook = doc.mode === 'book';
    const meta = BM.getSpreadMeta(slotIndex);
    const isCoverLeft = isBook && doc.coverOnRight && slotIndex === 0;
    const isBlankPage = Boolean(existingPage && existingPage.type === 'blank');

    state.slotModalIndex = slotIndex;
    state.slotModalPageId = existingPage ? existingPage.id : null;
    state.slotModalSpreadLeftIdx = typeof emptySpreadLeftIdx === 'number' ? emptySpreadLeftIdx : null;

    if (isCoverLeft) {
      $('slot-modal-title').textContent = 'Inside Cover (Spread 1 · LEFT)';
      $('slot-modal-desc').textContent = 'Add a cover/inside photo here, insert a clean white blank page, or drag any photo onto this spot.';
    } else if (isBook) {
      $('slot-modal-title').textContent = `Spread ${meta.spreadNumber} · ${meta.side.toUpperCase()} Page`;
      $('slot-modal-desc').textContent = isBlankPage
        ? 'Replace this white blank page with a photo, move it, or delete it.'
        : 'Capture or upload a photo here, or place a white blank page.';
    } else {
      $('slot-modal-title').textContent = `White Blank Page (P.${slotIndex + 1})`;
      $('slot-modal-desc').textContent = 'Replace this white page with a photo, move it, or delete it.';
    }

    $('btn-slot-white').classList.toggle('hidden', isBlankPage);
    $('btn-slot-arrange').classList.toggle('hidden', !isBlankPage);
    $('btn-slot-delete-page').classList.toggle('hidden', !isBlankPage);
    $('btn-slot-delete-spread').classList.toggle('hidden', state.slotModalSpreadLeftIdx === null);
    $('modal-slot').classList.remove('hidden');
  }

  async function onPageTap(pageId) {
    const doc = state.activeDoc;
    if (!doc) return;
    if (state.swapSourceId) {
      if (state.swapSourceId === pageId) {
        state.swapSourceId = null;
        renderWorkspace();
        return;
      }
      doc.pages = BM.swapById(doc.pages, state.swapSourceId, pageId);
      state.swapSourceId = null;
      await persistActiveDoc();
      renderWorkspace();
      toast('Pages swapped');
      return;
    }
    openArrangeModal(pageId);
  }

  /* ----------------------------------------------------------------
     Touch & Pointer Drag-and-Drop Engine (Book & Single Modes)
     - Grip handle (⋮⋮): drag starts IMMEDIATELY
     - Page image: press-and-hold (240ms) lifts card (never fights scroll!)
     - Drop on Blank/Empty slot: moves photo straight into that spot
     - Drop on Left/Right edge of photo: places BESIDE it (LEFT / RIGHT)
     - Drop on Center of photo: swaps exact positions
     ---------------------------------------------------------------- */
  const dragState = {
    active: false,
    suppressClick: false,
    sourceEl: null,
    sourceId: null,
    sourceSlot: -1,
    ghost: null,
    targetEl: null,
    placement: null, // 'move-blank' | 'swap' | 'left' | 'right'
    holdTimer: null,
    pointerId: null,
    startX: 0,
    startY: 0,
    lastY: 0,
    scrollRaf: null
  };

  function clearDropIndicators() {
    document.querySelectorAll('.drop-indicator').forEach((n) => n.remove());
  }

  function createDragGhost(page, x, y) {
    const g = document.createElement('div');
    g.className = 'drag-ghost';
    if (page.type === 'blank' || !page.displayDataUrl) {
      g.innerHTML = '<span class="ghost-blank">Blank Page</span>';
    } else {
      g.innerHTML = `<img src="${getPageThumb(page)}" decoding="async" alt="">`;
    }
    g.style.left = `${x}px`;
    g.style.top = `${y}px`;
    document.body.appendChild(g);
    return g;
  }

  function startAutoScrollLoop() {
    if (dragState.scrollRaf) return;
    const step = () => {
      if (!dragState.active) {
        dragState.scrollRaf = null;
        return;
      }
      const vh = window.innerHeight || document.documentElement.clientHeight;
      const edge = 92;
      if (dragState.lastY < edge) {
        window.scrollBy(0, -Math.max(4, Math.round((edge - dragState.lastY) / 5)));
      } else if (dragState.lastY > vh - edge) {
        window.scrollBy(0, Math.max(4, Math.round((dragState.lastY - (vh - edge)) / 5)));
      }
      dragState.scrollRaf = requestAnimationFrame(step);
    };
    dragState.scrollRaf = requestAnimationFrame(step);
  }

  function beginDrag(sourceEl, page, slotIndex, clientX, clientY, pointerId) {
    if (dragState.active) return;
    dragState.active = true;
    dragState.suppressClick = true;
    dragState.sourceEl = sourceEl;
    dragState.sourceId = page.id;
    dragState.sourceSlot = slotIndex;
    dragState.pointerId = pointerId;
    dragState.lastY = clientY;
    dragState.targetEl = null;
    dragState.placement = null;

    sourceEl.classList.add('drag-source-active');
    document.body.classList.add('is-dragging-page');
    dragState.ghost = createDragGhost(page, clientX, clientY);
    if (navigator.vibrate) {
      try { navigator.vibrate(18); } catch (_) {}
    }
    startAutoScrollLoop();
  }

  function updateDragTarget(clientX, clientY) {
    if (!dragState.ghost) return;
    const elUnder = document.elementFromPoint(clientX, clientY);
    const zone = elUnder ? elUnder.closest('.drop-target-zone') : null;
    if (!zone) {
      if (dragState.targetEl) {
        clearDropIndicators();
        dragState.targetEl = null;
        dragState.placement = null;
      }
      return;
    }

    const tgtSlot = Number(zone.dataset.slotIndex);
    const tgtId = zone.dataset.pageId || '';
    if ((tgtId && tgtId === dragState.sourceId) || (!tgtId && tgtSlot === dragState.sourceSlot)) {
      if (dragState.targetEl) {
        clearDropIndicators();
        dragState.targetEl = null;
        dragState.placement = null;
      }
      return;
    }

    const isBlank = zone.dataset.isBlank === 'true';
    const rect = zone.getBoundingClientRect();
    const relX = (clientX - rect.left) / Math.max(1, rect.width);

    let nextPlacement = 'swap';
    let label = 'Swap ↔';
    let edgeClass = '';
    if (isBlank) {
      nextPlacement = 'move-blank';
      label = 'Drop here';
    } else if (relX < 0.28) {
      nextPlacement = 'left';
      edgeClass = 'edge-left';
      label = state.activeDoc && state.activeDoc.mode === 'book' ? 'Place LEFT' : 'Insert Before';
    } else if (relX > 0.72) {
      nextPlacement = 'right';
      edgeClass = 'edge-right';
      label = state.activeDoc && state.activeDoc.mode === 'book' ? 'Place RIGHT' : 'Insert After';
    }

    if (dragState.targetEl === zone && dragState.placement === nextPlacement) {
      return;
    }

    clearDropIndicators();
    const indicator = document.createElement('div');
    indicator.className = 'drop-indicator' + (edgeClass ? ` ${edgeClass}` : '');
    indicator.innerHTML = `<span class="drop-pill">${label}</span>`;
    zone.appendChild(indicator);
    dragState.targetEl = zone;
    dragState.placement = nextPlacement;
  }

  function finishDrag() {
    clearTimeout(dragState.holdTimer);
    dragState.holdTimer = null;
    if (!dragState.active) return;

    const { sourceId, sourceSlot, targetEl, placement } = dragState;

    if (dragState.sourceEl) dragState.sourceEl.classList.remove('drag-source-active');
    if (dragState.ghost) dragState.ghost.remove();
    clearDropIndicators();
    document.body.classList.remove('is-dragging-page');
    if (dragState.scrollRaf) {
      cancelAnimationFrame(dragState.scrollRaf);
      dragState.scrollRaf = null;
    }

    dragState.active = false;
    dragState.sourceEl = null;
    dragState.ghost = null;
    dragState.targetEl = null;
    dragState.placement = null;
    dragState.pointerId = null;

    setTimeout(() => { dragState.suppressClick = false; }, 120);

    const doc = state.activeDoc;
    if (!doc || !targetEl || !placement) return;

    const tgtSlot = Number(targetEl.dataset.slotIndex);
    const tgtId = targetEl.dataset.pageId || '';

    if (doc.mode === 'book') {
      if (placement === 'move-blank' || placement === 'swap') {
        doc.pages = BM.swapSlots(doc.pages, sourceSlot, tgtSlot);
        toast(placement === 'move-blank' ? 'Moved to blank slot' : 'Pages swapped');
      } else if (tgtId) {
        doc.pages = BM.placeRelative(doc.pages, sourceId, tgtId, placement, doc.coverOnRight);
        toast(`Placed on ${placement.toUpperCase()} side`);
      }
    } else {
      if (tgtId) {
        doc.pages = BM.reorderSingle(doc.pages, sourceId, tgtId, placement === 'move-blank' ? 'swap' : placement);
        toast(placement === 'swap' || placement === 'move-blank' ? 'Pages swapped' : 'Inserted & shifted');
      }
    }

    renderWorkspace();
    schedulePersistActiveDoc();
  }

  function cancelDragHold() {
    if (dragState.holdTimer) {
      clearTimeout(dragState.holdTimer);
      dragState.holdTimer = null;
    }
  }

  function attachDraggable(containerEl, mediaEl, gripEl, page, slotIndex) {
    // 1. Grip handle starts drag IMMEDIATELY on touch or mouse
    if (gripEl) {
      gripEl.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        e.stopPropagation();
        try { gripEl.setPointerCapture(e.pointerId); } catch (_) {}
        beginDrag(containerEl, page, slotIndex, e.clientX, e.clientY, e.pointerId);
      });
    }

    // 2. Press-and-hold (240ms) on page thumbnail starts drag without fighting scroll
    mediaEl.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
      cancelDragHold();
      dragState.startX = e.clientX;
      dragState.startY = e.clientY;
      const pid = e.pointerId;
      dragState.holdTimer = setTimeout(() => {
        dragState.holdTimer = null;
        beginDrag(containerEl, page, slotIndex, dragState.startX, dragState.startY, pid);
      }, 240);
    });

    mediaEl.addEventListener('pointermove', (e) => {
      if (dragState.holdTimer && Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) > 10) {
        cancelDragHold();
      }
    });
    mediaEl.addEventListener('pointerup', cancelDragHold);
    mediaEl.addEventListener('pointercancel', cancelDragHold);
    mediaEl.addEventListener('contextmenu', (e) => {
      if (dragState.active || dragState.holdTimer) e.preventDefault();
    });
  }

  // Global drag tracking listeners (attached once)
  document.addEventListener('pointermove', (e) => {
    if (!dragState.active) return;
    e.preventDefault();
    dragState.lastY = e.clientY;
    if (dragState.ghost) {
      dragState.ghost.style.left = `${e.clientX}px`;
      dragState.ghost.style.top = `${e.clientY}px`;
    }
    updateDragTarget(e.clientX, e.clientY);
  }, { passive: false });

  document.addEventListener('pointerup', () => {
    cancelDragHold();
    if (dragState.active) finishDrag();
  });

  document.addEventListener('pointercancel', () => {
    cancelDragHold();
    if (dragState.active) {
      dragState.targetEl = null;
      dragState.placement = null;
      finishDrag();
    }
  });

  // Also prevent touchmove scroll ONLY while actively dragging a page
  document.addEventListener('touchmove', (e) => {
    if (dragState.active) e.preventDefault();
  }, { passive: false });

  /* ----------------------------------------------------------------
     Mode Toggle & Cover Option
     ---------------------------------------------------------------- */
  async function switchMode(newMode) {
    const doc = state.activeDoc;
    if (!doc || doc.mode === newMode) return;
    doc.mode = newMode;
    state.swapSourceId = null;
    if (newMode === 'book') {
      doc.pages = BM.normalizeSlots(doc.pages, doc.coverOnRight);
      if (doc.coverOnRight && doc.pages.length === 0) doc.pages = [null];
    } else {
      doc.pages = BM.compactPagesOnly(doc.pages);
    }
    await persistActiveDoc();
    renderWorkspace();
    toast(newMode === 'book' ? 'Switched to Book Spreads' : 'Switched to Single Pages');
  }

  /* ----------------------------------------------------------------
     Live Camera Scanner + Sequential Retake / Keep & Next
     ---------------------------------------------------------------- */
  function getCapturedEntries(doc) {
    if (!doc || !Array.isArray(doc.pages)) return [];
    const pMap = BM.getPageNumberMap(doc.pages);
    const list = [];
    for (let i = 0; i < doc.pages.length; i++) {
      const p = doc.pages[i];
      if (!p) continue;
      const meta = BM.getSpreadMeta(i);
      list.push({
        page: p,
        slotIndex: i,
        pageNum: pMap.get(p.id) || (list.length + 1),
        spreadNumber: meta.spreadNumber,
        side: meta.side
      });
    }
    return list;
  }

  function updateCameraCapturedPreview() {
    const doc = state.activeDoc;
    const entries = getCapturedEntries(doc);
    const count = entries.length;
    const badgeEl = $('cam-count-badge');
    const thumbEl = $('cam-tray-thumb');
    const emptyIcon = $('cam-tray-empty-icon');
    const lblEl = $('cam-tray-btn-label');
    const lastPill = $('btn-cam-last-pill');
    const lastPillImg = $('cam-last-pill-img');
    const lastPillText = $('cam-last-pill-text');

    if (badgeEl) badgeEl.textContent = String(count);

    // Find latest entry with an image thumbnail (fallback to latest entry overall)
    const lastEntry = count ? entries[count - 1] : null;
    const lastPhoto = [...entries].reverse().find((e) => e.page.type !== 'blank' && e.page.displayDataUrl);

    if (lastPhoto && thumbEl && emptyIcon) {
      thumbEl.src = lastPhoto.page.displayDataUrl;
      thumbEl.classList.remove('hidden');
      emptyIcon.classList.add('hidden');
    } else if (thumbEl && emptyIcon) {
      thumbEl.removeAttribute('src');
      thumbEl.classList.add('hidden');
      emptyIcon.classList.remove('hidden');
    }

    if (lblEl) {
      lblEl.textContent = count > 0 ? 'Check' : 'Photos';
    }

    // Show quick floating pill above shutter on live viewfinder when NOT in post-shot review or retake
    const inReview = !$('cam-review').classList.contains('hidden');
    const showPill = Boolean(lastEntry && !inReview && !state.retakePageId && !state.camTrayOpen);
    if (lastPill) {
      lastPill.classList.toggle('hidden', !showPill);
      if (showPill) {
        if (lastEntry.page.type !== 'blank' && lastEntry.page.displayDataUrl) {
          lastPillImg.src = lastEntry.page.displayDataUrl;
          lastPillImg.classList.remove('hidden');
        } else {
          lastPillImg.classList.add('hidden');
        }
        const where = doc.mode === 'book'
          ? `Spread ${lastEntry.spreadNumber} ${lastEntry.side.toUpperCase()} · P.${lastEntry.pageNum}`
          : `Page ${lastEntry.pageNum}`;
        lastPillText.textContent = `Last: ${where} · Tap to check`;
      }
    }

    // Keep post-shot review button label clear during in-session retake
    const keepDoneBtn = $('btn-cam-keep-done');
    if (keepDoneBtn) {
      keepDoneBtn.textContent = state.retakeFromTray ? 'Keep & Review' : 'Keep & Finish';
    }
  }

  function updateCameraSlotUI() {
    const doc = state.activeDoc;
    if (!doc) return;
    const isBook = doc.mode === 'book';
    const indicator = $('cam-slot-indicator');
    const sideLabel = $('frame-side-label');
    const bookBar = $('cam-book-bar');

    if (state.retakePageId) {
      const entries = getCapturedEntries(doc);
      const target = entries.find((e) => e.page.id === state.retakePageId);
      const label = target
        ? (isBook ? `Retaking Spread ${target.spreadNumber} · ${target.side.toUpperCase()} (P.${target.pageNum})` : `Retaking Page ${target.pageNum}`)
        : 'Retaking Page';
      indicator.textContent = label;
      sideLabel.textContent = 'RETAKE';
      sideLabel.classList.remove('hidden');
      bookBar.classList.add('hidden');
    } else if (isBook) {
      const meta = BM.describeNextCaptureSlot(doc.pages || [], doc.coverOnRight, state.camTargetSlot);
      const sideText = meta.side === 'left' ? 'LEFT' : 'RIGHT';
      indicator.textContent = `Spread ${meta.spreadNumber} · ${sideText} Page`;
      sideLabel.textContent = `${sideText} PAGE`;
      sideLabel.classList.remove('hidden');
      bookBar.classList.remove('hidden');
      $('btn-cam-side-left').classList.toggle('active', meta.side === 'left');
      $('btn-cam-side-right').classList.toggle('active', meta.side === 'right');
    } else {
      const count = BM.compactPagesOnly(doc.pages || []).length;
      indicator.textContent = `Single · Page ${count + 1}`;
      sideLabel.classList.add('hidden');
      bookBar.classList.add('hidden');
    }
    updateCameraCapturedPreview();
  }

  function getNextSlotSummary(doc) {
    if (!doc) return '';
    if (state.retakePageId) {
      const target = getCapturedEntries(doc).find((e) => e.page.id === state.retakePageId);
      if (target) return `Retaking: Page ${target.pageNum}`;
    }
    if (doc.mode === 'book') {
      const meta = BM.describeNextCaptureSlot(doc.pages || [], doc.coverOnRight, state.camTargetSlot);
      return `Next: Spread ${meta.spreadNumber} · ${meta.side.toUpperCase()}`;
    }
    const count = BM.compactPagesOnly(doc.pages || []).length;
    return `Next: Page ${count + 1}`;
  }

  function openCamTray(selectIndex = null) {
    const entries = getCapturedEntries(state.activeDoc);
    if (!entries.length) {
      toast('No photos captured yet');
      return;
    }
    state.camTrayOpen = true;
    state.camTrayGrid = false;
    state.camTrayIndex = (selectIndex !== null && selectIndex >= 0 && selectIndex < entries.length)
      ? selectIndex
      : entries.length - 1;
    $('cam-tray').classList.remove('hidden');
    updateCameraCapturedPreview();
    renderCamTray();
  }

  function closeCamTray() {
    state.camTrayOpen = false;
    $('cam-tray').classList.add('hidden');
    updateCameraSlotUI();
  }

  function renderCamTray() {
    const doc = state.activeDoc;
    const entries = getCapturedEntries(doc);
    if (!entries.length) {
      closeCamTray();
      return;
    }
    state.camTrayIndex = Math.max(0, Math.min(state.camTrayIndex, entries.length - 1));
    const current = entries[state.camTrayIndex];

    const sessionNote = state.camSessionCount > 0 ? ` · ${state.camSessionCount} new` : '';
    $('cam-tray-title').textContent = `Captured (${entries.length}${sessionNote})`;
    $('cam-tray-subtitle').textContent = getNextSlotSummary(doc);

    const stage = $('cam-tray-stage');
    const grid = $('cam-tray-grid');
    const strip = $('cam-tray-strip');
    const toggleBtn = $('btn-tray-view-toggle');

    stage.classList.toggle('hidden', state.camTrayGrid);
    strip.classList.toggle('hidden', state.camTrayGrid);
    grid.classList.toggle('hidden', !state.camTrayGrid);
    toggleBtn.setAttribute('aria-pressed', String(state.camTrayGrid));

    // Render large selected preview
    const previewImg = $('cam-tray-preview-img');
    const blankCard = $('cam-tray-blank-card');
    const badge = $('cam-tray-preview-badge');
    const isLatest = state.camTrayIndex === entries.length - 1;

    if (current.page.type === 'blank' || !current.page.displayDataUrl) {
      previewImg.classList.add('hidden');
      blankCard.classList.remove('hidden');
    } else {
      previewImg.src = current.page.displayDataUrl;
      previewImg.classList.remove('hidden');
      blankCard.classList.add('hidden');
    }

    const posText = doc.mode === 'book'
      ? `Spread ${current.spreadNumber} · ${current.side.toUpperCase()} · P.${current.pageNum}`
      : `Page ${current.pageNum} of ${entries.length}`;
    badge.textContent = isLatest ? `${posText} · Latest` : posText;

    $('btn-tray-prev').disabled = state.camTrayIndex <= 0;
    $('btn-tray-next').disabled = state.camTrayIndex >= entries.length - 1;
    $('btn-tray-retake').textContent = `Retake P.${current.pageNum}`;

    // Render horizontal filmstrip
    strip.innerHTML = '';
    const stripFrag = document.createDocumentFragment();
    entries.forEach((entry, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cam-strip-thumb' + (idx === state.camTrayIndex ? ' active' : '');
      btn.innerHTML = (entry.page.type === 'blank' || !entry.page.displayDataUrl)
        ? `<div class="cam-strip-blank">Blank</div><span class="cam-strip-num">P.${entry.pageNum}</span>`
        : `<img src="${getPageThumb(entry.page)}" data-thumb-page-id="${entry.page.id}" decoding="async" loading="lazy" alt="Page ${entry.pageNum}"><span class="cam-strip-num">P.${entry.pageNum}</span>`;
      btn.addEventListener('click', () => {
        state.camTrayIndex = idx;
        renderCamTray();
      });
      stripFrag.appendChild(btn);
    });
    strip.appendChild(stripFrag);
    const activeThumb = strip.children[state.camTrayIndex];
    if (activeThumb && activeThumb.scrollIntoView) {
      activeThumb.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }

    // Render grid overview if active
    if (state.camTrayGrid) {
      grid.innerHTML = '';
      const gridFrag = document.createDocumentFragment();
      entries.forEach((entry, idx) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'cam-grid-item' + (idx === state.camTrayIndex ? ' active' : '');
        const latestTag = idx === entries.length - 1 ? '<span class="cam-thumb-latest">Last</span>' : '';
        const lbl = doc.mode === 'book'
          ? `P.${entry.pageNum} · ${entry.side[0].toUpperCase()}`
          : `P.${entry.pageNum}`;
        card.innerHTML = (entry.page.type === 'blank' || !entry.page.displayDataUrl)
          ? `<div class="cam-strip-blank">Blank Page</div>${latestTag}<span class="cam-thumb-label">${lbl}</span>`
          : `<img src="${getPageThumb(entry.page)}" data-thumb-page-id="${entry.page.id}" decoding="async" loading="lazy" alt="Page ${entry.pageNum}">${latestTag}<span class="cam-thumb-label">${lbl}</span>`;
        card.addEventListener('click', () => {
          state.camTrayIndex = idx;
          state.camTrayGrid = false;
          renderCamTray();
        });
        gridFrag.appendChild(card);
      });
      grid.appendChild(gridFrag);
    }
  }

  const VALID_FILTERS = ['original', 'magic', 'bw', 'gray'];

  function getDocFilterStorageKey(doc) {
    return doc && doc.id ? `folioscan_filter_${doc.id}` : 'folioscan_filter_default';
  }

  function getStickyFilter(doc) {
    if (state.sessionFilter && VALID_FILTERS.includes(state.sessionFilter)) {
      return state.sessionFilter;
    }
    try {
      const saved = localStorage.getItem(getDocFilterStorageKey(doc));
      if (saved && VALID_FILTERS.includes(saved)) {
        state.sessionFilter = saved;
        return saved;
      }
    } catch (_) {}
    return 'magic';
  }

  function setStickyFilter(filter) {
    const clean = VALID_FILTERS.includes(filter) ? filter : 'magic';
    state.sessionFilter = clean;
    try {
      localStorage.setItem(getDocFilterStorageKey(state.activeDoc), clean);
    } catch (_) {}
  }

  function clearStickyFilter(doc) {
    state.sessionFilter = null;
    try {
      localStorage.removeItem(getDocFilterStorageKey(doc));
    } catch (_) {}
  }

  function defaultInsetQuad() {
    return [
      { x: 0.08, y: 0.08 },
      { x: 0.92, y: 0.08 },
      { x: 0.92, y: 0.92 },
      { x: 0.08, y: 0.92 }
    ];
  }

  function getActivePreviewQuadRotated() {
    if (!state.pendingShotQuad) return null;
    return Img.rotateQuad(state.pendingShotQuad, state.pendingShotRotation);
  }

  function updateCamReviewChips() {
    document.querySelectorAll('#cam-filter-strip .filter-chip[data-filter]').forEach((btn) => {
      const isAct = btn.dataset.filter === state.pendingShotFilter;
      btn.classList.toggle('active', isAct);
      if (isAct && typeof btn.scrollIntoView === 'function') {
        btn.scrollIntoView({ inline: 'center', block: 'nearest' });
      }
    });
    const autoBtn = $('btn-cam-autocrop');
    const adjBtn = $('btn-cam-adjust-edges');
    const hasQuad = Boolean(state.pendingShotQuad);
    autoBtn.classList.toggle('active', state.pendingAutoCrop && hasQuad);
    autoBtn.textContent = (state.pendingAutoCrop && hasQuad) ? 'Auto Crop: On' : 'Auto Crop: Off';
    adjBtn.classList.toggle('active', state.camEdgeEditing);
    $('cam-edge-actions').classList.toggle('hidden', !state.camEdgeEditing);
    $('cam-review-actions').classList.toggle('hidden', state.camEdgeEditing);
  }

  function hideQuadOverlay() {
    $('cam-quad-overlay').classList.add('hidden');
  }

  function positionQuadOverlay() {
    const overlay = $('cam-quad-overlay');
    if (!state.camEdgeEditing) {
      overlay.classList.add('hidden');
      return;
    }
    const canvas = $('camera-preview-canvas');
    const stage = canvas.parentElement;
    const sw = canvas.width || 1;
    const sh = canvas.height || 1;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    // Match exact drawn bounds of canvas inside object-fit: contain box
    const canvasAspect = sw / sh;
    const boxAspect = rect.width / rect.height;
    let drawW = rect.width;
    let drawH = rect.height;
    let offX = 0;
    let offY = 0;
    if (canvasAspect > boxAspect) {
      drawH = rect.width / canvasAspect;
      offY = (rect.height - drawH) * 0.5;
    } else {
      drawW = rect.height * canvasAspect;
      offX = (rect.width - drawW) * 0.5;
    }

    overlay.style.left = `${offX}px`;
    overlay.style.top = `${offY}px`;
    overlay.style.width = `${drawW}px`;
    overlay.style.height = `${drawH}px`;
    overlay.classList.remove('hidden');

    const quad = getActivePreviewQuadRotated() || defaultInsetQuad();
    const polyPts = quad.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ');
    $('cam-quad-poly').setAttribute('points', polyPts);
    overlay.querySelectorAll('.quad-handle').forEach((btn) => {
      const idx = Number(btn.dataset.corner);
      const pt = quad[idx];
      if (!pt) return;
      btn.style.left = `${(pt.x * 100).toFixed(2)}%`;
      btn.style.top = `${(pt.y * 100).toFixed(2)}%`;
    });
  }

  function showFocusRingAt(clientX, clientY) {
    const stage = $('camera-video').parentElement;
    const rect = stage.getBoundingClientRect();
    const ring = $('cam-focus-ring');
    ring.style.left = `${clientX - rect.left}px`;
    ring.style.top = `${clientY - rect.top}px`;
    ring.classList.remove('hidden');
    // Restart CSS pulse animation
    void ring.offsetWidth;
    ring.style.animation = 'none';
    void ring.offsetWidth;
    ring.style.animation = '';
    clearTimeout(showFocusRingAt._t);
    showFocusRingAt._t = setTimeout(() => ring.classList.add('hidden'), 700);
  }

  async function startCameraStream() {
    stopCameraStream();
    const video = $('camera-video');
    const fallback = $('camera-fallback');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fallback.classList.remove('hidden');
      $('camera-fallback-msg').textContent = 'Live camera stream is not supported here. Use your phone camera button or pick a photo.';
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: state.facingMode },
          width: { ideal: 2560 },
          height: { ideal: 1920 }
        },
        audio: false
      });
      state.stream = stream;
      video.srcObject = stream;
      await video.play();
      fallback.classList.add('hidden');

      const track = stream.getVideoTracks()[0];
      const caps = track && track.getCapabilities ? track.getCapabilities() : {};

      // Enable hardware continuous autofocus, auto-exposure, and auto-white-balance for crisper scans
      if (track && typeof track.applyConstraints === 'function') {
        const adv = {};
        if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
          adv.focusMode = 'continuous';
        }
        if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes('continuous')) {
          adv.exposureMode = 'continuous';
        }
        if (Array.isArray(caps.whiteBalanceMode) && caps.whiteBalanceMode.includes('continuous')) {
          adv.whiteBalanceMode = 'continuous';
        }
        if (Object.keys(adv).length) {
          try {
            await track.applyConstraints({ advanced: [adv] });
          } catch (_) {}
        }
      }

      // Use native ImageCapture API when available for full sensor resolution & sharper still photos
      state.imageCapture = null;
      if (track && typeof ImageCapture !== 'undefined') {
        try {
          state.imageCapture = new ImageCapture(track);
        } catch (_) {
          state.imageCapture = null;
        }
      }

      // Show torch toggle if hardware supports it
      $('btn-cam-torch').classList.toggle('hidden', !caps.torch);

      // Show camera flip if multiple video inputs exist
      const devs = await navigator.mediaDevices.enumerateDevices();
      const cams = devs.filter((d) => d.kind === 'videoinput');
      $('btn-cam-flip').classList.toggle('hidden', cams.length < 2);
    } catch (err) {
      console.warn('Camera fallback:', err);
      fallback.classList.remove('hidden');
      $('camera-fallback-msg').textContent = 'Camera permission denied or unavailable. Use your phone camera button or choose from Gallery.';
    }
  }

  function stopCameraStream() {
    if (state.stream) {
      state.stream.getTracks().forEach((t) => t.stop());
      state.stream = null;
    }
    state.imageCapture = null;
    state.torchOn = false;
    $('camera-video').srcObject = null;
  }

  function openCamera(targetSlot = null, retakePageId = null) {
    state.camTargetSlot = targetSlot;
    state.retakePageId = retakePageId;
    state.retakeFromTray = false;
    state.savedCamTargetSlot = null;
    state.camTrayOpen = false;
    state.camTrayGrid = false;
    state.camSessionCount = 0;
    state.pendingShotRaw = null;
    state.pendingShotFilter = getStickyFilter(state.activeDoc);
    state.pendingShotRotation = 0;
    state.pendingShotQuad = null;
    state.pendingAutoCrop = true;
    state.camEdgeEditing = false;

    hideQuadOverlay();
    $('cam-tray').classList.add('hidden');
    $('cam-review').classList.add('hidden');
    $('cam-controls').classList.remove('hidden');
    $('camera-preview-canvas').classList.add('hidden');
    $('camera-video').classList.remove('hidden');
    $('camera-frame-guide').classList.remove('hidden');

    $('modal-camera').classList.remove('hidden');
    updateCameraSlotUI();
    startCameraStream();
  }

  function closeCamera() {
    stopCameraStream();
    hideQuadOverlay();
    $('cam-tray').classList.add('hidden');
    $('modal-camera').classList.add('hidden');
    state.camTrayOpen = false;
    state.camTrayGrid = false;
    state.camEdgeEditing = false;
    state.retakePageId = null;
    state.retakeFromTray = false;
    state.savedCamTargetSlot = null;
    state.pendingShotRaw = null;
    state.pendingShotQuad = null;
    renderWorkspace();
  }

  async function showShotReview(rawDataUrl) {
    state.pendingShotRaw = rawDataUrl;
    state.pendingShotRotation = 0;
    // Keep the user's selected color filter sticky until changed or exported
    state.pendingShotFilter = getStickyFilter(state.activeDoc);
    state.pendingShotQuad = null;
    state.pendingAutoCrop = true;
    state.camEdgeEditing = false;
    hideQuadOverlay();

    $('cam-tray').classList.add('hidden');
    state.camTrayOpen = false;
    $('camera-video').classList.add('hidden');
    $('camera-frame-guide').classList.add('hidden');
    $('camera-fallback').classList.add('hidden');
    $('camera-preview-canvas').classList.remove('hidden');
    $('cam-controls').classList.add('hidden');
    $('cam-review').classList.remove('hidden');
    updateCameraCapturedPreview();
    updateCamReviewChips();

    // Render instant preview immediately BEFORE edge detection completes
    await renderShotPreview();

    // Run auto-edge detection asynchronously so the user is never blocked!
    setTimeout(async () => {
      try {
        if (state.pendingShotRaw !== rawDataUrl) return;
        const detected = await Img.detectDocumentQuad(rawDataUrl);
        if (state.pendingShotRaw !== rawDataUrl) return;
        if (detected) {
          state.pendingShotQuad = detected;
          state.pendingAutoCrop = true;
          toast('Edges auto-straightened');
          updateCamReviewChips();
          await renderShotPreview();
        } else {
          state.pendingShotQuad = null;
          state.pendingAutoCrop = false;
          updateCamReviewChips();
        }
      } catch (err) {
        console.warn('Auto-edge detect skipped:', err);
        state.pendingShotQuad = null;
        state.pendingAutoCrop = false;
        updateCamReviewChips();
      }
    }, 30);
  }

  async function renderShotPreview() {
    if (!state.pendingShotRaw) return;
    const applyQuad = !state.camEdgeEditing && state.pendingAutoCrop && state.pendingShotQuad;
    await Img.renderToCanvas($('camera-preview-canvas'), state.pendingShotRaw, {
      filter: state.camEdgeEditing ? 'original' : state.pendingShotFilter,
      rotation: state.pendingShotRotation,
      quad: applyQuad ? getActivePreviewQuadRotated() : null,
      maxDim: 640,
      skipSharpen: true
    });
    if (state.camEdgeEditing) {
      positionQuadOverlay();
    } else {
      hideQuadOverlay();
    }
  }

  function returnToLiveCamera() {
    state.pendingShotRaw = null;
    state.pendingShotQuad = null;
    state.camEdgeEditing = false;
    hideQuadOverlay();
    $('camera-preview-canvas').classList.add('hidden');
    $('cam-review').classList.add('hidden');
    $('camera-video').classList.remove('hidden');
    $('camera-frame-guide').classList.remove('hidden');
    $('cam-controls').classList.remove('hidden');
    if (!state.stream) startCameraStream();
    updateCameraSlotUI();
  }

  async function commitPendingShot(keepGoing) {
    if (!state.pendingShotRaw || !state.activeDoc) return;
    const doc = state.activeDoc;
    const rawDataUrl = state.pendingShotRaw;
    const filter = state.pendingShotFilter;
    const rotation = state.pendingShotRotation;
    const appliedQuad = (state.pendingAutoCrop && state.pendingShotQuad)
      ? getActivePreviewQuadRotated()
      : null;

    if (state.retakePageId) {
      const targetId = state.retakePageId;
      const wasFromTray = state.retakeFromTray;
      const restoreSlot = state.savedCamTargetSlot;
      const target = (doc.pages || []).find((p) => p && p.id === targetId);
      if (target) {
        target.type = 'image';
        target.rawDataUrl = rawDataUrl;
        target.displayDataUrl = rawDataUrl;
        target.thumbDataUrl = rawDataUrl;
        target.filter = filter;
        target.rotation = rotation;
        target.quad = appliedQuad;
        target.crop = { top: 0, bottom: 0, left: 0, right: 0 };
        target.hasExternalImages = true;
        setTimeout(async () => {
          try {
            const { displayDataUrl, thumbDataUrl } = await Img.processPageWithThumb(rawDataUrl, {
              filter,
              rotation,
              quad: appliedQuad,
              maxDim: 1400
            }, 0.82);
            if (target.rawDataUrl === rawDataUrl) {
              target.displayDataUrl = displayDataUrl;
              target.thumbDataUrl = thumbDataUrl;
              updateCameraCapturedPreview();
              Store.savePageAndMeta(doc, target).catch((err) => console.warn('Page save failed:', err));
            }
          } catch (err) {
            console.warn('Background page process failed:', err);
          }
        }, 0);
      }
      state.retakePageId = null;
      state.retakeFromTray = false;
      state.savedCamTargetSlot = null;
      state.camTargetSlot = restoreSlot;
      toast('Page updated');

      if (wasFromTray) {
        const updatedEntries = getCapturedEntries(doc);
        const updatedIdx = updatedEntries.findIndex((e) => e.page.id === targetId);
        returnToLiveCamera();
        if (!keepGoing) {
          openCamTray(updatedIdx >= 0 ? updatedIdx : updatedEntries.length - 1);
        }
        return;
      }

      closeCamera();
      return;
    }

    const newPage = {
      id: makeId('pg'),
      type: 'image',
      note: '',
      filter,
      rotation,
      quad: appliedQuad,
      crop: { top: 0, bottom: 0, left: 0, right: 0 },
      rawDataUrl,
      displayDataUrl: rawDataUrl,
      thumbDataUrl: rawDataUrl,
      hasExternalImages: true,
      createdAt: Date.now()
    };

    if (doc.mode === 'book') {
      const meta = BM.describeNextCaptureSlot(doc.pages || [], doc.coverOnRight, state.camTargetSlot);
      doc.pages = BM.insertAtSlot(doc.pages, newPage, meta.slotIndex, doc.coverOnRight);
      state.camTargetSlot = meta.slotIndex + 1;
      toast(`Saved to Spread ${meta.spreadNumber} · ${meta.side.toUpperCase()}`);
    } else {
      doc.pages = BM.insertAtSlot(doc.pages, newPage, null, false);
      toast(`Added Page ${BM.compactPagesOnly(doc.pages).length}`);
    }

    state.camSessionCount += 1;

    // Return to live camera immediately for zero-lag continuous shooting!
    if (keepGoing) {
      returnToLiveCamera();
    } else {
      closeCamera();
    }

    // Polish filter/perspective & persist in the background so the next shot is instant
    setTimeout(async () => {
      try {
        const { displayDataUrl, thumbDataUrl } = await Img.processPageWithThumb(rawDataUrl, {
          filter,
          rotation,
          quad: appliedQuad,
          maxDim: 1400
        }, 0.82);
        if (newPage.rawDataUrl === rawDataUrl) {
          newPage.displayDataUrl = displayDataUrl;
          newPage.thumbDataUrl = thumbDataUrl;
          updateCameraCapturedPreview();
          Store.savePageAndMeta(doc, newPage).catch((err) => console.warn('Page save failed:', err));
        }
      } catch (err) {
        console.warn('Background page process failed:', err);
        Store.savePageAndMeta(doc, newPage).catch(() => {});
      }
    }, 0);
  }

  /* ----------------------------------------------------------------
     Gallery & Native Camera Import
     ---------------------------------------------------------------- */
  async function handleImportedFiles(files, targetSlot = null, retakeId = null) {
    const doc = state.activeDoc;
    if (!doc || !files || !files.length) return;
    const arr = Array.from(files);
    const activeFilter = getStickyFilter(doc);

    if (retakeId) {
      const raw = await Img.fileToDataUrl(arr[0], 1760, 0.85);
      if (!$('modal-camera').classList.contains('hidden')) {
        await showShotReview(raw);
      } else {
        const page = (doc.pages || []).find((p) => p && p.id === retakeId);
        if (page) {
          const detected = await Img.detectDocumentQuad(raw).catch(() => null);
          const processed = await Img.processPageWithThumb(raw, { filter: activeFilter, quad: detected, maxDim: 1600 }, 0.84);
          page.type = 'image';
          page.rawDataUrl = raw;
          page.quad = detected;
          page.displayDataUrl = processed.displayDataUrl;
          page.thumbDataUrl = processed.thumbDataUrl;
          page.filter = activeFilter;
          page.rotation = 0;
          page.crop = { top: 0, bottom: 0, left: 0, right: 0 };
          page.hasExternalImages = true;
          renderWorkspace();
          Store.savePageAndMeta(doc, page).catch((err) => console.warn('Page save failed:', err));
          toast(detected ? 'Photo replaced & auto-straightened' : 'Photo replaced');
        }
      }
      state.retakePageId = null;
      return;
    }

    // If camera modal is open and single photo chosen, show review step
    if (!$('modal-camera').classList.contains('hidden') && arr.length === 1) {
      const raw = await Img.fileToDataUrl(arr[0], 1760, 0.85);
      await showShotReview(raw);
      return;
    }

    let slotCursor = targetSlot;
    for (let i = 0; i < arr.length; i++) {
      const file = arr[i];
      if (arr.length > 1) toast(`Adding photo ${i + 1} / ${arr.length}…`);
      else toast('Adding photo…');
      const raw = await Img.fileToDataUrl(file, 1760, 0.85);
      const detected = await Img.detectDocumentQuad(raw).catch(() => null);
      const { displayDataUrl, thumbDataUrl } = await Img.processPageWithThumb(
        raw,
        { filter: activeFilter, quad: detected, maxDim: 1600 },
        0.84
      );
      const newPage = {
        id: makeId('pg'),
        type: 'image',
        note: '',
        filter: activeFilter,
        rotation: 0,
        quad: detected,
        crop: { top: 0, bottom: 0, left: 0, right: 0 },
        rawDataUrl: raw,
        displayDataUrl,
        thumbDataUrl,
        hasExternalImages: true,
        createdAt: Date.now()
      };
      if (doc.mode === 'book') {
        const meta = BM.describeNextCaptureSlot(doc.pages || [], doc.coverOnRight, slotCursor);
        doc.pages = BM.insertAtSlot(doc.pages, newPage, meta.slotIndex, doc.coverOnRight);
        slotCursor = meta.slotIndex + 1;
      } else {
        doc.pages = BM.insertAtSlot(doc.pages, newPage, null, false);
      }
      Store.savePageAndMeta(doc, newPage).catch((err) => console.warn('Page save failed:', err));
    }
    state.pendingImportSlot = null;
    renderWorkspace();
    if (!$('modal-camera').classList.contains('hidden')) {
      updateCameraSlotUI();
    }
    toast(`Added ${arr.length} ${arr.length === 1 ? 'page' : 'pages'}`);
  }

  /* ----------------------------------------------------------------
     Arrange / Placement Sheet (Core Left / Right Feature)
     ---------------------------------------------------------------- */
  function openArrangeModal(pageId) {
    const doc = state.activeDoc;
    if (!doc) return;
    const idx = (doc.pages || []).findIndex((p) => p && p.id === pageId);
    if (idx < 0) return;

    const page = doc.pages[idx];
    const pMap = BM.getPageNumberMap(doc.pages);
    const pNum = pMap.get(pageId);
    const meta = BM.getSpreadMeta(idx);

    state.arrangePageId = pageId;
    state.arrangeTab = 'relative';
    state.arrangeSide = 'insert-before';
    state.arrangeSlotMode = 'shift';

    $('arrange-title').textContent = `Arrange Page ${pNum}`;
    $('arrange-page-label').textContent = page.note ? `Page ${pNum} · ${page.note}` : `Page ${pNum}`;
    $('arrange-current-pos').textContent = doc.mode === 'book'
      ? `Currently: Spread ${meta.spreadNumber} · ${meta.side.toUpperCase()} side`
      : `Currently: Position #${pNum}`;

    const thumb = $('arrange-thumb');
    if (page.type === 'blank' || !page.displayDataUrl) {
      thumb.removeAttribute('src');
      thumb.alt = 'Blank page';
    } else {
      thumb.src = getPageThumb(page);
      thumb.alt = `Page ${pNum}`;
    }

    // Fill target page dropdown (excluding self)
    const selTarget = $('sel-arrange-target');
    selTarget.innerHTML = '';
    (doc.pages || []).forEach((other, oIdx) => {
      if (!other || other.id === pageId) return;
      const oNum = pMap.get(other.id);
      const oMeta = BM.getSpreadMeta(oIdx);
      const opt = document.createElement('option');
      opt.value = other.id;
      opt.textContent = doc.mode === 'book'
        ? `Page ${oNum}${other.note ? ' — ' + other.note : ''} (Spread ${oMeta.spreadNumber} ${oMeta.side.toUpperCase()})`
        : `Page ${oNum}${other.note ? ' — ' + other.note : ''}`;
      selTarget.appendChild(opt);
    });

    // Fill exact spread dropdown
    const spreads = BM.buildSpreads(doc.pages || [], doc.coverOnRight);
    const selSpread = $('sel-slot-spread');
    selSpread.innerHTML = '';
    for (let s = 1; s <= spreads.length + 1; s++) {
      const opt = document.createElement('option');
      opt.value = String(s);
      opt.textContent = s === spreads.length + 1 ? `Spread ${s} (New)` : `Spread ${s}`;
      selSpread.appendChild(opt);
    }
    selSpread.value = String(meta.spreadNumber);
    $('sel-slot-side').value = meta.side;

    updateArrangeTabUI();
    updateArrangeSideUI();
    updateArrangeSlotModeUI();
    $('btn-arr-edit').classList.toggle('hidden', page.type === 'blank');
    $('btn-arr-retake').classList.toggle('hidden', page.type === 'blank');

    $('modal-arrange').classList.remove('hidden');
  }

  function updateArrangeTabUI() {
    const isRel = state.arrangeTab === 'relative';
    $('arrange-tab-relative').classList.toggle('active', isRel);
    $('arrange-tab-slot').classList.toggle('active', !isRel);
    $('arrange-panel-relative').classList.toggle('hidden', !isRel);
    $('arrange-panel-slot').classList.toggle('hidden', isRel);
  }

  function updateArrangeSideUI() {
    document.querySelectorAll('.choice-pill[data-side]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.side === state.arrangeSide);
    });
    updateArrangePreviewNote();
  }

  function updateArrangeSlotModeUI() {
    const isShift = state.arrangeSlotMode !== 'swap';
    const shiftBtn = $('btn-slot-mode-shift');
    const swapBtn = $('btn-slot-mode-swap');
    const hint = $('arrange-slot-hint');
    if (shiftBtn) shiftBtn.classList.toggle('active', isShift);
    if (swapBtn) swapBtn.classList.toggle('active', !isShift);
    if (hint) {
      hint.textContent = isShift
        ? 'Insert & Shift pushes later pages forward automatically so you never have to move them one by one.'
        : 'Swap Slot trades places directly with whatever is currently in that slot.';
    }
  }

  function updateArrangePreviewNote() {
    const doc = state.activeDoc;
    const note = $('arrange-preview-note');
    const targetId = $('sel-arrange-target').value;
    if (!doc || !targetId) {
      note.textContent = 'Add at least 2 pages to arrange pages side-by-side.';
      $('btn-arrange-apply').disabled = state.arrangeTab === 'relative';
      return;
    }
    $('btn-arrange-apply').disabled = false;
    const pMap = BM.getPageNumberMap(doc.pages);
    const srcNum = pMap.get(state.arrangePageId);
    const tgtNum = pMap.get(targetId);

    if (state.arrangeSide === 'insert-before') {
      note.innerHTML = `Result: <strong>Page ${srcNum}</strong> moves right <strong>BEFORE Page ${tgtNum}</strong> — later pages shift forward automatically!`;
    } else if (state.arrangeSide === 'insert-after') {
      note.innerHTML = `Result: <strong>Page ${srcNum}</strong> moves right <strong>AFTER Page ${tgtNum}</strong> — later pages shift forward automatically!`;
    } else if (state.arrangeSide === 'left') {
      note.innerHTML = `Result: <strong>Page ${srcNum}</strong> will sit on the <strong>LEFT side</strong>, facing <strong>Page ${tgtNum}</strong> on the RIGHT.`;
    } else if (state.arrangeSide === 'right') {
      note.innerHTML = `Result: <strong>Page ${tgtNum}</strong> will sit on the LEFT side, with <strong>Page ${srcNum}</strong> on its <strong>RIGHT side</strong>.`;
    } else {
      note.innerHTML = `Result: <strong>Page ${srcNum}</strong> and <strong>Page ${tgtNum}</strong> will trade exact places.`;
    }
  }

  function applyArrangePlacement() {
    const doc = state.activeDoc;
    if (!doc || !state.arrangePageId) return;

    if (state.arrangeTab === 'relative') {
      const targetId = $('sel-arrange-target').value;
      if (!targetId) return;

      if (state.arrangeSide === 'insert-before' || state.arrangeSide === 'insert-after') {
        const pos = state.arrangeSide === 'insert-after' ? 'after' : 'before';
        doc.pages = BM.insertAndShiftById(doc.pages, state.arrangePageId, targetId, pos, doc.coverOnRight);
        toast(`Inserted ${pos} — pages shifted automatically`);
      } else {
        // Auto-switch to Book Mode when placing Left/Right side-by-side!
        if (doc.mode !== 'book' && state.arrangeSide !== 'swap') {
          doc.mode = 'book';
          doc.coverOnRight = false;
        }
        if (doc.mode === 'book') {
          doc.pages = BM.placeRelative(doc.pages, state.arrangePageId, targetId, state.arrangeSide, doc.coverOnRight);
        } else {
          doc.pages = BM.swapById(doc.pages, state.arrangePageId, targetId);
        }
        toast(
          state.arrangeSide === 'swap'
            ? 'Pages swapped'
            : `Placed on ${state.arrangeSide.toUpperCase()} side`
        );
      }
    } else {
      const spreadNum = Number($('sel-slot-spread').value) || 1;
      const side = $('sel-slot-side').value;
      if (doc.mode !== 'book') doc.mode = 'book';
      if (state.arrangeSlotMode === 'shift') {
        const targetIdx = (spreadNum - 1) * 2 + (side === 'right' ? 1 : 0);
        doc.pages = BM.insertAtSlotShift(doc.pages, state.arrangePageId, targetIdx, doc.coverOnRight);
        toast(`Inserted at Spread ${spreadNum} · ${side.toUpperCase()} (shifted →)`);
      } else {
        doc.pages = BM.moveToSpreadSlot(doc.pages, state.arrangePageId, spreadNum, side, doc.coverOnRight);
        toast(`Swapped into Spread ${spreadNum} · ${side.toUpperCase()}`);
      }
    }

    $('modal-arrange').classList.add('hidden');
    renderWorkspace();
    schedulePersistActiveDoc();
  }

  /* ----------------------------------------------------------------
     Page Editor Modal (Filter, Rotate, Trim Margins, Label)
     ---------------------------------------------------------------- */
  async function openEditor(pageId) {
    const doc = state.activeDoc;
    const page = doc && (doc.pages || []).find((p) => p && p.id === pageId);
    if (!page || page.type === 'blank') return;

    state.editorPageId = pageId;
    state.editorFilter = page.filter || 'original';
    state.editorRotation = page.rotation || 0;
    state.editorQuad = Array.isArray(page.quad) ? page.quad.map((p) => ({ x: p.x, y: p.y })) : null;
    state.editorCrop = Object.assign({ top: 0, bottom: 0, left: 0, right: 0 }, page.crop);

    $('crop-top').value = state.editorCrop.top;
    $('crop-bottom').value = state.editorCrop.bottom;
    $('crop-left').value = state.editorCrop.left;
    $('crop-right').value = state.editorCrop.right;
    $('input-page-note').value = page.note || '';

    document.querySelectorAll('#editor-filter-strip .filter-chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.filter === state.editorFilter);
    });

    $('modal-editor').classList.remove('hidden');
    await renderEditorCanvas();
  }

  async function renderEditorCanvas() {
    const page = state.activeDoc && state.activeDoc.pages.find((p) => p && p.id === state.editorPageId);
    if (!page) return;
    await Img.renderToCanvas($('editor-canvas'), page.rawDataUrl, {
      filter: state.editorFilter,
      rotation: state.editorRotation,
      quad: state.editorQuad,
      crop: state.editorCrop,
      maxDim: 800,
      skipSharpen: true
    });
  }

  async function saveEditor() {
    const doc = state.activeDoc;
    const page = doc && doc.pages.find((p) => p && p.id === state.editorPageId);
    if (!page) return;
    page.filter = state.editorFilter;
    page.rotation = state.editorRotation;
    page.quad = state.editorQuad;
    page.crop = Object.assign({}, state.editorCrop);
    page.note = $('input-page-note').value.trim();
    const processed = await Img.processPageWithThumb(page.rawDataUrl, {
      filter: page.filter,
      rotation: page.rotation,
      quad: page.quad,
      crop: page.crop,
      maxDim: 1600
    }, 0.84);
    page.displayDataUrl = processed.displayDataUrl;
    page.thumbDataUrl = processed.thumbDataUrl;
    page.hasExternalImages = true;
    $('modal-editor').classList.add('hidden');
    renderWorkspace();
    Store.savePageAndMeta(doc, page).catch((err) => console.warn('Page save failed:', err));
    toast('Page changes saved');
  }

  /* ----------------------------------------------------------------
     Unified Reader & PDF Book Viewer
     Supports:
     - Single Page vs Double Page (Book Spread) view
     - Horizontal flip vs Vertical continuous scroll
     - Auto-detection of 2-page-in-1 horizontal book PDFs
     - Optional Split 2-up (reads Left -> Right halves in Single Page view)
     - Optional Cover on Right (for portrait PDFs & scanned docs in Double view)
     ---------------------------------------------------------------- */
  let savePdfPrefsTimer = null;

  function scheduleSavePdfPrefs() {
    if (state.readerSource !== 'pdf' || !state.activePdfMeta || !state.activePdfMeta.saved) return;
    clearTimeout(savePdfPrefsTimer);
    savePdfPrefsTimer = setTimeout(async () => {
      if (!state.activePdfMeta) return;
      state.activePdfMeta.viewPrefs = {
        viewMode: state.readerViewMode,
        direction: state.readerDirection,
        splitWide: state.readerSplitWide,
        coverOnRight: state.readerCoverOnRight,
        lastIndex: state.readerIndex
      };
      try {
        await Store.savePdfMeta(state.activePdfMeta);
        const idx = state.pdfs.findIndex((p) => p.id === state.activePdfMeta.id);
        if (idx >= 0) state.pdfs[idx] = state.activePdfMeta;
      } catch (_) {}
    }, 350);
  }

  function disconnectReaderObserver() {
    if (state.readerObserver) {
      try { state.readerObserver.disconnect(); } catch (_) {}
      state.readerObserver = null;
    }
  }

  async function closeReader() {
    disconnectReaderObserver();
    state.readerRenderToken += 1;
    clearTimeout(savePdfPrefsTimer);
    $('modal-reader').classList.add('hidden');
    $('reader-stage').innerHTML = '';

    if (state.readerSource === 'pdf') {
      if (state.activePdfMeta && state.activePdfMeta.saved) {
        state.activePdfMeta.viewPrefs = {
          viewMode: state.readerViewMode,
          direction: state.readerDirection,
          splitWide: state.readerSplitWide,
          coverOnRight: state.readerCoverOnRight,
          lastIndex: state.readerIndex
        };
        try {
          await Store.savePdfMeta(state.activePdfMeta);
        } catch (_) {}
      }
      if (state.activePdfSession && PdfView) {
        await PdfView.destroySession(state.activePdfSession);
      }
      state.activePdfSession = null;
      state.activePdfMeta = null;
      if ($('view-library').classList.contains('view-active')) {
        loadLibrary();
      }
    }
  }

  function openReader(startIndex = 0, preferredViewMode = null) {
    const doc = state.activeDoc;
    if (!doc) return;
    const actual = (doc.pages || []).filter(Boolean);
    if (!actual.length) {
      toast('Add at least one page to preview');
      return;
    }
    disconnectReaderObserver();
    state.readerSource = 'doc';
    state.readerViewMode = (preferredViewMode === 'single' || preferredViewMode === 'double')
      ? preferredViewMode
      : (doc.mode === 'book' ? 'double' : 'single');
    state.readerDirection = 'horizontal';
    state.readerCoverOnRight = Boolean(doc.coverOnRight);
    state.readerSplitWide = true;
    state.readerZoom = 1;
    state.readerIndex = Math.max(0, Number(startIndex) || 0);

    $('modal-reader').classList.remove('hidden');
    renderReader();
  }

  function showReaderLoading(msg) {
    const stage = $('reader-stage');
    stage.classList.remove('is-vertical', 'is-zoomed');
    stage.innerHTML = `<div class="reader-loading"><div class="reader-spinner"></div><span>${escapeHtml(msg || 'Loading PDF…')}</span></div>`;
    $('reader-label').textContent = 'Opening…';
    $('reader-counter').textContent = '—';
    $('reader-scrubber').disabled = true;
    $('btn-reader-prev').disabled = true;
    $('btn-reader-next').disabled = true;
  }

  async function openPdfBuffer(arrayBuffer, fileName, existingMeta = null) {
    if (!PdfView) {
      toast('PDF reader failed to load');
      return;
    }
    // Clean up any previous PDF session
    disconnectReaderObserver();
    if (state.activePdfSession) {
      await PdfView.destroySession(state.activePdfSession);
      state.activePdfSession = null;
    }

    state.readerSource = 'pdf';
    state.readerZoom = 1;
    $('modal-reader').classList.remove('hidden');
    $('reader-doc-title').textContent = fileName || 'PDF Document';
    $('reader-doc-title').classList.remove('hidden');
    $('btn-reader-export').classList.add('hidden');
    $('btn-reader-open-pdf').classList.remove('hidden');
    showReaderLoading(`Opening ${fileName || 'PDF'}…`);

    try {
      const session = await PdfView.loadPdfDocument(arrayBuffer);
      state.activePdfSession = session;

      const prefs = (existingMeta && existingMeta.viewPrefs) || {};
      // Auto-default to Double Page (Book Spread) view when a 2-up horizontal PDF is detected
      state.readerViewMode = prefs.viewMode || (session.mostlyWide ? 'double' : 'single');
      state.readerDirection = prefs.direction || 'horizontal';
      state.readerSplitWide = prefs.splitWide !== undefined ? Boolean(prefs.splitWide) : true;
      state.readerCoverOnRight = Boolean(prefs.coverOnRight);
      state.readerIndex = Math.max(0, Number(prefs.lastIndex) || 0);

      if (existingMeta) {
        state.activePdfMeta = existingMeta;
        state.activePdfMeta.hasWideSpreads = session.hasWideSpreads;
        state.activePdfMeta.pageCount = session.numPages;
        state.activePdfMeta.saved = true;
      } else {
        const thumbDataUrl = await PdfView.renderThumbnail(session.pdfDoc, 360);
        const now = Date.now();
        const meta = {
          id: makeId('pdf'),
          name: (fileName || 'Document.pdf').replace(/\.pdf$/i, ''),
          size: arrayBuffer.byteLength || 0,
          pageCount: session.numPages,
          hasWideSpreads: session.hasWideSpreads,
          thumbDataUrl,
          createdAt: now,
          updatedAt: now,
          saved: false,
          viewPrefs: {
            viewMode: state.readerViewMode,
            direction: state.readerDirection,
            splitWide: state.readerSplitWide,
            coverOnRight: state.readerCoverOnRight,
            lastIndex: 0
          }
        };
        state.activePdfMeta = meta;

        // Save PDF offline in IndexedDB (skip gracefully if huge or quota exceeded)
        const MAX_STORE_BYTES = 55 * 1024 * 1024;
        if (meta.size <= MAX_STORE_BYTES) {
          try {
            await Store.savePdfFile(meta, arrayBuffer);
            meta.saved = true;
            state.pdfs = [meta, ...state.pdfs.filter((p) => p.id !== meta.id)];
            if ($('view-library').classList.contains('view-active')) {
              renderLibrary();
            }
          } catch (saveErr) {
            console.warn('Could not persist PDF offline:', saveErr);
            toast('PDF opened (not saved offline — device storage full)');
          }
        } else {
          toast('Large PDF opened for reading');
        }
      }

      if (session.hasWideSpreads && !existingMeta) {
        toast('2-page horizontal book layout detected!');
      }

      renderReader();
    } catch (err) {
      console.error('Failed to open PDF:', err);
      toast('Could not open this PDF file');
      await closeReader();
    }
  }

  async function openPdfFromFile(file) {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      await openPdfBuffer(buf, file.name || 'Document.pdf', null);
    } catch (err) {
      console.error(err);
      toast('Could not read PDF file');
    }
  }

  async function openSavedPdf(pdfId) {
    try {
      state.readerSource = 'pdf';
      $('modal-reader').classList.remove('hidden');
      showReaderLoading('Loading saved PDF…');
      const record = await Store.getPdfFile(pdfId);
      if (!record) {
        toast('PDF file not found');
        await closeReader();
        return;
      }
      await openPdfBuffer(record.data, record.meta.name, record.meta);
    } catch (err) {
      console.error(err);
      toast('Could not open saved PDF');
      await closeReader();
    }
  }

  function updateReaderControlsUI(total) {
    const isPdf = state.readerSource === 'pdf';
    const isDouble = state.readerViewMode === 'double';
    const isVertical = state.readerDirection === 'vertical';
    const hasWide = isPdf && state.activePdfSession && state.activePdfSession.hasWideSpreads;
    const hasPortrait = isPdf && state.activePdfSession
      ? state.activePdfSession.pageInfos.some((p) => !p.isWide)
      : true;

    $('btn-reader-export').classList.toggle('hidden', isPdf);
    $('btn-reader-open-pdf').classList.toggle('hidden', !isPdf);

    const titleEl = $('reader-doc-title');
    if (isPdf && state.activePdfMeta) {
      titleEl.textContent = state.activePdfMeta.name || 'PDF Document';
      titleEl.classList.remove('hidden');
    } else if (state.activeDoc) {
      titleEl.textContent = state.activeDoc.title || 'Untitled Scan';
      titleEl.classList.remove('hidden');
    } else {
      titleEl.classList.add('hidden');
    }

    $('btn-reader-view-single').classList.toggle('active', !isDouble);
    $('btn-reader-view-single').setAttribute('aria-selected', String(!isDouble));
    $('btn-reader-view-double').classList.toggle('active', isDouble);
    $('btn-reader-view-double').setAttribute('aria-selected', String(isDouble));

    $('btn-reader-dir-h').classList.toggle('active', !isVertical);
    $('btn-reader-dir-h').setAttribute('aria-selected', String(!isVertical));
    $('btn-reader-dir-v').classList.toggle('active', isVertical);
    $('btn-reader-dir-v').setAttribute('aria-selected', String(isVertical));

    const showBadge = Boolean(hasWide);
    const showSplit = Boolean(hasWide && !isDouble);
    const showCover = Boolean(isDouble && (!isPdf || hasPortrait));
    const showZoom = true;

    $('reader-detected-badge').classList.toggle('hidden', !showBadge);
    $('btn-reader-split-wide').classList.toggle('hidden', !showSplit);
    $('btn-reader-split-wide').classList.toggle('active', state.readerSplitWide);
    $('btn-reader-split-wide').setAttribute('aria-pressed', String(state.readerSplitWide));

    $('btn-reader-cover-right').classList.toggle('hidden', !showCover);
    $('btn-reader-cover-right').classList.toggle('active', state.readerCoverOnRight);
    $('btn-reader-cover-right').setAttribute('aria-pressed', String(state.readerCoverOnRight));

    $('reader-zoom-wrap').classList.toggle('hidden', !showZoom);
    $('btn-reader-zoom-reset').textContent = `${Math.round(state.readerZoom * 100)}%`;

    const anySub = showBadge || showSplit || showCover || showZoom;
    $('reader-subbar').classList.toggle('hidden', !anySub);

    const scrubber = $('reader-scrubber');
    scrubber.max = String(Math.max(1, total));
    scrubber.value = String(Math.min(total, state.readerIndex + 1));
    scrubber.disabled = total <= 1;
    $('reader-counter').textContent = `${Math.min(total, state.readerIndex + 1)} / ${Math.max(1, total)}`;

    $('btn-reader-prev').disabled = state.readerIndex <= 0;
    $('btn-reader-next').disabled = state.readerIndex >= total - 1;
  }

  function buildDocReaderItems() {
    const doc = state.activeDoc;
    if (!doc) return [];
    if (state.readerViewMode === 'double') {
      const spreads = BM.buildSpreads(doc.pages || [], state.readerCoverOnRight);
      return spreads.map((sp, i) => ({
        kind: 'doc-spread',
        spread: sp,
        label: `Spread ${i + 1} of ${spreads.length}`
      }));
    }
    const pages = BM.compactPagesOnly(doc.pages || []);
    return pages.map((page, i) => ({
      kind: 'doc-single',
      page,
      pageNumber: i + 1,
      label: `Page ${i + 1} of ${pages.length}`
    }));
  }

  function createDocItemEl(item, stageWidth = 380, isVertical = false, zoom = 1) {
    const isZoomed = zoom > 1.01;
    const isScaled = Math.abs(zoom - 1) > 0.01;
    const avail = Math.max(220, stageWidth - (isVertical ? 24 : 28));

    if (item.kind === 'doc-spread') {
      const sp = item.spread;
      const book = document.createElement('div');
      book.className = 'reader-book' + (isZoomed ? ' is-zoomed-frame' : '');
      if (isScaled) {
        const baseW = Math.min(960, avail);
        book.style.width = `${Math.round(baseW * zoom)}px`;
      }
      const lHtml = sp.left && sp.left.type !== 'blank'
        ? `<img src="${sp.left.displayDataUrl}" alt="Left page">`
        : `<div class="reader-blank">${sp.isCoverSpacer ? 'Cover' : 'Blank'}</div>`;
      const rHtml = sp.right && sp.right.type !== 'blank'
        ? `<img src="${sp.right.displayDataUrl}" alt="Right page">`
        : '<div class="reader-blank">Blank</div>';
      book.innerHTML = `${lHtml}<div class="book-spine"></div>${rHtml}`;
      return book;
    }

    const p = item.page;
    if (p.type === 'blank') {
      const blank = document.createElement('div');
      blank.className = 'reader-blank';
      blank.style.cssText = 'width:240px;height:320px;border-radius:8px;display:flex;align-items:center;justify-content:center;background:#262C31;color:rgba(255,255,255,0.65);font-size:0.85rem;font-weight:600;';
      blank.textContent = 'Blank Page';
      return blank;
    }
    const img = document.createElement('img');
    img.className = 'reader-single-img' + (isZoomed ? ' is-zoomed-frame' : '');
    if (isScaled) {
      const baseW = Math.min(620, avail);
      img.style.width = `${Math.round(baseW * zoom)}px`;
    }
    img.src = p.displayDataUrl;
    img.alt = `Page ${item.pageNumber}`;
    return img;
  }

  function computePdfSlotCssWidth(item, stageWidth, isVertical) {
    const avail = Math.max(220, stageWidth - (isVertical ? 28 : 32));
    if (item.kind === 'pair') {
      return Math.min(480, Math.floor((avail - 20) / 2));
    }
    if (item.kind === 'sheet' && item.isWide) {
      return Math.min(960, avail);
    }
    return Math.min(680, avail);
  }

  function createPdfItemShell(item, stageWidth, isVertical, zoom) {
    const isZoomed = zoom > 1.01;
    const baseW = computePdfSlotCssWidth(item, stageWidth, isVertical);

    if (item.kind === 'pair') {
      const book = document.createElement('div');
      book.className = 'reader-book' + (isZoomed ? ' is-zoomed-frame' : '');
      const leftSlot = document.createElement('canvas');
      leftSlot.style.aspectRatio = `${item.left.width} / ${item.left.height}`;
      leftSlot.style.width = isZoomed ? `${Math.round(baseW * zoom)}px` : `${baseW}px`;
      const rightSlot = document.createElement('canvas');
      rightSlot.style.aspectRatio = `${item.right.width} / ${item.right.height}`;
      rightSlot.style.width = isZoomed ? `${Math.round(baseW * zoom)}px` : `${baseW}px`;
      const spine = document.createElement('div');
      spine.className = 'book-spine';
      book.appendChild(leftSlot);
      book.appendChild(spine);
      book.appendChild(rightSlot);
      book._canvases = [
        { el: leftSlot, pageNum: item.left.pageNum, half: null, width: baseW },
        { el: rightSlot, pageNum: item.right.pageNum, half: null, width: baseW }
      ];
      return book;
    }

    if (item.kind === 'cover-solo') {
      const book = document.createElement('div');
      book.className = 'reader-book' + (isZoomed ? ' is-zoomed-frame' : '');
      const blank = document.createElement('div');
      blank.className = 'reader-blank';
      blank.textContent = 'Cover';
      const spine = document.createElement('div');
      spine.className = 'book-spine';
      const rightSlot = document.createElement('canvas');
      rightSlot.style.aspectRatio = `${item.width} / ${item.height}`;
      rightSlot.style.width = isZoomed ? `${Math.round(Math.min(480, stageWidth / 2) * zoom)}px` : `${Math.min(480, Math.floor((stageWidth - 52) / 2))}px`;
      book.appendChild(blank);
      book.appendChild(spine);
      book.appendChild(rightSlot);
      book._canvases = [
        { el: rightSlot, pageNum: item.pageNum, half: null, width: Math.min(480, Math.floor((stageWidth - 52) / 2)) }
      ];
      return book;
    }

    const frame = document.createElement('div');
    frame.className = 'reader-sheet-frame'
      + (item.kind === 'sheet' && item.isWide ? ' is-wide-spread' : '')
      + (isZoomed ? ' is-zoomed-frame' : '');

    const canvas = document.createElement('canvas');
    const ratio = Math.max(0.2, item.width / Math.max(1, item.height));
    canvas.style.aspectRatio = `${item.width} / ${item.height}`;
    if (isZoomed) {
      canvas.style.width = `${Math.round(baseW * zoom)}px`;
    } else if (isVertical) {
      canvas.style.width = `${baseW}px`;
    } else {
      const maxH = Math.max(220, window.innerHeight - 272);
      const fitW = Math.min(baseW, Math.round(maxH * ratio));
      canvas.style.width = `${fitW}px`;
    }

    const ph = document.createElement('div');
    ph.className = 'reader-sheet-placeholder';
    ph.textContent = 'Loading…';

    frame.appendChild(canvas);
    frame.appendChild(ph);
    frame._placeholder = ph;
    frame._canvases = [
      { el: canvas, pageNum: item.pageNum, half: item.kind === 'half' ? item.half : null, width: baseW }
    ];
    return frame;
  }

  async function renderPdfShell(shell, session, token, zoom) {
    if (!shell || shell.dataset.rendered === 'true' || !shell._canvases) return;
    shell.dataset.rendered = 'loading';
    try {
      for (const target of shell._canvases) {
        if (token !== state.readerRenderToken) return;
        if (target.half) {
          await PdfView.renderHalfPageToCanvas(session.pdfDoc, target.pageNum, target.half, target.el, target.width, zoom);
        } else {
          await PdfView.renderPageToCanvas(session.pdfDoc, target.pageNum, target.el, target.width, zoom);
        }
      }
      if (token !== state.readerRenderToken) return;
      if (shell._placeholder) shell._placeholder.remove();
      shell.dataset.rendered = 'true';
    } catch (err) {
      console.warn('PDF render error:', err);
      if (shell._placeholder) shell._placeholder.textContent = 'Error rendering page';
      shell.dataset.rendered = 'error';
    }
  }

  function updateReaderPositionLabel() {
    const items = state.readerItems || [];
    if (!items.length) return;
    const item = items[state.readerIndex];
    const total = items.length;
    if (state.readerSource === 'pdf') {
      $('reader-label').textContent = item.label || `${state.readerIndex + 1} of ${total}`;
    } else {
      $('reader-label').textContent = item.label;
    }
    $('reader-scrubber').value = String(state.readerIndex + 1);
    $('reader-counter').textContent = `${state.readerIndex + 1} / ${total}`;
    $('btn-reader-prev').disabled = state.readerIndex <= 0;
    $('btn-reader-next').disabled = state.readerIndex >= total - 1;
  }

  function scrollVerticalReaderTo(index) {
    const items = state.readerItems || [];
    if (!items.length) return;
    const clamped = Math.max(0, Math.min(index, items.length - 1));
    state.readerIndex = clamped;
    const el = $('reader-stage').querySelector(`[data-reader-idx="${clamped}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    updateReaderPositionLabel();
    scheduleSavePdfPrefs();
  }

  function renderReader() {
    disconnectReaderObserver();
    state.readerRenderToken += 1;
    const token = state.readerRenderToken;
    const stage = $('reader-stage');
    stage.innerHTML = '';

    const isPdf = state.readerSource === 'pdf';
    const isVertical = state.readerDirection === 'vertical';
    const zoom = state.readerZoom;

    const items = isPdf
      ? (state.activePdfSession
        ? PdfView.buildViewItems(state.activePdfSession, {
          viewMode: state.readerViewMode,
          splitWide: state.readerSplitWide,
          coverOnRight: state.readerCoverOnRight
        })
        : [])
      : buildDocReaderItems();

    state.readerItems = items;
    if (!items.length) {
      updateReaderControlsUI(0);
      return;
    }

    state.readerIndex = Math.max(0, Math.min(state.readerIndex, items.length - 1));
    updateReaderControlsUI(items.length);
    updateReaderPositionLabel();

    stage.classList.toggle('is-vertical', isVertical);
    stage.classList.toggle('is-zoomed', !isVertical && zoom > 1.01);

    const stageWidth = stage.clientWidth || window.innerWidth || 380;

    if (!isVertical) {
      // Horizontal paginated mode (flip left/right)
      const item = items[state.readerIndex];
      if (isPdf) {
        const shell = createPdfItemShell(item, stageWidth, false, zoom);
        stage.appendChild(shell);
        renderPdfShell(shell, state.activePdfSession, token, zoom);
      } else {
        stage.appendChild(createDocItemEl(item, stageWidth, false, zoom));
      }
      stage.scrollLeft = 0;
      stage.scrollTop = 0;
      scheduleSavePdfPrefs();
      return;
    }

    // Vertical continuous scroll mode (lazy IntersectionObserver rendering)
    const list = document.createElement('div');
    list.className = 'reader-vertical-list';
    const shells = [];

    items.forEach((item, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'reader-vertical-item';
      wrap.dataset.readerIdx = String(idx);

      const content = isPdf
        ? createPdfItemShell(item, stageWidth, true, zoom)
        : createDocItemEl(item, stageWidth, true, zoom);
      wrap.appendChild(content);

      const cap = document.createElement('span');
      cap.className = 'reader-item-caption';
      cap.textContent = item.label || `${idx + 1} / ${items.length}`;
      wrap.appendChild(cap);

      list.appendChild(wrap);
      if (isPdf) shells.push({ wrap, content });
    });

    stage.appendChild(list);

    // Track current visible item while scrolling vertically
    const observer = new IntersectionObserver((entries) => {
      let bestVisible = null;
      entries.forEach((entry) => {
        const idx = Number(entry.target.dataset.readerIdx);
        if (entry.isIntersecting) {
          if (isPdf && shells[idx]) {
            renderPdfShell(shells[idx].content, state.activePdfSession, token, zoom);
          }
          if (!bestVisible || entry.intersectionRatio > bestVisible.intersectionRatio) {
            bestVisible = entry;
          }
        }
      });
      if (bestVisible) {
        const idx = Number(bestVisible.target.dataset.readerIdx);
        if (Number.isFinite(idx) && idx !== state.readerIndex) {
          state.readerIndex = idx;
          updateReaderPositionLabel();
          scheduleSavePdfPrefs();
        }
      }
    }, {
      root: stage,
      rootMargin: '420px 0px 420px 0px',
      threshold: [0.01, 0.35, 0.65]
    });

    state.readerObserver = observer;
    list.querySelectorAll('.reader-vertical-item').forEach((node) => observer.observe(node));

    // Jump to active index if reopening mid-book or switching from horizontal -> vertical
    if (state.readerIndex > 0) {
      requestAnimationFrame(() => {
        const target = list.querySelector(`[data-reader-idx="${state.readerIndex}"]`);
        if (target) target.scrollIntoView({ block: 'start' });
      });
    }
    scheduleSavePdfPrefs();
  }

  function stepReader(delta) {
    const total = (state.readerItems || []).length;
    if (!total) return;
    const next = Math.max(0, Math.min(state.readerIndex + delta, total - 1));
    if (next === state.readerIndex && state.readerDirection !== 'vertical') return;
    state.readerIndex = next;
    if (state.readerDirection === 'vertical') {
      scrollVerticalReaderTo(next);
    } else {
      renderReader();
    }
  }

  /* ----------------------------------------------------------------
     PDF Export Modal
     ---------------------------------------------------------------- */
  function isNativeAndroid() {
    return Boolean(window.AndroidBridge && window.AndroidBridge.isAndroidApp && window.AndroidBridge.isAndroidApp());
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  function openExportModal() {
    const doc = state.activeDoc;
    if (!doc) return;
    if (!(doc.pages || []).some(Boolean)) {
      toast('Add at least one page before exporting');
      return;
    }
    state.exportLayout = doc.mode === 'book' ? 'spread' : 'single';
    state.lastPdfBlob = null;
    updateExportLayoutUI();
    $('export-status').classList.add('hidden');
    const canShare = isNativeAndroid() || Boolean(navigator.share && navigator.canShare);
    $('btn-export-share').classList.toggle('hidden', !canShare);
    $('modal-export').classList.remove('hidden');
  }

  function updateExportLayoutUI() {
    $('exp-layout-single').classList.toggle('active', state.exportLayout === 'single');
    $('exp-layout-spread').classList.toggle('active', state.exportLayout === 'spread');
  }

  async function buildAndExportPdf(action) {
    const doc = state.activeDoc;
    if (!doc) return;
    const status = $('export-status');
    status.textContent = 'Building PDF offline on your device…';
    status.classList.remove('hidden');

    try {
      const blob = await Pdf.generatePdf(doc, {
        layout: state.exportLayout,
        size: $('sel-exp-size').value,
        quality: Number($('sel-exp-quality').value),
        stampNumbers: $('chk-exp-numbers').checked,
        includeBlanks: $('chk-exp-blanks').checked
      });
      const suffix = state.exportLayout === 'spread' ? '-book-spreads' : '';
      const fileName = `${safeFileName(doc.title)}${suffix}.pdf`;
      state.lastPdfBlob = blob;
      state.lastPdfName = fileName;

      // Native Android APK bridge (saves to Downloads/FolioScan or opens Android Share sheet)
      if (isNativeAndroid()) {
        const b64 = await blobToBase64(blob);
        if (action === 'share') {
          const ok = window.AndroidBridge.sharePdf(b64, fileName);
          if (ok) clearStickyFilter(doc);
          status.textContent = ok
            ? `Opened share sheet for ${fileName} (${Math.round(blob.size / 1024)} KB)`
            : 'Could not open share sheet.';
        } else {
          const res = window.AndroidBridge.savePdf(b64, fileName);
          if (res && res.startsWith('OK:')) {
            clearStickyFilter(doc);
            status.textContent = `Saved to ${res.slice(3)} (${Math.round(blob.size / 1024)} KB)`;
            toast('PDF saved to Downloads/FolioScan');
          } else {
            status.textContent = res || 'Could not save PDF.';
          }
        }
        return;
      }

      if (action === 'share' && navigator.share && navigator.canShare) {
        const file = new File([blob], fileName, { type: 'application/pdf' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ title: doc.title || 'FolioScan PDF', files: [file] });
          clearStickyFilter(doc);
          status.textContent = `Shared ${fileName} (${Math.round(blob.size / 1024)} KB)`;
          return;
        }
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      clearStickyFilter(doc);
      status.textContent = `Saved ${fileName} (${Math.round(blob.size / 1024)} KB)`;
      toast('PDF exported successfully');
    } catch (err) {
      console.error(err);
      status.textContent = err.message || 'Failed to build PDF.';
    }
  }

  /* ----------------------------------------------------------------
     Event Wiring
     ---------------------------------------------------------------- */
  function bindEvents() {
    // Library
    $('btn-new-single').addEventListener('click', () => createNewDoc('single'));
    $('btn-new-book').addEventListener('click', () => createNewDoc('book'));
    $('btn-open-pdf').addEventListener('click', () => $('input-open-pdf').click());
    $('btn-empty-open-pdf').addEventListener('click', () => $('input-open-pdf').click());
    $('btn-load-sample').addEventListener('click', loadSampleBook);
    $('btn-empty-sample').addEventListener('click', loadSampleBook);
    $('input-open-pdf').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) await openPdfFromFile(file);
    });

    // PWA Install Prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstall = e;
      $('btn-install-pwa').classList.remove('hidden');
    });
    $('btn-install-pwa').addEventListener('click', async () => {
      if (!state.deferredInstall) return;
      state.deferredInstall.prompt();
      await state.deferredInstall.userChoice;
      state.deferredInstall = null;
      $('btn-install-pwa').classList.add('hidden');
    });

    // Workspace header
    $('btn-back').addEventListener('click', () => {
      state.swapSourceId = null;
      showView('view-library');
      renderLibrary();
    });
    $('input-doc-title').addEventListener('change', async (e) => {
      if (!state.activeDoc) return;
      state.activeDoc.title = e.target.value.trim() || 'Untitled Scan';
      await persistActiveDoc();
    });
    $('btn-reader').addEventListener('click', () => openReader());
    $('btn-export-open').addEventListener('click', openExportModal);

    // Mode switch & cover checkbox
    $('tab-single').addEventListener('click', () => switchMode('single'));
    $('tab-book').addEventListener('click', () => switchMode('book'));
    $('chk-cover-right').addEventListener('change', async (e) => {
      if (!state.activeDoc) return;
      state.activeDoc.coverOnRight = e.target.checked;
      state.activeDoc.pages = BM.toggleCoverOnRight(state.activeDoc.pages, e.target.checked);
      await persistActiveDoc();
      renderWorkspace();
    });
    $('btn-cancel-swap').addEventListener('click', () => {
      state.swapSourceId = null;
      renderWorkspace();
    });

    // Action dock
    $('btn-dock-camera').addEventListener('click', () => openCamera(null, null));
    $('btn-dock-gallery').addEventListener('click', () => {
      state.pendingImportSlot = null;
      state.retakePageId = null;
      $('input-gallery').click();
    });
    $('btn-dock-blank').addEventListener('click', async () => {
      if (!state.activeDoc) return;
      const blank = BM.createBlankPage('Blank slot');
      state.activeDoc.pages = BM.insertAtSlot(state.activeDoc.pages, blank, null, state.activeDoc.coverOnRight);
      await persistActiveDoc();
      renderWorkspace();
      const targetEl = document.querySelector(`[data-page-id="${blank.id}"]`);
      if (targetEl) targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('Blank page added — drag any photo onto it!');
    });

    // File inputs
    $('input-gallery').addEventListener('change', async (e) => {
      await handleImportedFiles(e.target.files, state.pendingImportSlot, state.retakePageId);
      e.target.value = '';
    });
    $('input-native-camera').addEventListener('change', async (e) => {
      await handleImportedFiles(e.target.files, state.camTargetSlot, state.retakePageId);
      e.target.value = '';
    });
    $('input-retake-camera').addEventListener('change', async (e) => {
      await handleImportedFiles(e.target.files, null, state.retakePageId);
      e.target.value = '';
    });

    // Camera modal
    $('btn-cam-close').addEventListener('click', closeCamera);
    $('btn-cam-done').addEventListener('click', closeCamera);
    $('btn-cam-gallery').addEventListener('click', () => {
      state.pendingImportSlot = state.camTargetSlot;
      $('input-gallery').click();
    });
    $('btn-fallback-camera').addEventListener('click', () => $('input-native-camera').click());
    $('btn-fallback-gallery').addEventListener('click', () => {
      state.pendingImportSlot = state.camTargetSlot;
      $('input-gallery').click();
    });
    $('btn-cam-flip').addEventListener('click', () => {
      state.facingMode = state.facingMode === 'environment' ? 'user' : 'environment';
      startCameraStream();
    });
    $('btn-cam-torch').addEventListener('click', async () => {
      const track = state.stream && state.stream.getVideoTracks()[0];
      if (!track) return;
      state.torchOn = !state.torchOn;
      try {
        await track.applyConstraints({ advanced: [{ torch: state.torchOn }] });
      } catch (err) {
        console.warn('Torch unavailable', err);
      }
    });
    $('btn-cam-side-left').addEventListener('click', () => {
      const doc = state.activeDoc;
      if (!doc) return;
      const meta = BM.describeNextCaptureSlot(doc.pages || [], doc.coverOnRight, state.camTargetSlot);
      state.camTargetSlot = (meta.spreadNumber - 1) * 2;
      updateCameraSlotUI();
    });
    $('btn-cam-side-right').addEventListener('click', () => {
      const doc = state.activeDoc;
      if (!doc) return;
      const meta = BM.describeNextCaptureSlot(doc.pages || [], doc.coverOnRight, state.camTargetSlot);
      state.camTargetSlot = (meta.spreadNumber - 1) * 2 + 1;
      updateCameraSlotUI();
    });
    // Tap-to-focus on live camera preview
    $('camera-video').addEventListener('click', async (e) => {
      if (!state.stream) return;
      showFocusRingAt(e.clientX, e.clientY);
      const track = state.stream.getVideoTracks()[0];
      if (!track || typeof track.applyConstraints !== 'function') return;
      const video = $('camera-video');
      const rect = video.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      try {
        const caps = track.getCapabilities ? track.getCapabilities() : {};
        const adv = { pointsOfInterest: [{ x: nx, y: ny }] };
        if (Array.isArray(caps.focusMode) && caps.focusMode.includes('single-shot')) {
          adv.focusMode = 'single-shot';
        }
        await track.applyConstraints({ advanced: [adv] });
        if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
          setTimeout(() => {
            if (state.stream && track.readyState === 'live') {
              track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
            }
          }, 1200);
        }
      } catch (_) {}
    });

    $('btn-cam-shutter').addEventListener('click', async () => {
      if (!state.stream) {
        $('input-native-camera').click();
        return;
      }
      const btn = $('btn-cam-shutter');
      btn.disabled = true;
      try {
        // Grab live viewfinder frame directly (~20ms) instead of slow takePhoto() (2–4s)
        const raw = Img.captureVideoFrame($('camera-video'), 1600, 0.85);
        await showShotReview(raw);
      } finally {
        btn.disabled = false;
      }
    });

    $('cam-filter-strip').addEventListener('click', async (e) => {
      const chip = e.target.closest('.filter-chip[data-filter]');
      if (!chip) return;
      state.pendingShotFilter = chip.dataset.filter;
      // Persist selected color option until the user changes it or exports the file
      setStickyFilter(state.pendingShotFilter);
      updateCamReviewChips();
      await renderShotPreview();
    });

    $('btn-cam-autocrop').addEventListener('click', async () => {
      if (!state.pendingShotRaw) return;
      if (!state.pendingShotQuad) {
        const detected = await Img.detectDocumentQuad(state.pendingShotRaw).catch(() => null);
        if (detected) {
          state.pendingShotQuad = detected;
          state.pendingAutoCrop = true;
          toast('Edges auto-straightened');
        } else {
          // Open manual corner editor seeded with inset frame if auto-detect wasn't sure
          state.pendingShotQuad = defaultInsetQuad();
          state.camEdgeEditing = true;
          toast('Drag the 4 corners onto the page edges');
        }
      } else {
        state.pendingAutoCrop = !state.pendingAutoCrop;
      }
      updateCamReviewChips();
      await renderShotPreview();
    });

    $('btn-cam-adjust-edges').addEventListener('click', async () => {
      if (!state.pendingShotRaw) return;
      if (!state.pendingShotQuad) {
        const detected = await Img.detectDocumentQuad(state.pendingShotRaw).catch(() => null);
        state.pendingShotQuad = detected || defaultInsetQuad();
      }
      state.camEdgeEditing = !state.camEdgeEditing;
      updateCamReviewChips();
      await renderShotPreview();
    });

    $('btn-edge-auto').addEventListener('click', async () => {
      if (!state.pendingShotRaw) return;
      const detected = await Img.detectDocumentQuad(state.pendingShotRaw).catch(() => null);
      if (detected) {
        state.pendingShotQuad = detected;
        state.pendingAutoCrop = true;
        toast('Snapped to detected page edges');
      } else {
        state.pendingShotQuad = Img.rotateQuad(defaultInsetQuad(), -state.pendingShotRotation);
        toast('Could not find clear edges — drag corners manually');
      }
      positionQuadOverlay();
    });

    $('btn-edge-full').addEventListener('click', async () => {
      state.pendingShotQuad = null;
      state.pendingAutoCrop = false;
      state.camEdgeEditing = false;
      hideQuadOverlay();
      updateCamReviewChips();
      await renderShotPreview();
      toast('Using full photo');
    });

    $('btn-edge-apply').addEventListener('click', async () => {
      state.pendingAutoCrop = Boolean(state.pendingShotQuad);
      state.camEdgeEditing = false;
      hideQuadOverlay();
      updateCamReviewChips();
      await renderShotPreview();
    });

    // Drag any of the 4 corner handles smoothly via Pointer Events (touch & mouse)
    let activeCornerIdx = -1;
    let dragOverlayRect = null;
    $('cam-quad-overlay').querySelectorAll('.quad-handle').forEach((handle) => {
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        activeCornerIdx = Number(handle.dataset.corner);
        dragOverlayRect = $('cam-quad-overlay').getBoundingClientRect();
        if (!state.pendingShotQuad) {
          state.pendingShotQuad = Img.rotateQuad(defaultInsetQuad(), -state.pendingShotRotation);
        }
        try { handle.setPointerCapture(e.pointerId); } catch (_) {}
      });
      handle.addEventListener('pointermove', (e) => {
        if (activeCornerIdx < 0 || !dragOverlayRect) return;
        e.preventDefault();
        const nx = Math.max(0, Math.min(1, (e.clientX - dragOverlayRect.left) / dragOverlayRect.width));
        const ny = Math.max(0, Math.min(1, (e.clientY - dragOverlayRect.top) / dragOverlayRect.height));
        const currentRot = getActivePreviewQuadRotated() || defaultInsetQuad();
        currentRot[activeCornerIdx] = { x: nx, y: ny };
        // Update SVG & handle visuals immediately without re-ordering mid-drag
        const polyPts = currentRot.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ');
        $('cam-quad-poly').setAttribute('points', polyPts);
        handle.style.left = `${(nx * 100).toFixed(2)}%`;
        handle.style.top = `${(ny * 100).toFixed(2)}%`;
        state.pendingShotQuad = Img.rotateQuad(currentRot, -state.pendingShotRotation);
      });
      const endDrag = () => {
        if (activeCornerIdx < 0) return;
        activeCornerIdx = -1;
        dragOverlayRect = null;
        if (state.pendingShotQuad) {
          const ordered = Img.orderQuad(state.pendingShotQuad);
          if (ordered) state.pendingShotQuad = ordered;
        }
        positionQuadOverlay();
      };
      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);
    });

    window.addEventListener('resize', () => {
      if (state.camEdgeEditing) positionQuadOverlay();
    });

    $('btn-cam-rotate').addEventListener('click', async () => {
      state.pendingShotRotation = (state.pendingShotRotation + 90) % 360;
      await renderShotPreview();
    });
    $('btn-cam-retake').addEventListener('click', returnToLiveCamera);
    $('btn-cam-keep-next').addEventListener('click', () => commitPendingShot(true));
    $('btn-cam-keep-done').addEventListener('click', () => commitPendingShot(false));

    // Captured Photos Cross-Check Overlay inside Camera
    $('btn-cam-review-tray').addEventListener('click', () => openCamTray());
    $('btn-cam-last-pill').addEventListener('click', () => openCamTray());
    $('btn-tray-back').addEventListener('click', closeCamTray);
    $('btn-tray-continue').addEventListener('click', closeCamTray);
    $('btn-tray-done').addEventListener('click', closeCamera);
    $('btn-tray-view-toggle').addEventListener('click', () => {
      state.camTrayGrid = !state.camTrayGrid;
      renderCamTray();
    });
    $('btn-tray-prev').addEventListener('click', () => {
      state.camTrayIndex = Math.max(0, state.camTrayIndex - 1);
      renderCamTray();
    });
    $('btn-tray-next').addEventListener('click', () => {
      const entries = getCapturedEntries(state.activeDoc);
      state.camTrayIndex = Math.min(entries.length - 1, state.camTrayIndex + 1);
      renderCamTray();
    });
    $('btn-tray-retake').addEventListener('click', () => {
      const doc = state.activeDoc;
      const entries = getCapturedEntries(doc);
      const current = entries[state.camTrayIndex];
      if (!current) return;
      state.savedCamTargetSlot = state.camTargetSlot;
      state.retakePageId = current.page.id;
      state.retakeFromTray = true;
      state.camTargetSlot = current.slotIndex;
      state.camTrayOpen = false;
      $('cam-tray').classList.add('hidden');
      returnToLiveCamera();
      toast(`Point camera at Page ${current.pageNum} to retake`);
    });
    $('btn-tray-delete').addEventListener('click', async () => {
      const doc = state.activeDoc;
      const entries = getCapturedEntries(doc);
      const current = entries[state.camTrayIndex];
      if (!doc || !current) return;
      doc.pages = BM.removePageById(doc.pages, current.page.id, doc.mode, doc.coverOnRight);
      await persistActiveDoc();
      state.camTrayIndex = Math.max(0, state.camTrayIndex - 1);
      toast(`Deleted Page ${current.pageNum}`);
      const remaining = getCapturedEntries(doc);
      if (!remaining.length) {
        closeCamTray();
      } else {
        renderCamTray();
      }
      updateCameraSlotUI();
    });
    let trayTouchX = null;
    $('cam-tray-stage').addEventListener('touchstart', (e) => {
      trayTouchX = e.changedTouches[0].clientX;
    }, { passive: true });
    $('cam-tray-stage').addEventListener('touchend', (e) => {
      if (trayTouchX === null) return;
      const dx = e.changedTouches[0].clientX - trayTouchX;
      trayTouchX = null;
      if (Math.abs(dx) < 44) return;
      const entries = getCapturedEntries(state.activeDoc);
      if (dx < 0) state.camTrayIndex = Math.min(entries.length - 1, state.camTrayIndex + 1);
      else state.camTrayIndex = Math.max(0, state.camTrayIndex - 1);
      renderCamTray();
    }, { passive: true });

    // Arrange modal
    $('btn-arrange-close').addEventListener('click', () => $('modal-arrange').classList.add('hidden'));
    $('modal-arrange').addEventListener('click', (e) => {
      if (e.target.id === 'modal-arrange') $('modal-arrange').classList.add('hidden');
    });
    $('arrange-tab-relative').addEventListener('click', () => {
      state.arrangeTab = 'relative';
      updateArrangeTabUI();
      updateArrangePreviewNote();
    });
    $('arrange-tab-slot').addEventListener('click', () => {
      state.arrangeTab = 'slot';
      updateArrangeTabUI();
      updateArrangeSlotModeUI();
      $('btn-arrange-apply').disabled = false;
    });
    document.querySelectorAll('.choice-pill[data-side]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.arrangeSide = btn.dataset.side;
        updateArrangeSideUI();
      });
    });
    document.querySelectorAll('.choice-pill[data-slot-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.arrangeSlotMode = btn.dataset.slotMode;
        updateArrangeSlotModeUI();
      });
    });
    $('sel-arrange-target').addEventListener('change', updateArrangePreviewNote);
    $('btn-arrange-apply').addEventListener('click', applyArrangePlacement);
    $('btn-arr-blank-before').addEventListener('click', () => {
      const doc = state.activeDoc;
      if (!doc || !state.arrangePageId) return;
      doc.pages = BM.insertBlankRelative(doc.pages, state.arrangePageId, 'before', doc.coverOnRight);
      $('modal-arrange').classList.add('hidden');
      renderWorkspace();
      schedulePersistActiveDoc();
      toast('Blank page inserted before (shifted →)');
    });
    $('btn-arr-blank-after').addEventListener('click', () => {
      const doc = state.activeDoc;
      if (!doc || !state.arrangePageId) return;
      doc.pages = BM.insertBlankRelative(doc.pages, state.arrangePageId, 'after', doc.coverOnRight);
      $('modal-arrange').classList.add('hidden');
      renderWorkspace();
      schedulePersistActiveDoc();
      toast('Blank page inserted after (shifted →)');
    });
    $('btn-arr-view').addEventListener('click', () => {
      const doc = state.activeDoc;
      if (!doc || !state.arrangePageId) return;
      const pMap = BM.getPageNumberMap(doc.pages || []);
      const pNum = pMap.get(state.arrangePageId) || 1;
      $('modal-arrange').classList.add('hidden');
      openReader(Math.max(0, pNum - 1), 'single');
    });
    $('btn-arr-edit').addEventListener('click', () => {
      $('modal-arrange').classList.add('hidden');
      openEditor(state.arrangePageId);
    });
    $('btn-arr-retake').addEventListener('click', () => {
      $('modal-arrange').classList.add('hidden');
      openCamera(null, state.arrangePageId);
    });
    $('btn-arr-swap-mode').addEventListener('click', () => {
      state.swapSourceId = state.arrangePageId;
      $('modal-arrange').classList.add('hidden');
      renderWorkspace();
      toast('Tap any page or empty slot to swap');
    });
    $('btn-arr-delete').addEventListener('click', async () => {
      const doc = state.activeDoc;
      if (!doc || !state.arrangePageId) return;
      doc.pages = BM.removePageById(doc.pages, state.arrangePageId, doc.mode, doc.coverOnRight);
      $('modal-arrange').classList.add('hidden');
      await persistActiveDoc();
      renderWorkspace();
      toast('Page removed');
    });

    // Editor modal
    $('btn-editor-close').addEventListener('click', () => $('modal-editor').classList.add('hidden'));
    $('btn-editor-save').addEventListener('click', saveEditor);
    $('editor-filter-strip').addEventListener('click', async (e) => {
      const chip = e.target.closest('.filter-chip[data-filter]');
      if (!chip) return;
      state.editorFilter = chip.dataset.filter;
      document.querySelectorAll('#editor-filter-strip .filter-chip').forEach((c) => {
        c.classList.toggle('active', c === chip);
      });
      await renderEditorCanvas();
    });
    ['crop-top', 'crop-bottom', 'crop-left', 'crop-right'].forEach((id) => {
      $(id).addEventListener('input', async (e) => {
        const key = id.replace('crop-', '');
        state.editorCrop[key] = Number(e.target.value);
        await renderEditorCanvas();
      });
    });
    $('btn-crop-reset').addEventListener('click', async () => {
      state.editorCrop = { top: 0, bottom: 0, left: 0, right: 0 };
      ['crop-top', 'crop-bottom', 'crop-left', 'crop-right'].forEach((id) => ($(id).value = 0));
      await renderEditorCanvas();
    });
    $('btn-editor-rot-l').addEventListener('click', async () => {
      state.editorRotation = (state.editorRotation - 90 + 360) % 360;
      if (state.editorQuad) state.editorQuad = Img.rotateQuad(state.editorQuad, -90);
      await renderEditorCanvas();
    });
    $('btn-editor-rot-r').addEventListener('click', async () => {
      state.editorRotation = (state.editorRotation + 90) % 360;
      if (state.editorQuad) state.editorQuad = Img.rotateQuad(state.editorQuad, 90);
      await renderEditorCanvas();
    });
    $('btn-editor-retake').addEventListener('click', () => {
      state.retakePageId = state.editorPageId;
      $('modal-editor').classList.add('hidden');
      $('input-retake-camera').click();
    });

    // Reader modal (Single / Double Page + Horizontal / Vertical + PDF Book controls)
    $('btn-reader-close').addEventListener('click', closeReader);
    $('btn-reader-open-pdf').addEventListener('click', () => $('input-open-pdf').click());
    $('btn-reader-export').addEventListener('click', () => {
      closeReader();
      openExportModal();
    });

    $('btn-reader-view-single').addEventListener('click', () => {
      if (state.readerViewMode === 'single') return;
      state.readerViewMode = 'single';
      state.readerIndex = 0;
      renderReader();
    });
    $('btn-reader-view-double').addEventListener('click', () => {
      if (state.readerViewMode === 'double') return;
      state.readerViewMode = 'double';
      state.readerIndex = 0;
      renderReader();
    });
    $('btn-reader-dir-h').addEventListener('click', () => {
      if (state.readerDirection === 'horizontal') return;
      state.readerDirection = 'horizontal';
      renderReader();
    });
    $('btn-reader-dir-v').addEventListener('click', () => {
      if (state.readerDirection === 'vertical') return;
      state.readerDirection = 'vertical';
      renderReader();
    });
    $('btn-reader-split-wide').addEventListener('click', () => {
      state.readerSplitWide = !state.readerSplitWide;
      state.readerIndex = 0;
      renderReader();
      toast(state.readerSplitWide ? 'Showing Left / Right halves separately' : 'Showing full wide sheet');
    });
    $('btn-reader-cover-right').addEventListener('click', () => {
      state.readerCoverOnRight = !state.readerCoverOnRight;
      state.readerIndex = 0;
      renderReader();
    });
    $('btn-reader-zoom-in').addEventListener('click', () => {
      state.readerZoom = Math.min(3.0, +(state.readerZoom + 0.25).toFixed(2));
      renderReader();
    });
    $('btn-reader-zoom-out').addEventListener('click', () => {
      state.readerZoom = Math.max(0.75, +(state.readerZoom - 0.25).toFixed(2));
      renderReader();
    });
    $('btn-reader-zoom-reset').addEventListener('click', () => {
      if (state.readerZoom === 1) return;
      state.readerZoom = 1;
      renderReader();
    });

    $('btn-reader-prev').addEventListener('click', () => stepReader(-1));
    $('btn-reader-next').addEventListener('click', () => stepReader(1));
    $('reader-scrubber').addEventListener('input', (e) => {
      const target = Math.max(0, (Number(e.target.value) || 1) - 1);
      if (state.readerDirection === 'vertical') {
        scrollVerticalReaderTo(target);
      } else {
        state.readerIndex = target;
        renderReader();
      }
    });

    let pinchStartDist = 0;
    let pinchStartZoom = 1;
    let pinchCurrentZoom = 1;
    let lastReaderTapAt = 0;
    const readerStageEl = $('reader-stage');

    const getTouchDistance = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    readerStageEl.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        state.readerTouchX = null;
        pinchStartDist = getTouchDistance(e.touches[0], e.touches[1]);
        pinchStartZoom = state.readerZoom;
        pinchCurrentZoom = state.readerZoom;
        return;
      }
      if (e.touches.length !== 1) {
        state.readerTouchX = null;
        return;
      }
      state.readerTouchX = e.changedTouches[0].clientX;
      state.readerTouchY = e.changedTouches[0].clientY;
    }, { passive: true });

    readerStageEl.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && pinchStartDist > 0) {
        const dist = getTouchDistance(e.touches[0], e.touches[1]);
        const ratio = dist / pinchStartDist;
        pinchCurrentZoom = Math.max(0.75, Math.min(3.0, +(pinchStartZoom * ratio).toFixed(2)));
        $('btn-reader-zoom-reset').textContent = `${Math.round(pinchCurrentZoom * 100)}%`;
      }
    }, { passive: true });

    readerStageEl.addEventListener('touchend', (e) => {
      if (pinchStartDist > 0 && e.touches.length < 2) {
        pinchStartDist = 0;
        if (Math.abs(pinchCurrentZoom - state.readerZoom) > 0.04) {
          state.readerZoom = Math.round(pinchCurrentZoom * 20) / 20;
          renderReader();
        }
        return;
      }
      if (state.readerTouchX === null) return;
      const dx = e.changedTouches[0].clientX - state.readerTouchX;
      const dy = e.changedTouches[0].clientY - (state.readerTouchY || 0);
      state.readerTouchX = null;
      state.readerTouchY = null;

      // Double-tap toggles 100% <-> 200% zoom cleanly
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
        const now = Date.now();
        if (now - lastReaderTapAt < 290) {
          lastReaderTapAt = 0;
          state.readerZoom = state.readerZoom > 1.1 ? 1 : 2;
          renderReader();
          return;
        }
        lastReaderTapAt = now;
        return;
      }

      // Only swipe to flip pages in Horizontal mode at default zoom
      if (state.readerDirection !== 'horizontal' || state.readerZoom > 1.05) return;
      if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      stepReader(dx < 0 ? 1 : -1);
    }, { passive: true });

    readerStageEl.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, input')) return;
      state.readerZoom = state.readerZoom > 1.1 ? 1 : 2;
      renderReader();
    });

    document.addEventListener('keydown', (e) => {
      if ($('modal-reader').classList.contains('hidden')) return;
      if (e.key === 'Escape') {
        closeReader();
      } else if (e.key === 'ArrowRight' || (state.readerDirection === 'vertical' && e.key === 'ArrowDown')) {
        if (state.readerDirection === 'horizontal') stepReader(1);
      } else if (e.key === 'ArrowLeft' || (state.readerDirection === 'vertical' && e.key === 'ArrowUp')) {
        if (state.readerDirection === 'horizontal') stepReader(-1);
      } else if (e.key === '+' || e.key === '=') {
        state.readerZoom = Math.min(3.0, +(state.readerZoom + 0.25).toFixed(2));
        renderReader();
      } else if (e.key === '-') {
        state.readerZoom = Math.max(0.75, +(state.readerZoom - 0.25).toFixed(2));
        renderReader();
      } else if (e.key === '0') {
        state.readerZoom = 1;
        renderReader();
      }
    });

    // Export modal
    $('btn-export-close').addEventListener('click', () => $('modal-export').classList.add('hidden'));
    $('modal-export').addEventListener('click', (e) => {
      if (e.target.id === 'modal-export') $('modal-export').classList.add('hidden');
    });
    $('exp-layout-single').addEventListener('click', () => {
      state.exportLayout = 'single';
      updateExportLayoutUI();
    });
    $('exp-layout-spread').addEventListener('click', () => {
      state.exportLayout = 'spread';
      updateExportLayoutUI();
    });
    $('btn-export-download').addEventListener('click', () => buildAndExportPdf('download'));
    $('btn-export-share').addEventListener('click', () => buildAndExportPdf('share'));

    // Slot Action Sheet (Cover Left / Empty / White Blank Slots)
    $('btn-slot-close').addEventListener('click', () => $('modal-slot').classList.add('hidden'));
    $('modal-slot').addEventListener('click', (e) => {
      if (e.target.id === 'modal-slot') $('modal-slot').classList.add('hidden');
    });
    $('btn-slot-camera').addEventListener('click', () => {
      const idx = state.slotModalIndex;
      const pid = state.slotModalPageId;
      $('modal-slot').classList.add('hidden');
      openCamera(pid ? null : idx, pid || null);
    });
    $('btn-slot-gallery').addEventListener('click', () => {
      state.pendingImportSlot = state.slotModalPageId ? null : state.slotModalIndex;
      state.retakePageId = state.slotModalPageId || null;
      $('modal-slot').classList.add('hidden');
      $('input-gallery').click();
    });
    $('btn-slot-white').addEventListener('click', async () => {
      const doc = state.activeDoc;
      if (!doc || typeof state.slotModalIndex !== 'number') return;
      const isCover = doc.mode === 'book' && doc.coverOnRight && state.slotModalIndex === 0;
      doc.pages = BM.setBlankAtSlot(doc.pages, state.slotModalIndex, isCover ? 'White cover page' : 'White page');
      $('modal-slot').classList.add('hidden');
      await persistActiveDoc();
      renderWorkspace();
      toast('White blank page added');
    });
    $('btn-slot-arrange').addEventListener('click', () => {
      const pid = state.slotModalPageId;
      $('modal-slot').classList.add('hidden');
      if (pid) openArrangeModal(pid);
    });
    $('btn-slot-delete-page').addEventListener('click', async () => {
      const doc = state.activeDoc;
      if (!doc || !state.slotModalPageId) return;
      doc.pages = BM.removePageById(doc.pages, state.slotModalPageId, doc.mode);
      $('modal-slot').classList.add('hidden');
      await persistActiveDoc();
      renderWorkspace();
      toast('Blank page removed');
    });
    $('btn-slot-delete-spread').addEventListener('click', async () => {
      const doc = state.activeDoc;
      if (!doc || typeof state.slotModalSpreadLeftIdx !== 'number') return;
      doc.pages = BM.removeSpread(doc.pages, state.slotModalSpreadLeftIdx);
      $('modal-slot').classList.add('hidden');
      await persistActiveDoc();
      renderWorkspace();
      toast('Empty spread removed');
    });
  }

  /* ----------------------------------------------------------------
     Android Hardware / Gesture Back Button Handler
     ---------------------------------------------------------------- */
  window.__folioHandleBack = function () {
    const updateModal = $('modal-update');
    if (updateModal && !updateModal.classList.contains('hidden')) {
      if (updateModal.dataset.force === 'true') return true;
      updateModal.classList.add('hidden');
      return true;
    }
    const modals = [
      { id: 'modal-slot', close: () => $('modal-slot').classList.add('hidden') },
      { id: 'modal-camera', close: closeCamera },
      { id: 'modal-editor', close: () => $('modal-editor').classList.add('hidden') },
      { id: 'modal-arrange', close: () => $('modal-arrange').classList.add('hidden') },
      { id: 'modal-reader', close: closeReader },
      { id: 'modal-export', close: () => $('modal-export').classList.add('hidden') }
    ];
    for (const m of modals) {
      if (!$(m.id).classList.contains('hidden')) {
        m.close();
        return true;
      }
    }
    if (state.swapSourceId) {
      state.swapSourceId = null;
      renderWorkspace();
      return true;
    }
    if ($('view-workspace').classList.contains('view-active')) {
      showView('view-library');
      renderLibrary();
      return true;
    }
    return false;
  };

  /* ----------------------------------------------------------------
     Boot & Update Checker
     ---------------------------------------------------------------- */
  if ('serviceWorker' in navigator && !isNativeAndroid()) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  bindEvents();
  loadLibrary();

  // Handle PDFs opened directly via Android "Open with FolioScan" (ACTION_VIEW)
  window.__folioCheckPendingPdf = async function () {
    if (!isNativeAndroid() || !window.AndroidBridge || !window.AndroidBridge.getPendingPdfName) return;
    const name = window.AndroidBridge.getPendingPdfName();
    if (!name) return;
    try {
      const res = await fetch('/__pending_pdf__.pdf?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
      if (buf && buf.byteLength > 0) {
        await openPdfBuffer(buf, name, null);
      }
    } catch (err) {
      console.warn('Could not load pending PDF:', err);
      toast('Could not open shared PDF');
    }
  };
  setTimeout(() => { window.__folioCheckPendingPdf(); }, 250);

  const verLabel = $('app-version-label');
  if (verLabel && window.UpdateChecker) {
    verLabel.textContent = `FolioScan v${window.UpdateChecker.CURRENT_VERSION}`;
  }

  const checkUpdatesBtn = $('btn-check-updates');
  if (checkUpdatesBtn && window.UpdateChecker) {
    checkUpdatesBtn.addEventListener('click', async () => {
      if (isNativeAndroid() && window.AndroidBridge && window.AndroidBridge.checkUpdatesNow) {
        toast('Checking for updates…');
        window.AndroidBridge.checkUpdatesNow();
        return;
      }
      checkUpdatesBtn.disabled = true;
      toast('Checking for updates…');
      const res = await window.UpdateChecker.fetchUpdateDoc();
      checkUpdatesBtn.disabled = false;
      if (!res.ok) {
        toast(`Update check failed (${res.error})`);
      } else if (res.updateAvailable) {
        window.UpdateChecker.renderUpdateModal(res.info);
      } else {
        toast(`You're on the latest version (v${window.UpdateChecker.CURRENT_VERSION})`);
      }
    });
  }

  // Silently check Firestore app_config/update on web/PWA boot & resume
  // (Native Android APK runs its own native HttpURLConnection checker in MainActivity.java)
  if (window.UpdateChecker && !isNativeAndroid()) {
    const runSilentCheck = async () => {
      const info = await window.UpdateChecker.checkForUpdate();
      if (info) window.UpdateChecker.renderUpdateModal(info);
    };
    setTimeout(runSilentCheck, 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') runSilentCheck();
    });
  }
})();

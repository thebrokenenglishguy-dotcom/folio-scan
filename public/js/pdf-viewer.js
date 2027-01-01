/**
 * FolioScan PDF Book Reader Engine
 *
 * Uses offline vendored PDF.js (legacy build) to render PDFs with:
 * - Automatic detection of 2-page-per-sheet horizontal book spreads (landscape sheets)
 * - Double Page (Book Spread) view: shows 2-up horizontal sheets intact as-is,
 *   or pairs standard portrait pages side-by-side [ Left | Spine | Right ]
 * - Single Page view: optionally splits wide 2-up sheets into Left -> Right halves
 *   so each page reads comfortably one-by-one on narrow phone screens
 */
(function (global) {
  'use strict';

  const WIDE_ASPECT_THRESHOLD = 1.15;
  const MAX_CANVAS_PIXELS = 4200000; // safe limit for mobile Android WebView

  function ensureWorkerConfigured() {
    if (global.pdfjsLib && global.pdfjsLib.GlobalWorkerOptions) {
      if (!global.pdfjsLib.GlobalWorkerOptions.workerSrc) {
        global.pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.js';
      }
    }
  }

  /**
   * Loads a PDF from ArrayBuffer or Uint8Array and inspects page aspect ratios.
   */
  async function loadPdfDocument(arrayBuffer) {
    ensureWorkerConfigured();
    if (!global.pdfjsLib) {
      throw new Error('PDF reader library did not load.');
    }

    // Clone buffer so PDF.js worker transfer cannot detach the caller's copy (needed for IndexedDB save)
    const copy = arrayBuffer instanceof Uint8Array
      ? arrayBuffer.slice()
      : new Uint8Array(arrayBuffer.slice(0));

    const loadingTask = global.pdfjsLib.getDocument({
      data: copy,
      useSystemFonts: true,
      disableAutoFetch: true,
      isEvalSupported: false
    });

    const pdfDoc = await loadingTask.promise;
    const numPages = pdfDoc.numPages;

    // Inspect page dimensions (exact for all pages up to 120; sampled beyond that for speed)
    const pageInfos = [];
    const inspectLimit = Math.min(numPages, 120);
    let wideCount = 0;

    for (let i = 1; i <= inspectLimit; i++) {
      const page = await pdfDoc.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      const ratio = vp.width / Math.max(1, vp.height);
      const isWide = ratio >= WIDE_ASPECT_THRESHOLD;
      if (isWide) wideCount += 1;
      pageInfos.push({
        pageNum: i,
        width: vp.width,
        height: vp.height,
        ratio,
        isWide
      });
    }

    // Extrapolate default shape for very large PDFs (>120 pages) using the median/last info
    if (numPages > inspectLimit) {
      const majorityWide = wideCount >= Math.ceil(inspectLimit * 0.4);
      const fallback = pageInfos[pageInfos.length - 1] || { width: 595, height: 842, ratio: 0.707, isWide: majorityWide };
      for (let i = inspectLimit + 1; i <= numPages; i++) {
        pageInfos.push({
          pageNum: i,
          width: fallback.width,
          height: fallback.height,
          ratio: fallback.ratio,
          isWide: majorityWide
        });
      }
    }

    const hasWideSpreads = wideCount > 0;
    const mostlyWide = wideCount >= Math.max(1, Math.floor(inspectLimit * 0.4));

    return {
      pdfDoc,
      numPages,
      pageInfos,
      hasWideSpreads,
      mostlyWide
    };
  }

  /**
   * Builds logical reading items for the requested view mode.
   *
   * Item types:
   *  - { kind: 'sheet', pageNum, width, height, isWide, label }
   *      Displays a full PDF sheet as-is (for wide 2-up spreads or standalone portrait pages)
   *  - { kind: 'half', pageNum, half: 'left'|'right', width, height, label }
   *      Displays the left or right half of a wide 2-up horizontal PDF sheet
   *  - { kind: 'pair', left, right, label }
   *      Displays two portrait PDF sheets side-by-side as a book spread [ L | Spine | R ]
   *  - { kind: 'cover-solo', pageNum, width, height, label }
   *      Displays Page 1 solo on the right side of Spread 1 (when coverOnRight is enabled)
   */
  function buildViewItems(session, opts = {}) {
    const viewMode = opts.viewMode === 'single' ? 'single' : 'double';
    const splitWide = opts.splitWide !== false;
    const coverOnRight = Boolean(opts.coverOnRight);
    const infos = session.pageInfos || [];
    const items = [];

    if (viewMode === 'single') {
      infos.forEach((info) => {
        if (info.isWide && splitWide) {
          items.push({
            kind: 'half',
            pageNum: info.pageNum,
            half: 'left',
            width: info.width / 2,
            height: info.height,
            sheetNum: info.pageNum,
            label: `Sheet ${info.pageNum} · Left`
          });
          items.push({
            kind: 'half',
            pageNum: info.pageNum,
            half: 'right',
            width: info.width / 2,
            height: info.height,
            sheetNum: info.pageNum,
            label: `Sheet ${info.pageNum} · Right`
          });
        } else {
          items.push({
            kind: 'sheet',
            pageNum: info.pageNum,
            width: info.width,
            height: info.height,
            isWide: info.isWide,
            label: info.isWide ? `Spread Sheet ${info.pageNum}` : `Page ${info.pageNum}`
          });
        }
      });
      return items;
    }

    // Double Page (Book Spread) view
    let i = 0;
    while (i < infos.length) {
      const cur = infos[i];

      // Wide 2-up sheet already contains two horizontal pages side-by-side — show as-is!
      if (cur.isWide) {
        items.push({
          kind: 'sheet',
          pageNum: cur.pageNum,
          width: cur.width,
          height: cur.height,
          isWide: true,
          label: `Spread ${items.length + 1} · Sheet ${cur.pageNum}`
        });
        i += 1;
        continue;
      }

      // First page as solo front cover on the right side (when coverOnRight is enabled)
      if (coverOnRight && i === 0) {
        items.push({
          kind: 'cover-solo',
          pageNum: cur.pageNum,
          width: cur.width,
          height: cur.height,
          label: `Spread 1 · Cover (P.${cur.pageNum})`
        });
        i += 1;
        continue;
      }

      const next = infos[i + 1];
      if (next && !next.isWide) {
        items.push({
          kind: 'pair',
          left: cur,
          right: next,
          label: `Spread ${items.length + 1} · P.${cur.pageNum}–${next.pageNum}`
        });
        i += 2;
      } else {
        items.push({
          kind: 'sheet',
          pageNum: cur.pageNum,
          width: cur.width,
          height: cur.height,
          isWide: false,
          label: `Spread ${items.length + 1} · P.${cur.pageNum}`
        });
        i += 1;
      }
    }

    return items;
  }

  /**
   * Computes a safe, crisp canvas render scale given desired CSS width and devicePixelRatio.
   */
  function computeSafeScale(pageWidth, pageHeight, targetCssWidth, dpr) {
    const rawScale = (Math.max(120, targetCssWidth) * Math.min(2, dpr || 1)) / Math.max(1, pageWidth);
    const maxScaleByPixels = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, pageWidth * pageHeight));
    return Math.max(0.25, Math.min(rawScale, maxScaleByPixels, 3.2));
  }

  /**
   * Renders a full PDF page onto a canvas element.
   */
  async function renderPageToCanvas(pdfDoc, pageNum, canvas, targetCssWidth, zoom = 1) {
    const page = await pdfDoc.getPage(pageNum);
    const baseVp = page.getViewport({ scale: 1 });
    const dpr = global.devicePixelRatio || 1;
    const scale = computeSafeScale(baseVp.width, baseVp.height, targetCssWidth * zoom, dpr);
    const vp = page.getViewport({ scale });

    canvas.width = Math.max(1, Math.floor(vp.width));
    canvas.height = Math.max(1, Math.floor(vp.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({ canvasContext: ctx, viewport: vp });
    await renderTask.promise;
    return { width: vp.width, height: vp.height, baseWidth: baseVp.width, baseHeight: baseVp.height };
  }

  /**
   * Renders only the LEFT or RIGHT half of a wide 2-up horizontal PDF sheet onto a canvas.
   */
  async function renderHalfPageToCanvas(pdfDoc, pageNum, half, canvas, targetCssWidth, zoom = 1) {
    const page = await pdfDoc.getPage(pageNum);
    const baseVp = page.getViewport({ scale: 1 });
    const dpr = global.devicePixelRatio || 1;
    // Render the full source sheet at double target width so the cropped half is razor sharp
    const fullTargetWidth = targetCssWidth * 2 * zoom;
    const scale = computeSafeScale(baseVp.width, baseVp.height, fullTargetWidth, dpr);
    const vp = page.getViewport({ scale });

    const tmp = document.createElement('canvas');
    tmp.width = Math.max(1, Math.floor(vp.width));
    tmp.height = Math.max(1, Math.floor(vp.height));
    const tctx = tmp.getContext('2d', { alpha: false });
    tctx.fillStyle = '#FFFFFF';
    tctx.fillRect(0, 0, tmp.width, tmp.height);

    await page.render({ canvasContext: tctx, viewport: vp }).promise;

    const halfW = Math.max(1, Math.floor(tmp.width / 2));
    const sx = half === 'right' ? tmp.width - halfW : 0;

    canvas.width = halfW;
    canvas.height = tmp.height;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, halfW, tmp.height);
    ctx.drawImage(tmp, sx, 0, halfW, tmp.height, 0, 0, halfW, tmp.height);

    // Explicitly free temporary backing buffer on mobile WebViews
    tmp.width = 0;
    tmp.height = 0;
    return { width: halfW, height: canvas.height };
  }

  /**
   * Renders a small thumbnail data URL of Page 1 for Library cards.
   */
  async function renderThumbnail(pdfDoc, maxWidth = 360) {
    try {
      const page = await pdfDoc.getPage(1);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(1.5, maxWidth / Math.max(1, baseVp.width));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const url = canvas.toDataURL('image/jpeg', 0.76);
      canvas.width = 0;
      canvas.height = 0;
      return url;
    } catch (_) {
      return '';
    }
  }

  /**
   * Destroys a loaded PDF.js document to release worker memory.
   */
  async function destroySession(session) {
    if (session && session.pdfDoc && typeof session.pdfDoc.destroy === 'function') {
      try {
        await session.pdfDoc.destroy();
      } catch (_) {}
    }
  }

  global.PdfViewer = {
    WIDE_ASPECT_THRESHOLD,
    loadPdfDocument,
    buildViewItems,
    renderPageToCanvas,
    renderHalfPageToCanvas,
    renderThumbnail,
    destroySession
  };
})(window);

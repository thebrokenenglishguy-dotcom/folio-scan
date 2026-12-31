/**
 * FolioScan Pure JavaScript PDF 1.4 Exporter
 * Zero external dependencies — works 100% offline.
 * Supports Single Page PDF and 2-Up Book Spread (Landscape) PDF with optional page numbers.
 */
(function (global) {
  'use strict';

  const PAPER_PT = {
    a4: { w: 595.28, h: 841.89 },
    letter: { w: 612, h: 792 }
  };

  function dataUrlToBytes(dataUrl) {
    const base64 = dataUrl.split(',')[1];
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function renderBlankSheetJpeg(w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    return {
      dataUrl: canvas.toDataURL('image/jpeg', 0.72),
      width: w,
      height: h
    };
  }

  function drawCoverFitted(ctx, img, dx, dy, dw, dh) {
    const imgRatio = img.width / img.height;
    const boxRatio = dw / dh;
    let rw = dw, rh = dh, ox = dx, oy = dy;
    if (imgRatio > boxRatio) {
      rw = dw;
      rh = dw / imgRatio;
      oy = dy + (dh - rh) / 2;
    } else {
      rh = dh;
      rw = dh * imgRatio;
      ox = dx + (dw - rw) / 2;
    }
    ctx.drawImage(img, ox, oy, rw, rh);
  }

  async function renderSingleSheet(page, pageNum, opts) {
    const targetW = 1240;
    const targetH = opts.size === 'letter' ? 1605 : 1754;
    const margin = Math.round(targetW * 0.035);
    const footerH = opts.stampNumbers ? 56 : 0;

    if (!page || page.type === 'blank') {
      const blank = renderBlankSheetJpeg(targetW, targetH);
      if (opts.stampNumbers && pageNum) {
        const img = await global.ImageProcessor.loadImage(blank.dataUrl);
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        ctx.fillStyle = '#555E65';
        ctx.font = '600 28px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(pageNum), targetW / 2, targetH - 28);
        return { dataUrl: canvas.toDataURL('image/jpeg', opts.quality), width: targetW, height: targetH };
      }
      return blank;
    }

    const img = await global.ImageProcessor.loadImage(page.displayDataUrl);
    if (opts.size === 'fit' && !opts.stampNumbers) {
      return { dataUrl: page.displayDataUrl, width: img.width, height: img.height };
    }

    const canvasW = opts.size === 'fit' ? img.width : targetW;
    const canvasH = opts.size === 'fit' ? img.height + footerH : targetH;
    const canvas = document.createElement('canvas');
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvasW, canvasH);

    if (opts.size === 'fit') {
      ctx.drawImage(img, 0, 0);
    } else {
      drawCoverFitted(ctx, img, margin, margin, canvasW - margin * 2, canvasH - margin * 2 - footerH);
    }

    if (opts.stampNumbers && pageNum) {
      ctx.fillStyle = '#4B555D';
      ctx.font = '600 28px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(pageNum), canvasW / 2, canvasH - 26);
    }

    return { dataUrl: canvas.toDataURL('image/jpeg', opts.quality), width: canvasW, height: canvasH };
  }

  async function renderSpreadSheet(spread, leftNum, rightNum, opts) {
    // Landscape 2-up spread canvas
    const sheetW = opts.size === 'letter' ? 1980 : 2100;
    const sheetH = opts.size === 'letter' ? 1530 : 1485;
    const margin = 44;
    const gutter = 30;
    const footerH = opts.stampNumbers ? 54 : 0;
    const halfW = Math.floor((sheetW - margin * 2 - gutter) / 2);
    const boxH = sheetH - margin * 2 - footerH;

    const canvas = document.createElement('canvas');
    canvas.width = sheetW;
    canvas.height = sheetH;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, sheetW, sheetH);

    // Subtle center spine fold line
    const cx = Math.floor(sheetW / 2);
    ctx.strokeStyle = 'rgba(24, 32, 38, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, margin);
    ctx.lineTo(cx, sheetH - margin);
    ctx.stroke();

    // Left page
    if (spread.left && spread.left.type !== 'blank') {
      const imgL = await global.ImageProcessor.loadImage(spread.left.displayDataUrl);
      drawCoverFitted(ctx, imgL, margin, margin, halfW, boxH);
    }
    // Right page
    if (spread.right && spread.right.type !== 'blank') {
      const imgR = await global.ImageProcessor.loadImage(spread.right.displayDataUrl);
      drawCoverFitted(ctx, imgR, cx + gutter / 2, margin, halfW, boxH);
    }

    // Outer-corner book page numbers
    if (opts.stampNumbers) {
      ctx.fillStyle = '#4B555D';
      ctx.font = '600 26px Georgia, serif';
      if (leftNum) {
        ctx.textAlign = 'left';
        ctx.fillText(String(leftNum), margin + 12, sheetH - 26);
      }
      if (rightNum) {
        ctx.textAlign = 'right';
        ctx.fillText(String(rightNum), sheetW - margin - 12, sheetH - 26);
      }
    }

    return { dataUrl: canvas.toDataURL('image/jpeg', opts.quality), width: sheetW, height: sheetH };
  }

  /**
   * Packs JPEG sheets into a binary PDF 1.4 Blob.
   */
  function buildPdfBlob(sheets, isLandscape, sizeMode) {
    const encoder = new TextEncoder();
    const parts = [];
    const offsets = [0];
    let byteOffset = 0;

    function pushStr(s) {
      const b = encoder.encode(s);
      parts.push(b);
      byteOffset += b.length;
    }

    function pushBytes(b) {
      parts.push(b);
      byteOffset += b.length;
    }

    function startObj(id) {
      offsets[id] = byteOffset;
      pushStr(`${id} 0 obj\n`);
    }

    function endObj() {
      pushStr('\nendobj\n');
    }

    pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

    // Object ID layout:
    // 1: Catalog, 2: Pages
    // Per sheet i (0-based):
    //   imgId = 3 + i * 3
    //   contentId = 4 + i * 3
    //   pageId = 5 + i * 3
    const pageIds = sheets.map((_, i) => 5 + i * 3);

    startObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>');
    endObj();

    startObj(2);
    pushStr(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${sheets.length} >>`);
    endObj();

    sheets.forEach((sheet, i) => {
      const imgId = 3 + i * 3;
      const contentId = 4 + i * 3;
      const pageId = 5 + i * 3;

      const jpg = dataUrlToBytes(sheet.dataUrl);
      let pdfW, pdfH;
      if (sizeMode === 'fit') {
        const pxToPt = 72 / 150;
        pdfW = +(sheet.width * pxToPt).toFixed(2);
        pdfH = +(sheet.height * pxToPt).toFixed(2);
      } else {
        const base = PAPER_PT[sizeMode] || PAPER_PT.a4;
        pdfW = isLandscape ? base.h : base.w;
        pdfH = isLandscape ? base.w : base.h;
      }

      // Image XObject
      startObj(imgId);
      pushStr(
        `<< /Type /XObject /Subtype /Image /Width ${sheet.width} /Height ${sheet.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`
      );
      pushBytes(jpg);
      pushStr('\nendstream');
      endObj();

      // Page content stream drawing full-bleed sheet image
      const stream = `q\n${pdfW} 0 0 ${pdfH} 0 0 cm\n/Im${i} Do\nQ\n`;
      startObj(contentId);
      pushStr(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
      endObj();

      // Page object
      startObj(pageId);
      pushStr(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfW} ${pdfH}] ` +
        `/Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`
      );
      endObj();
    });

    const totalObjs = 2 + sheets.length * 3;
    const xrefPos = byteOffset;
    pushStr(`xref\n0 ${totalObjs + 1}\n`);
    pushStr('0000000000 65535 f \n');
    for (let id = 1; id <= totalObjs; id++) {
      const off = String(offsets[id] || 0).padStart(10, '0');
      pushStr(`${off} 00000 n \n`);
    }

    pushStr(
      `trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`
    );

    return new Blob(parts, { type: 'application/pdf' });
  }

  async function generatePdf(doc, options = {}) {
    const opts = {
      layout: options.layout || (doc.mode === 'book' ? 'spread' : 'single'),
      size: options.size || 'a4',
      quality: Number(options.quality) || 0.72,
      stampNumbers: options.stampNumbers !== false,
      includeBlanks: options.includeBlanks !== false
    };

    const pageNumMap = global.BookModel.getPageNumberMap(doc.pages);
    const sheets = [];

    if (opts.layout === 'spread') {
      const spreads = global.BookModel.buildSpreads(doc.pages, doc.coverOnRight);
      for (const sp of spreads) {
        const hasLeft = sp.left && (opts.includeBlanks || sp.left.type !== 'blank');
        const hasRight = sp.right && (opts.includeBlanks || sp.right.type !== 'blank');
        if (!hasLeft && !hasRight) continue;
        const leftNum = sp.left ? pageNumMap.get(sp.left.id) : null;
        const rightNum = sp.right ? pageNumMap.get(sp.right.id) : null;
        sheets.push(await renderSpreadSheet(sp, leftNum, rightNum, opts));
      }
      if (sheets.length === 0) throw new Error('No pages to export.');
      return buildPdfBlob(sheets, true, opts.size);
    }

    // Single page layout in exact arranged reading order
    const ordered = (doc.pages || []).filter((p) => {
      if (!p) return false;
      if (!opts.includeBlanks && p.type === 'blank') return false;
      return true;
    });

    if (ordered.length === 0) throw new Error('No pages to export.');
    for (const p of ordered) {
      sheets.push(await renderSingleSheet(p, pageNumMap.get(p.id), opts));
    }
    return buildPdfBlob(sheets, false, opts.size);
  }

  global.PdfExport = { generatePdf };
})(window);

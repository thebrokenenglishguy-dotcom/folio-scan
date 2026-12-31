/**
 * FolioScan Image Processor
 * Client-side canvas filters, rotation, margin cropping, and JPEG optimization.
 */
(function (global) {
  'use strict';

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = (e) => reject(e);
      img.src = src;
    });
  }

  function fileToDataUrl(file, maxDim = 1800, quality = 0.88) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const img = await loadImage(reader.result);
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', quality));
        } catch (err) {
          reject(err);
        }
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  async function urlToDataUrl(url, maxDim = 1400, quality = 0.86) {
    const img = await loadImage(url);
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  }

  function captureVideoFrame(video, maxDim = 1800, quality = 0.88) {
    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 960;
    const scale = Math.min(1, maxDim / Math.max(vw, vh));
    const w = Math.max(1, Math.round(vw * scale));
    const h = Math.max(1, Math.round(vh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(video, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  }

  function applyFilterToContext(ctx, width, height, filter) {
    if (!filter || filter === 'original') return;
    const imgData = ctx.getImageData(0, 0, width, height);
    const d = imgData.data;

    if (filter === 'gray') {
      for (let i = 0; i < d.length; i += 4) {
        const g = Math.min(255, Math.max(0, Math.round((0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] - 128) * 1.12 + 132)));
        d[i] = d[i + 1] = d[i + 2] = g;
      }
    } else if (filter === 'bw') {
      // High-contrast document scan threshold using global + gentle percentile lift
      let sum = 0;
      const step = 4 * 8;
      let count = 0;
      for (let i = 0; i < d.length; i += step) {
        sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        count++;
      }
      const mean = count ? sum / count : 140;
      const thresh = Math.max(92, Math.min(198, mean * 0.88));
      for (let i = 0; i < d.length; i += 4) {
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const v = lum > thresh ? 255 : lum > thresh - 26 ? Math.round(((lum - (thresh - 26)) / 26) * 255) : 18;
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    } else if (filter === 'magic') {
      // Document Magic Color: brighten paper background while preserving crisp ink & color
      for (let i = 0; i < d.length; i += 4) {
        let r = d[i];
        let g = d[i + 1];
        let b = d[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const boost = lum > 155 ? 1.18 : 1.04;
        r = (r - 110) * 1.24 * boost + 124;
        g = (g - 110) * 1.24 * boost + 124;
        b = (b - 110) * 1.24 * boost + 124;
        d[i] = Math.min(255, Math.max(0, Math.round(r)));
        d[i + 1] = Math.min(255, Math.max(0, Math.round(g)));
        d[i + 2] = Math.min(255, Math.max(0, Math.round(b)));
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }

  /**
   * Renders a raw image with rotation, percentage crop, and enhancement filter onto a canvas.
   */
  async function renderToCanvas(canvas, rawDataUrl, options = {}) {
    const {
      filter = 'original',
      rotation = 0,
      crop = { top: 0, bottom: 0, left: 0, right: 0 },
      maxDim = 1600
    } = options;

    const img = await loadImage(rawDataUrl);
    const rot = ((rotation % 360) + 360) % 360;
    const swapped = rot === 90 || rot === 270;

    // 1. Rotate into temp canvas
    const rotW = swapped ? img.height : img.width;
    const rotH = swapped ? img.width : img.height;
    const rotCanvas = document.createElement('canvas');
    rotCanvas.width = rotW;
    rotCanvas.height = rotH;
    const rctx = rotCanvas.getContext('2d');
    rctx.translate(rotW / 2, rotH / 2);
    rctx.rotate((rot * Math.PI) / 180);
    rctx.drawImage(img, -img.width / 2, -img.height / 2);

    // 2. Apply percentage crop
    const sx = Math.round(rotW * ((crop.left || 0) / 100));
    const sy = Math.round(rotH * ((crop.top || 0) / 100));
    const sw = Math.max(20, Math.round(rotW * (1 - ((crop.left || 0) + (crop.right || 0)) / 100)));
    const sh = Math.max(20, Math.round(rotH * (1 - ((crop.top || 0) + (crop.bottom || 0)) / 100)));

    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));

    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, dw, dh);
    ctx.drawImage(rotCanvas, sx, sy, sw, sh, 0, 0, dw, dh);

    // 3. Apply enhancement filter
    applyFilterToContext(ctx, dw, dh, filter);
    return canvas;
  }

  async function processPage(rawDataUrl, options = {}, quality = 0.84) {
    const canvas = document.createElement('canvas');
    await renderToCanvas(canvas, rawDataUrl, options);
    return canvas.toDataURL('image/jpeg', quality);
  }

  global.ImageProcessor = {
    loadImage,
    fileToDataUrl,
    urlToDataUrl,
    captureVideoFrame,
    renderToCanvas,
    processPage
  };
})(window);

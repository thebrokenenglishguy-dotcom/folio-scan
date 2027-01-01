/**
 * FolioScan Image Processor
 * Client-side auto document edge detection, perspective warp, sharpening,
 * auto-levels clarity polish, rotation, margin cropping, and JPEG optimization.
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

  function fileToDataUrl(file, maxDim = 2200, quality = 0.92) {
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
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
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

  async function blobToDataUrl(blob, maxDim = 2200, quality = 0.92) {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImage(objectUrl);
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', quality);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function urlToDataUrl(url, maxDim = 1600, quality = 0.88) {
    const img = await loadImage(url);
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  }

  function captureVideoFrame(video, maxDim = 2200, quality = 0.92) {
    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 960;
    const scale = Math.min(1, maxDim / Math.max(vw, vh));
    const w = Math.max(1, Math.round(vw * scale));
    const h = Math.max(1, Math.round(vh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  }

  /* ----------------------------------------------------------------
     Geometry & Auto Document Edge Detection
     Returns normalized quad [{x,y}, {x,y}, {x,y}, {x,y}] ordered [tl, tr, br, bl]
     ---------------------------------------------------------------- */
  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function cross2(o, a, b) {
    return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  }

  function polygonArea(pts) {
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      area += a.x * b.y - b.x * a.y;
    }
    return Math.abs(area) * 0.5;
  }

  function orderQuad(pts) {
    if (!Array.isArray(pts) || pts.length !== 4) return null;
    const cx = pts.reduce((s, p) => s + p.x, 0) / 4;
    const cy = pts.reduce((s, p) => s + p.y, 0) / 4;
    // Sort clockwise around centroid starting from top-left quadrant
    const sorted = pts.map((p) => ({
      x: p.x,
      y: p.y,
      angle: Math.atan2(p.y - cy, p.x - cx)
    })).sort((a, b) => a.angle - b.angle);

    // Find the point with smallest (x + y) as top-left
    let tlIdx = 0;
    let bestSum = Infinity;
    for (let i = 0; i < 4; i++) {
      const sum = sorted[i].x + sorted[i].y;
      if (sum < bestSum) {
        bestSum = sum;
        tlIdx = i;
      }
    }
    const ordered = [];
    for (let i = 0; i < 4; i++) {
      const p = sorted[(tlIdx + i) % 4];
      ordered.push({ x: clamp01(p.x), y: clamp01(p.y) });
    }
    // Ensure clockwise orientation: [tl, tr, br, bl]
    if (cross2(ordered[0], ordered[1], ordered[2]) < 0) {
      const tmp = ordered[1];
      ordered[1] = ordered[3];
      ordered[3] = tmp;
    }
    return ordered;
  }

  function rotateQuad(quad, degrees = 0) {
    if (!Array.isArray(quad) || quad.length !== 4) return null;
    const steps = (((Math.round(degrees / 90)) % 4) + 4) % 4;
    let out = quad.map((p) => ({ x: p.x, y: p.y }));
    for (let s = 0; s < steps; s++) {
      out = out.map((p) => ({ x: 1 - p.y, y: p.x }));
    }
    return orderQuad(out);
  }

  function isValidQuad(quad, minArea = 0.14, maxArea = 0.96) {
    if (!Array.isArray(quad) || quad.length !== 4) return false;
    for (const p of quad) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
      if (p.x < -0.02 || p.x > 1.02 || p.y < -0.02 || p.y > 1.02) return false;
    }
    // Check convexity (all cross products same sign)
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = quad[i];
      const b = quad[(i + 1) % 4];
      const c = quad[(i + 2) % 4];
      const cr = cross2(a, b, c);
      if (Math.abs(cr) < 1e-4) return false;
      const s = cr > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (sign !== s) return false;

      // Minimum side length
      if (dist(a, b) < 0.12) return false;

      // Angle sanity (roughly quadrilateral: 40°..140°)
      const ux = a.x - b.x;
      const uy = a.y - b.y;
      const vx = c.x - b.x;
      const vy = c.y - b.y;
      const denom = Math.hypot(ux, uy) * Math.hypot(vx, vy);
      if (denom < 1e-5) return false;
      const cosAng = Math.max(-1, Math.min(1, (ux * vx + uy * vy) / denom));
      const ang = Math.acos(cosAng) * (180 / Math.PI);
      if (ang < 42 || ang > 138) return false;
    }
    const area = polygonArea(quad);
    return area >= minArea && area <= maxArea;
  }

  function convexHull(points) {
    if (points.length <= 3) return points.slice();
    const pts = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
        lower.pop();
      }
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
        upper.pop();
      }
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  function simplifyClosedHullToQuad(hull) {
    if (hull.length < 4) return null;
    if (hull.length === 4) return hull.slice();

    // Iteratively remove the vertex whose removal loses the smallest triangle area
    // until only 4 corners remain (robust for rotated/perspective rectangles on hull).
    const pts = hull.slice();
    while (pts.length > 4) {
      let minLoss = Infinity;
      let removeIdx = 0;
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const prev = pts[(i - 1 + n) % n];
        const curr = pts[i];
        const next = pts[(i + 1) % n];
        const loss = Math.abs(cross2(prev, curr, next)) * 0.5;
        if (loss < minLoss) {
          minLoss = loss;
          removeIdx = i;
        }
      }
      pts.splice(removeIdx, 1);
    }
    return pts;
  }

  function computeOtsuThreshold(hist, total) {
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0;
    let wB = 0;
    let varMax = 0;
    let threshold = 64;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sum - sumB) / wF;
      const varBetween = wB * wF * (mB - mF) * (mB - mF);
      if (varBetween > varMax) {
        varMax = varBetween;
        threshold = t;
      }
    }
    return threshold;
  }

  function morphDilate(mask, w, h) {
    const out = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        out[i] = (
          mask[i] || mask[i - 1] || mask[i + 1] ||
          mask[i - w] || mask[i + w] ||
          mask[i - w - 1] || mask[i - w + 1] ||
          mask[i + w - 1] || mask[i + w + 1]
        ) ? 1 : 0;
      }
    }
    return out;
  }

  function morphErode(mask, w, h) {
    const out = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        out[i] = (
          mask[i] && mask[i - 1] && mask[i + 1] &&
          mask[i - w] && mask[i + w] &&
          mask[i - w - 1] && mask[i - w + 1] &&
          mask[i + w - 1] && mask[i + w + 1]
        ) ? 1 : 0;
      }
    }
    return out;
  }

  function lineFromPoints(p1, p2) {
    // ax + by + c = 0
    return { a: p1.y - p2.y, b: p2.x - p1.x, c: p1.x * p2.y - p2.x * p1.y };
  }

  function intersectLines(l1, l2) {
    const d = l1.a * l2.b - l2.a * l1.b;
    if (Math.abs(d) < 1e-6) return null;
    return {
      x: (l1.b * l2.c - l2.b * l1.c) / d,
      y: (l2.a * l1.c - l1.a * l2.c) / d
    };
  }

  function fitLineOLS(pts) {
    if (pts.length < 4) return null;
    let mx = 0;
    let my = 0;
    for (const p of pts) {
      mx += p.x;
      my += p.y;
    }
    mx /= pts.length;
    my /= pts.length;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (const p of pts) {
      const dx = p.x - mx;
      const dy = p.y - my;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const nx = -Math.sin(theta);
    const ny = Math.cos(theta);
    return { a: nx, b: ny, c: -(nx * mx + ny * my) };
  }

  function refineEdgeLine(p1, p2, gx, gy, w, h, searchPx = 5) {
    const hullLine = lineFromPoints(p1, p2);
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    if (len < 16) return hullLine;
    const nx = -dy / len;
    const ny = dx / len;
    const samples = Math.min(36, Math.max(14, Math.floor(len / 4)));
    const found = [];

    for (let s = 2; s < samples - 2; s++) {
      const t = s / samples;
      const bx = p1.x + dx * t;
      const by = p1.y + dy * t;
      let bestG = 0;
      let bestX = bx;
      let bestY = by;
      for (let off = -searchPx; off <= searchPx; off++) {
        const px = Math.round(bx + nx * off);
        const py = Math.round(by + ny * off);
        if (px < 1 || px >= w - 1 || py < 1 || py >= h - 1) continue;
        const idx = py * w + px;
        // Directional gradient perpendicular to this edge ignores parallel glare/text
        const dirG = Math.abs(gx[idx] * nx + gy[idx] * ny);
        const score = dirG * (1 - 0.05 * Math.abs(off));
        if (score > bestG) {
          bestG = score;
          bestX = px;
          bestY = py;
        }
      }
      if (bestG > 12) found.push({ x: bestX, y: bestY });
    }

    if (found.length < 8) return hullLine;

    // First fit, then reject outliers (>2.2px perpendicular distance) and refit
    const l0 = fitLineOLS(found);
    if (!l0) return hullLine;
    const inliers = found.filter((p) => Math.abs(l0.a * p.x + l0.b * p.y + l0.c) <= 2.2);
    const refined = inliers.length >= 6 ? (fitLineOLS(inliers) || l0) : l0;

    // Guard: reject snapping if the line tilted more than 8 degrees away from the hull edge
    const hLen = Math.hypot(hullLine.a, hullLine.b);
    const rLen = Math.hypot(refined.a, refined.b);
    if (hLen < 1e-6 || rLen < 1e-6) return hullLine;
    const dot = Math.abs((hullLine.a * refined.a + hullLine.b * refined.b) / (hLen * rLen));
    if (dot < Math.cos(8 * Math.PI / 180)) {
      return hullLine;
    }
    return refined;
  }

  function medianOf(arr) {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    return s[s.length >> 1];
  }

  /**
   * Detects the primary rectangular page/document in a photo.
   * Returns normalized [{x,y}, {x,y}, {x,y}, {x,y}] ordered [tl, tr, br, bl], or null.
   */
  async function detectDocumentQuad(src) {
    const img = (typeof src === 'string') ? await loadImage(src) : src;
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) return null;

    const maxSide = 220;
    const scale = Math.min(1, maxSide / Math.max(iw, ih));
    const w = Math.max(32, Math.round(iw * scale));
    const h = Math.max(32, Math.round(ih * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);

    // 1. Sample background color from outer border strip (using median to resist clutter objects)
    const brs = [];
    const bgs = [];
    const bbs = [];
    const margin = Math.max(2, Math.round(Math.min(w, h) * 0.035));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x < margin || x >= w - margin || y < margin || y >= h - margin) {
          if (((x + y) & 1) === 0) {
            const idx = (y * w + x) * 4;
            brs.push(data[idx]);
            bgs.push(data[idx + 1]);
            bbs.push(data[idx + 2]);
          }
        }
      }
    }
    const bgR = medianOf(brs);
    const bgG = medianOf(bgs);
    const bgB = medianOf(bbs);
    const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

    // 2. Compute luminance & color distance from background
    const lum = new Float32Array(w * h);
    const score = new Uint8Array(w * h);
    const hist = new Uint32Array(256);

    for (let i = 0, p = 0; p < w * h; p++, i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      lum[p] = l;
      const dr = r - bgR;
      const dg = g - bgG;
      const db = b - bgB;
      const colDist = Math.sqrt(dr * dr + dg * dg + db * db) * 0.62;
      const lumDist = Math.abs(l - bgLum) * 0.85;
      const v = Math.min(255, Math.round(Math.max(colDist, lumDist)));
      score[p] = v;
      hist[v]++;
    }

    // 3. Directional Sobel gradients (for sharp perpendicular edge snapping)
    const gxArr = new Float32Array(w * h);
    const gyArr = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        gxArr[i] = (-lum[i - w - 1] + lum[i - w + 1] - 2 * lum[i - 1] + 2 * lum[i + 1] - lum[i + w - 1] + lum[i + w + 1]) * 0.25;
        gyArr[i] = (-lum[i - w - 1] - 2 * lum[i - w] - lum[i - w + 1] + lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1]) * 0.25;
      }
    }

    // 4. Binary foreground mask via Otsu threshold
    const rawThresh = computeOtsuThreshold(hist, w * h);
    const thresh = Math.max(22, Math.min(130, rawThresh * 0.92));
    let mask = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) {
      mask[p] = score[p] >= thresh ? 1 : 0;
    }
    // Gentle morphological close (bridge text/shadows) then open (drop thin table clutter)
    mask = morphErode(morphDilate(mask, w, h), w, h);
    mask = morphDilate(morphErode(mask, w, h), w, h);

    // 5. Find best connected component (largest component weighted toward frame center)
    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let bestScore = 0;
    let bestComp = null;
    const cx0 = w * 0.5;
    const cy0 = h * 0.5;
    const maxCenterDist = Math.hypot(cx0, cy0);

    for (let p = 0; p < w * h; p++) {
      if (!mask[p] || visited[p]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = p;
      visited[p] = 1;
      let sumX = 0;
      let sumY = 0;
      let borderTouches = 0;
      const boundary = [];

      while (head < tail) {
        const cur = queue[head++];
        const x = cur % w;
        const y = (cur / w) | 0;
        sumX += x;
        sumY += y;
        if (x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2) borderTouches++;

        let isEdge = false;
        const nbs = [cur - 1, cur + 1, cur - w, cur + w];
        for (let k = 0; k < 4; k++) {
          const nb = nbs[k];
          if (nb < 0 || nb >= w * h) {
            isEdge = true;
            continue;
          }
          if (x === 0 && k === 0) { isEdge = true; continue; }
          if (x === w - 1 && k === 1) { isEdge = true; continue; }
          if (!mask[nb]) {
            isEdge = true;
          } else if (!visited[nb]) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
        if (isEdge) boundary.push({ x, y });
      }

      const areaFrac = tail / (w * h);
      if (areaFrac < 0.10 || areaFrac > 0.94) continue;
      const compCx = sumX / tail;
      const compCy = sumY / tail;
      const distNorm = Math.hypot(compCx - cx0, compCy - cy0) / maxCenterDist;
      const borderPenalty = borderTouches > (w + h) * 0.4 ? 0.55 : 1.0;
      const compScore = areaFrac * Math.max(0.35, 1.15 - distNorm) * borderPenalty;
      if (compScore > bestScore && boundary.length >= 16) {
        bestScore = compScore;
        bestComp = { boundary, areaFrac };
      }
    }

    if (!bestComp) return null;

    // 6. Convex hull -> 4-corner quadrilateral approximation
    const hull = convexHull(bestComp.boundary);
    const roughQuad = simplifyClosedHullToQuad(hull);
    if (!roughQuad || roughQuad.length !== 4) return null;

    // Order in pixel space first for edge-line snapping
    const orderedPx = orderQuad(roughQuad.map((p) => ({ x: p.x / w, y: p.y / h })));
    if (!orderedPx) return null;
    const qp = orderedPx.map((p) => ({ x: p.x * w, y: p.y * h }));

    // 7. Snap each edge onto peak perpendicular Sobel gradient
    const lines = [
      refineEdgeLine(qp[0], qp[1], gxArr, gyArr, w, h, 5),
      refineEdgeLine(qp[1], qp[2], gxArr, gyArr, w, h, 5),
      refineEdgeLine(qp[2], qp[3], gxArr, gyArr, w, h, 5),
      refineEdgeLine(qp[3], qp[0], gxArr, gyArr, w, h, 5)
    ];

    const snapped = [];
    for (let i = 0; i < 4; i++) {
      const pt = intersectLines(lines[(i + 3) % 4], lines[i]);
      if (!pt) {
        snapped.push({ x: qp[i].x / w, y: qp[i].y / h });
      } else {
        snapped.push({ x: clamp01(pt.x / w), y: clamp01(pt.y / h) });
      }
    }

    const finalQuad = orderQuad(snapped);
    if (isValidQuad(finalQuad, 0.14, 0.94)) {
      return finalQuad;
    }

    // Fallback to un-snapped convex hull quad if snapping drifted slightly
    if (isValidQuad(orderedPx, 0.14, 0.94)) {
      return orderedPx;
    }
    return null;
  }

  /* ----------------------------------------------------------------
     3×3 Homography Solver & Bilinear Perspective Warp
     ---------------------------------------------------------------- */
  function solveLinearSystem(A, b) {
    const n = b.length;
    const M = A.map((row, i) => row.concat([b[i]]));
    for (let col = 0; col < n; col++) {
      let maxRow = col;
      for (let r = col + 1; r < n; r++) {
        if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) maxRow = r;
      }
      if (Math.abs(M[maxRow][col]) < 1e-10) return null;
      const tmp = M[col];
      M[col] = M[maxRow];
      M[maxRow] = tmp;

      const pivot = M[col][col];
      for (let c = col; c <= n; c++) M[col][c] /= pivot;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const factor = M[r][col];
        for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
      }
    }
    return M.map((row) => row[n]);
  }

  /**
   * Computes homography mapping destination rect (0,0)-(dstW,0)-(dstW,dstH)-(0,dstH)
   * into source pixel coordinates [tl, tr, br, bl].
   */
  function computeRectToQuadHomography(dstW, dstH, quadPx) {
    const dst = [
      { x: 0, y: 0 },
      { x: dstW, y: 0 },
      { x: dstW, y: dstH },
      { x: 0, y: dstH }
    ];
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const dx = dst[i].x;
      const dy = dst[i].y;
      const sx = quadPx[i].x;
      const sy = quadPx[i].y;
      A.push([dx, dy, 1, 0, 0, 0, -dx * sx, -dy * sx]);
      b.push(sx);
      A.push([0, 0, 0, dx, dy, 1, -dx * sy, -dy * sy]);
      b.push(sy);
    }
    const h = solveLinearSystem(A, b);
    if (!h) return null;
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  function warpPerspective(srcCanvas, quad, maxDim = 2000) {
    const sw = srcCanvas.width;
    const sh = srcCanvas.height;
    const qp = quad.map((p) => ({ x: p.x * sw, y: p.y * sh }));

    const topW = dist(qp[0], qp[1]);
    const botW = dist(qp[3], qp[2]);
    const leftH = dist(qp[0], qp[3]);
    const rightH = dist(qp[1], qp[2]);

    let dw = Math.max(40, Math.round(Math.max(topW, botW)));
    let dh = Math.max(40, Math.round(Math.max(leftH, rightH)));
    const scale = Math.min(1, maxDim / Math.max(dw, dh));
    dw = Math.max(40, Math.round(dw * scale));
    dh = Math.max(40, Math.round(dh * scale));

    const H = computeRectToQuadHomography(dw - 1, dh - 1, qp);
    if (!H) return srcCanvas;

    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    const srcData = srcCtx.getImageData(0, 0, sw, sh).data;

    const outCanvas = document.createElement('canvas');
    outCanvas.width = dw;
    outCanvas.height = dh;
    const outCtx = outCanvas.getContext('2d');
    const outImg = outCtx.createImageData(dw, dh);
    const dstData = outImg.data;

    const h0 = H[0], h1 = H[1], h2 = H[2];
    const h3 = H[3], h4 = H[4], h5 = H[5];
    const h6 = H[6], h7 = H[7];
    const maxX = sw - 1;
    const maxY = sh - 1;

    for (let y = 0; y < dh; y++) {
      let numX = h1 * y + h2;
      let numY = h4 * y + h5;
      let den = h7 * y + 1;
      let outIdx = y * dw * 4;

      for (let x = 0; x < dw; x++) {
        const invD = 1 / den;
        let sx = numX * invD;
        let sy = numY * invD;
        numX += h0;
        numY += h3;
        den += h6;

        if (sx < 0) sx = 0;
        else if (sx > maxX) sx = maxX;
        if (sy < 0) sy = 0;
        else if (sy > maxY) sy = maxY;

        const x0 = sx | 0;
        const y0 = sy | 0;
        const x1 = x0 < maxX ? x0 + 1 : maxX;
        const y1 = y0 < maxY ? y0 + 1 : maxY;
        const fx = sx - x0;
        const fy = sy - y0;
        const fx1 = 1 - fx;
        const fy1 = 1 - fy;

        const w00 = fx1 * fy1;
        const w10 = fx * fy1;
        const w01 = fx1 * fy;
        const w11 = fx * fy;

        const i00 = (y0 * sw + x0) * 4;
        const i10 = (y0 * sw + x1) * 4;
        const i01 = (y1 * sw + x0) * 4;
        const i11 = (y1 * sw + x1) * 4;

        dstData[outIdx] = (srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11) | 0;
        dstData[outIdx + 1] = (srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11) | 0;
        dstData[outIdx + 2] = (srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11) | 0;
        dstData[outIdx + 3] = 255;
        outIdx += 4;
      }
    }

    outCtx.putImageData(outImg, 0, 0);
    return outCanvas;
  }

  /* ----------------------------------------------------------------
     Clarity Enhancement: Percentile Auto-Levels + 3×3 Unsharp Mask
     ---------------------------------------------------------------- */
  function computeLumPercentiles(d, lowPct = 0.01, highPct = 0.99) {
    const hist = new Uint32Array(256);
    let total = 0;
    // Sample every 4th pixel for speed on high-res photos
    for (let i = 0; i < d.length; i += 16) {
      const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
      hist[lum < 0 ? 0 : lum > 255 ? 255 : lum]++;
      total++;
    }
    if (!total) return { low: 0, high: 255 };
    const lowTarget = total * lowPct;
    const highTarget = total * highPct;
    let acc = 0;
    let low = 0;
    let high = 255;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= lowTarget) { low = i; break; }
    }
    acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= highTarget) { high = i; break; }
    }
    // Cap stretching so dim shadows don't turn noisy
    low = Math.min(low, 64);
    high = Math.max(high, 175);
    if (high - low < 80) return { low: 0, high: 255 };
    return { low, high };
  }

  function applyUnsharpMask(d, width, height, amount) {
    if (!amount || amount <= 0 || width < 8 || height < 8) return;
    // Fast single-channel luma sharpen (avoids 3× per-channel float math & cuts time ~4×)
    const count = width * height;
    const luma = new Uint8Array(count);
    for (let p = 0, i = 0; p < count; p++, i += 4) {
      luma[p] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    }
    const amt = Math.round(amount * 256);
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const p = row + x;
        const c = luma[p];
        const avg = (luma[p - width] + luma[p + width] + luma[p - 1] + luma[p + 1]) >> 2;
        const diff = c - avg;
        if (diff > 3 || diff < -3) {
          const delta = (diff * amt) >> 8;
          const i = p * 4;
          const r = d[i] + delta;
          const g = d[i + 1] + delta;
          const b = d[i + 2] + delta;
          d[i] = r < 0 ? 0 : r > 255 ? 255 : r;
          d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
          d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
        }
      }
    }
  }

  function applyFilterToContext(ctx, width, height, filter, skipSharpen = false) {
    const mode = filter || 'original';
    if (mode === 'original' && skipSharpen) return;

    const imgData = ctx.getImageData(0, 0, width, height);
    const d = imgData.data;

    if (mode === 'original') {
      applyUnsharpMask(d, width, height, 0.38);
      ctx.putImageData(imgData, 0, 0);
      return;
    }

    if (mode === 'gray') {
      const { low, high } = computeLumPercentiles(d, 0.015, 0.985);
      const span = Math.max(1, high - low);
      // Precompute 256-entry LUT instead of calling Math.pow millions of times!
      const lut = new Uint8Array(256);
      for (let v = 0; v < 256; v++) {
        const norm = v <= low ? 0 : v >= high ? 1 : (v - low) / span;
        const lifted = Math.pow(norm, 0.92);
        const g = Math.round((lifted - 0.5) * 1.18 * 255 + 130);
        lut[v] = g < 0 ? 0 : g > 255 ? 255 : g;
      }
      for (let i = 0; i < d.length; i += 4) {
        const rawLum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
        const g = lut[rawLum];
        d[i] = d[i + 1] = d[i + 2] = g;
      }
      if (!skipSharpen) applyUnsharpMask(d, width, height, 0.54);
    } else if (mode === 'bw') {
      let sum = 0;
      const step = 4 * 8;
      let count = 0;
      for (let i = 0; i < d.length; i += step) {
        sum += (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
        count++;
      }
      const mean = count ? sum / count : 140;
      const thresh = Math.max(88, Math.min(202, mean * 0.90)) | 0;
      const lut = new Uint8Array(256);
      for (let v = 0; v < 256; v++) {
        lut[v] = v > thresh ? 255 : v > thresh - 28 ? Math.round(((v - (thresh - 28)) / 28) * 255) : 14;
      }
      for (let i = 0; i < d.length; i += 4) {
        const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
        const v = lut[lum];
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    } else if (mode === 'magic') {
      const { low, high } = computeLumPercentiles(d, 0.012, 0.988);
      const scale = 255 / Math.max(1, high - low);
      // Precompute two 256-entry LUTs (normal vs bright paper lift)
      const lutLo = new Uint8Array(256);
      const lutHi = new Uint8Array(256);
      for (let v = 0; v < 256; v++) {
        const stretched = (v - low) * scale;
        const lo = Math.round((stretched - 120) * 1.18 * 1.02 + 128);
        const hi = Math.round((stretched - 120) * 1.18 * 1.12 + 128);
        lutLo[v] = lo < 0 ? 0 : lo > 255 ? 255 : lo;
        lutHi[v] = hi < 0 ? 0 : hi > 255 ? 255 : hi;
      }
      const hiCut = Math.min(255, Math.max(0, Math.round(low + 158 / scale)));
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        const lum = (r * 77 + g * 150 + b * 29) >> 8;
        const lut = lum > hiCut ? lutHi : lutLo;
        d[i] = lut[r];
        d[i + 1] = lut[g];
        d[i + 2] = lut[b];
      }
      if (!skipSharpen) applyUnsharpMask(d, width, height, 0.56);
    }

    ctx.putImageData(imgData, 0, 0);
  }

  function isNearlyFullFrame(quad) {
    if (!Array.isArray(quad) || quad.length !== 4) return true;
    const area = polygonArea(quad);
    return area >= 0.955;
  }

  /**
   * Renders a raw image with rotation, optional perspective quad warp,
   * percentage margin crop, clarity sharpening, and enhancement filter onto a canvas.
   */
  async function renderToCanvas(canvas, rawDataUrl, options = {}) {
    const {
      filter = 'original',
      rotation = 0,
      quad = null,
      crop = { top: 0, bottom: 0, left: 0, right: 0 },
      maxDim = 1600,
      skipSharpen = false
    } = options;

    const img = await loadImage(rawDataUrl);
    const rot = ((rotation % 360) + 360) % 360;
    const swapped = rot === 90 || rot === 270;

    // 1. Rotate AND pre-scale down to maxDim before pixel warping/filtering (huge mobile speedup!)
    const rawRotW = swapped ? img.height : img.width;
    const rawRotH = swapped ? img.width : img.height;
    const preScale = Math.min(1, maxDim / Math.max(rawRotW, rawRotH));
    const rotW = Math.max(1, Math.round(rawRotW * preScale));
    const rotH = Math.max(1, Math.round(rawRotH * preScale));
    const rotCanvas = document.createElement('canvas');
    rotCanvas.width = rotW;
    rotCanvas.height = rotH;
    const rctx = rotCanvas.getContext('2d');
    rctx.imageSmoothingEnabled = true;
    rctx.imageSmoothingQuality = skipSharpen ? 'medium' : 'high';
    rctx.translate(rotW / 2, rotH / 2);
    rctx.rotate((rot * Math.PI) / 180);
    rctx.drawImage(img, -img.width * preScale / 2, -img.height * preScale / 2, img.width * preScale, img.height * preScale);

    // 2. Optional perspective quad warp (skip when already ~full frame)
    let workingCanvas = rotCanvas;
    if (Array.isArray(quad) && quad.length === 4 && !isNearlyFullFrame(quad) && isValidQuad(quad, 0.08, 1.0)) {
      const ordered = orderQuad(quad);
      if (ordered) {
        workingCanvas = warpPerspective(rotCanvas, ordered, maxDim);
      }
    }

    const ww = workingCanvas.width;
    const wh = workingCanvas.height;

    // 3. Apply percentage crop
    const sx = Math.round(ww * ((crop.left || 0) / 100));
    const sy = Math.round(wh * ((crop.top || 0) / 100));
    const sw = Math.max(20, Math.round(ww * (1 - ((crop.left || 0) + (crop.right || 0)) / 100)));
    const sh = Math.max(20, Math.round(wh * (1 - ((crop.top || 0) + (crop.bottom || 0)) / 100)));

    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));

    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = skipSharpen ? 'medium' : 'high';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, dw, dh);
    ctx.drawImage(workingCanvas, sx, sy, sw, sh, 0, 0, dw, dh);

    // 4. Apply LUT filter & optional clarity sharpening
    applyFilterToContext(ctx, dw, dh, filter, skipSharpen);
    return canvas;
  }

  function canvasToThumbDataUrl(srcCanvas, maxDim = 420, quality = 0.72) {
    const sw = srcCanvas.width || 1;
    const sh = srcCanvas.height || 1;
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const tw = Math.max(1, Math.round(sw * scale));
    const th = Math.max(1, Math.round(sh * scale));
    const tCanvas = document.createElement('canvas');
    tCanvas.width = tw;
    tCanvas.height = th;
    const tctx = tCanvas.getContext('2d');
    tctx.fillStyle = '#FFFFFF';
    tctx.fillRect(0, 0, tw, th);
    tctx.drawImage(srcCanvas, 0, 0, tw, th);
    return tCanvas.toDataURL('image/jpeg', quality);
  }

  async function makeThumbnail(srcDataUrl, maxDim = 420, quality = 0.72) {
    if (!srcDataUrl) return '';
    const img = await loadImage(srcDataUrl);
    const iw = img.naturalWidth || img.width || 1;
    const ih = img.naturalHeight || img.height || 1;
    const scale = Math.min(1, maxDim / Math.max(iw, ih));
    const tw = Math.max(1, Math.round(iw * scale));
    const th = Math.max(1, Math.round(ih * scale));
    const canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, tw, th);
    ctx.drawImage(img, 0, 0, tw, th);
    return canvas.toDataURL('image/jpeg', quality);
  }

  async function processPage(rawDataUrl, options = {}, quality = 0.86) {
    const canvas = document.createElement('canvas');
    await renderToCanvas(canvas, rawDataUrl, options);
    return canvas.toDataURL('image/jpeg', quality);
  }

  async function processPageWithThumb(rawDataUrl, options = {}, quality = 0.86) {
    const canvas = document.createElement('canvas');
    await renderToCanvas(canvas, rawDataUrl, options);
    return {
      displayDataUrl: canvas.toDataURL('image/jpeg', quality),
      thumbDataUrl: canvasToThumbDataUrl(canvas, 420, 0.72)
    };
  }

  global.ImageProcessor = {
    loadImage,
    fileToDataUrl,
    blobToDataUrl,
    urlToDataUrl,
    captureVideoFrame,
    detectDocumentQuad,
    orderQuad,
    rotateQuad,
    isValidQuad,
    renderToCanvas,
    canvasToThumbDataUrl,
    makeThumbnail,
    processPage,
    processPageWithThumb
  };
})(window);

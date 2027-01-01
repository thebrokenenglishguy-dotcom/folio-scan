/**
 * FolioScan Book & Spread Model
 *
 * Uses explicit flat slot indices for Book Mode:
 *   slot 0 -> Spread 1, LEFT
 *   slot 1 -> Spread 1, RIGHT
 *   slot 2 -> Spread 2, LEFT
 *   slot 3 -> Spread 2, RIGHT
 *   ...
 * When coverOnRight is true, slot 0 is reserved as the closed front-cover verso,
 * so Page 1 starts on Spread 1 RIGHT (slot 1), just like a real printed book.
 */
(function (global) {
  'use strict';

  function createBlankPage(label) {
    return {
      id: 'pg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
      type: 'blank',
      note: label || 'Blank page',
      filter: 'original',
      rotation: 0,
      crop: { top: 0, bottom: 0, left: 0, right: 0 },
      rawDataUrl: '',
      displayDataUrl: '',
      createdAt: Date.now()
    };
  }

  /**
   * Normalizes a pages array into a dense slot array matching book layout rules.
   * Note: `null` slots represent empty open slots (ready to capture/upload).
   * `page.type === 'blank'` represents an intentional blank printed page.
   */
  function normalizeSlots(pages, coverOnRight) {
    const out = Array.isArray(pages) ? pages.slice() : [];
    // Trim trailing null placeholders so book doesn't grow empty spreads endlessly
    while (out.length > 0 && out[out.length - 1] === null) {
      out.pop();
    }
    if (coverOnRight && out.length > 0 && out[0] !== null) {
      out.unshift(null);
    }
    return out;
  }

  function compactPagesOnly(pages) {
    return (pages || []).filter((p) => p !== null);
  }

  function getSpreadMeta(slotIndex) {
    return {
      spreadNumber: Math.floor(slotIndex / 2) + 1,
      side: slotIndex % 2 === 0 ? 'left' : 'right',
      slotIndex
    };
  }

  function getPageNumberMap(pages) {
    // 1-based printed page index counting actual pages (including intentional blanks, skipping null slots)
    const map = new Map();
    let num = 1;
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      if (p) {
        map.set(p.id, num++);
      }
    }
    return map;
  }

  function buildSpreads(pages, coverOnRight) {
    const list = Array.isArray(pages) ? pages : [];
    const spreads = [];
    const minLen = coverOnRight ? Math.max(2, list.length) : Math.max(2, list.length);
    const totalSpreads = Math.ceil(minLen / 2);

    for (let s = 0; s < totalSpreads; s++) {
      const leftIdx = s * 2;
      const rightIdx = leftIdx + 1;
      spreads.push({
        spreadNumber: s + 1,
        leftIndex: leftIdx,
        rightIndex: rightIdx,
        isCoverSpacer: coverOnRight && s === 0,
        left: list[leftIdx] || null,
        right: list[rightIdx] || null
      });
    }
    return spreads;
  }

  /**
   * Ensures a page array can hold index `idx`, padding with `null`.
   */
  function ensureLength(arr, idx) {
    while (arr.length <= idx) arr.push(null);
  }

  function findIndexById(pages, id) {
    return pages.findIndex((p) => p && p.id === id);
  }

  function trimTrailingNulls(arr) {
    while (arr.length > 0 && arr[arr.length - 1] === null) {
      arr.pop();
    }
    return arr;
  }

  /**
   * Inserts a new page into an exact slot index (Book Mode) or appends it (Single Mode).
   */
  function insertAtSlot(pages, newPage, slotIndex, coverOnRight) {
    const next = Array.isArray(pages) ? pages.slice() : [];
    if (slotIndex === null || slotIndex === undefined || slotIndex < 0) {
      // Find first empty slot after cover spacer if in book mode
      if (coverOnRight && next.length === 0) {
        next.push(null, newPage);
        return next;
      }
      const start = coverOnRight ? 1 : 0;
      let target = -1;
      for (let i = start; i < next.length; i++) {
        if (next[i] === null) {
          target = i;
          break;
        }
      }
      if (target >= 0) {
        next[target] = newPage;
      } else {
        next.push(newPage);
      }
      return trimTrailingNulls(next);
    }

    ensureLength(next, slotIndex);
    if (!next[slotIndex]) {
      next[slotIndex] = newPage;
    } else {
      // Shift from slotIndex onward by 1 so existing page is preserved
      next.splice(slotIndex, 0, newPage);
    }
    return trimTrailingNulls(next);
  }

  /**
   * Swaps two slots directly (works for pages or empty slots).
   */
  function swapSlots(pages, idxA, idxB) {
    const next = Array.isArray(pages) ? pages.slice() : [];
    if (idxA === idxB || idxA < 0 || idxB < 0) return next;
    ensureLength(next, Math.max(idxA, idxB));
    const tmp = next[idxA];
    next[idxA] = next[idxB];
    next[idxB] = tmp;
    return trimTrailingNulls(next);
  }

  function swapById(pages, idA, idB) {
    const a = findIndexById(pages, idA);
    const b = findIndexById(pages, idB);
    if (a < 0 || b < 0) return pages.slice();
    return swapSlots(pages, a, b);
  }

  /**
   * Moves `sourceId` directly onto the LEFT or RIGHT facing side of `targetId`!
   * Guarantees that after this call, `source` and `target` sit side-by-side
   * on the SAME spread in the requested order:
   *   side === 'left'  => [ source | target ]
   *   side === 'right' => [ target | source ]
   */
  function placeRelative(pages, sourceId, targetId, side, coverOnRight) {
    if (side === 'swap') {
      return swapById(pages, sourceId, targetId);
    }

    const work = Array.isArray(pages) ? pages.slice() : [];
    const srcIdx = findIndexById(work, sourceId);
    if (srcIdx < 0 || sourceId === targetId) return work;

    const sourcePage = work[srcIdx];
    work.splice(srcIdx, 1);

    // Preserve cover spacer at index 0 if coverOnRight is enabled
    if (coverOnRight && srcIdx === 0) {
      work.unshift(null);
    }

    // Re-find target after removing source
    const tgtIdx = findIndexById(work, targetId);
    if (tgtIdx < 0) {
      work.push(sourcePage);
      return trimTrailingNulls(work);
    }

    const targetPage = work[tgtIdx];
    work.splice(tgtIdx, 1);

    // Decide which spread hosts the facing pair [L, R]
    const pairLeftPage = side === 'left' ? sourcePage : targetPage;
    const pairRightPage = side === 'left' ? targetPage : sourcePage;

    // Pick spread starting at an even index (never split cover spacer if coverOnRight)
    let desiredSpreadStart = Math.floor(tgtIdx / 2) * 2;
    if (coverOnRight && desiredSpreadStart === 0) {
      desiredSpreadStart = 2;
    }

    // Pad with nulls so desiredSpreadStart exists
    ensureLength(work, desiredSpreadStart - 1);
    // Insert the pair together at the even boundary so they ALWAYS face each other
    work.splice(desiredSpreadStart, 0, pairLeftPage, pairRightPage);

    return trimTrailingNulls(work);
  }

  /**
   * Moves `sourceId` directly into a chosen Spread # (1-based) and Side ('left'|'right').
   * Swaps cleanly with whatever occupies that slot so other spreads stay intact.
   */
  function moveToSpreadSlot(pages, sourceId, spreadNumber, side) {
    const srcIdx = findIndexById(pages, sourceId);
    if (srcIdx < 0) return pages.slice();
    const targetIdx = (spreadNumber - 1) * 2 + (side === 'right' ? 1 : 0);
    return swapSlots(pages, srcIdx, targetIdx);
  }

  function setBlankAtSlot(pages, slotIndex, label) {
    const next = Array.isArray(pages) ? pages.slice() : [];
    ensureLength(next, slotIndex);
    next[slotIndex] = createBlankPage(label || 'White page');
    return trimTrailingNulls(next);
  }

  function removeSpread(pages, leftIndex) {
    const next = Array.isArray(pages) ? pages.slice() : [];
    if (leftIndex < 0 || leftIndex >= next.length) return trimTrailingNulls(next);
    next.splice(leftIndex, 2);
    return trimTrailingNulls(next);
  }

  function removePageById(pages, id, mode) {
    const idx = findIndexById(pages, id);
    if (idx < 0) return pages.slice();
    const next = pages.slice();
    if (mode === 'book') {
      // Leave slot empty (null) so later left/right spreads don't abruptly flip sides!
      // Trailing nulls are trimmed automatically, removing trailing empty spreads.
      next[idx] = null;
      return trimTrailingNulls(next);
    }
    next.splice(idx, 1);
    return trimTrailingNulls(next);
  }

  function moveSinglePage(pages, id, delta) {
    const compact = compactPagesOnly(pages);
    const idx = compact.findIndex((p) => p.id === id);
    const dest = idx + delta;
    if (idx < 0 || dest < 0 || dest >= compact.length) return compact;
    const tmp = compact[idx];
    compact[idx] = compact[dest];
    compact[dest] = tmp;
    return compact;
  }

  function toggleCoverOnRight(pages, enable) {
    const next = Array.isArray(pages) ? pages.slice() : [];
    if (enable) {
      if (next.length > 0 && next[0] !== null) {
        next.unshift(null);
      }
    } else {
      if (next.length > 0 && next[0] === null) {
        next.shift();
      }
    }
    return trimTrailingNulls(next);
  }

  function insertBlankRelative(pages, targetId, position, coverOnRight) {
    const next = Array.isArray(pages) ? pages.slice() : [];
    const idx = findIndexById(next, targetId);
    if (idx < 0) return next;
    const blank = createBlankPage('Blank slot');
    const insertIdx = position === 'before' ? idx : idx + 1;
    if (coverOnRight && insertIdx === 0) {
      next.splice(1, 0, blank);
    } else {
      next.splice(insertIdx, 0, blank);
    }
    return trimTrailingNulls(next);
  }

  function addBlankSpread(pages, coverOnRight) {
    const next = Array.isArray(pages) ? pages.slice() : [];
    // Ensure even boundary for a fresh spread
    if (coverOnRight && next.length === 0) next.push(null);
    if (next.length % 2 === 1) next.push(null);
    next.push(createBlankPage('Blank slot'), createBlankPage('Blank slot'));
    return next;
  }

  function reorderSingle(pages, sourceId, targetId, placement) {
    const compact = compactPagesOnly(pages);
    const srcIdx = compact.findIndex((p) => p.id === sourceId);
    const tgtIdx = compact.findIndex((p) => p.id === targetId);
    if (srcIdx < 0 || tgtIdx < 0 || srcIdx === tgtIdx) return compact;

    if (placement === 'swap') {
      const tmp = compact[srcIdx];
      compact[srcIdx] = compact[tgtIdx];
      compact[tgtIdx] = tmp;
      return compact;
    }

    const [moved] = compact.splice(srcIdx, 1);
    let newTgtIdx = compact.findIndex((p) => p.id === targetId);
    if (placement === 'right') newTgtIdx += 1;
    compact.splice(Math.max(0, newTgtIdx), 0, moved);
    return compact;
  }

  /**
   * Moves `sourceId` before or after `targetId`, shifting every page in between by 1.
   * Example: [1..10], move 10 'before' 5 => [1,2,3,4,10,5,6,7,8,9] in one single operation!
   * Preserves `coverOnRight` slot 0 spacer when enabled.
   */
  function insertAndShiftById(pages, sourceId, targetId, position, coverOnRight) {
    const pos = position === 'after' ? 'after' : 'before';
    const compact = compactPagesOnly(pages);
    const srcIdx = compact.findIndex((p) => p.id === sourceId);
    const tgtIdx = compact.findIndex((p) => p.id === targetId);
    if (srcIdx < 0 || tgtIdx < 0 || srcIdx === tgtIdx) {
      return Array.isArray(pages) ? pages.slice() : [];
    }

    const [moved] = compact.splice(srcIdx, 1);
    let insertIdx = compact.findIndex((p) => p.id === targetId);
    if (pos === 'after') insertIdx += 1;
    compact.splice(Math.max(0, insertIdx), 0, moved);

    if (coverOnRight && compact.length > 0) {
      // Preserve whether slot 0 originally had an intentional page (e.g. edited Inside Cover)
      const hadCoverContent = Array.isArray(pages) && pages[0] !== null && pages[0] !== undefined;
      if (!hadCoverContent) {
        compact.unshift(null);
      }
    }
    return trimTrailingNulls(compact);
  }

  /**
   * Moves `sourceId` directly to a 1-based position `#position1Based`, shifting subsequent
   * pages forward automatically so you never have to rearrange pages 5..10 one by one.
   */
  function moveToPositionShift(pages, sourceId, position1Based, coverOnRight) {
    const compact = compactPagesOnly(pages);
    const srcIdx = compact.findIndex((p) => p.id === sourceId);
    if (srcIdx < 0) return Array.isArray(pages) ? pages.slice() : [];

    const maxPos = compact.length;
    const clampedPos = Math.max(1, Math.min(maxPos, Math.round(Number(position1Based) || 1)));
    const destIdx = clampedPos - 1;
    if (destIdx === srcIdx) return Array.isArray(pages) ? pages.slice() : [];

    const [moved] = compact.splice(srcIdx, 1);
    compact.splice(destIdx, 0, moved);

    if (coverOnRight && compact.length > 0) {
      const hadCoverContent = Array.isArray(pages) && pages[0] !== null && pages[0] !== undefined;
      if (!hadCoverContent) {
        compact.unshift(null);
      }
    }
    return trimTrailingNulls(compact);
  }

  /**
   * Moves `sourceId` into exact Book Mode slot `targetSlotIndex` and shifts existing
   * pages from that slot onward forward by 1 (making room without losing/overwriting any page).
   */
  function insertAtSlotShift(pages, sourceId, targetSlotIndex, coverOnRight) {
    const work = Array.isArray(pages) ? pages.slice() : [];
    const srcIdx = findIndexById(work, sourceId);
    if (srcIdx < 0) return work;

    const minSlot = coverOnRight && work[0] === null ? 1 : 0;
    const desired = Math.max(minSlot, Math.round(Number(targetSlotIndex) || 0));

    const [moved] = work.splice(srcIdx, 1);
    if (coverOnRight && srcIdx === 0) {
      work.unshift(null);
    }

    ensureLength(work, desired - 1);
    if (desired < work.length && work[desired] === null) {
      work[desired] = moved;
    } else {
      work.splice(desired, 0, moved);
    }
    return trimTrailingNulls(work);
  }

  /**
   * Inserts a white blank page at `slotIndex`, shifting later pages forward by 1.
   */
  function insertBlankAtSlotShift(pages, slotIndex, coverOnRight, label) {
    const next = Array.isArray(pages) ? pages.slice() : [];
    const minSlot = coverOnRight && (next.length === 0 || next[0] === null) ? 1 : 0;
    const idx = Math.max(minSlot, Math.round(Number(slotIndex) || 0));
    ensureLength(next, idx - 1);
    next.splice(idx, 0, createBlankPage(label || 'White page'));
    return trimTrailingNulls(next);
  }

  function describeNextCaptureSlot(pages, coverOnRight, overrideSlotIndex) {
    if (typeof overrideSlotIndex === 'number' && overrideSlotIndex >= 0) {
      return getSpreadMeta(overrideSlotIndex);
    }
    // Always append strictly after the last page when no explicit slot was tapped,
    // so consecutive captures/imports stay in exact serial order and never jump
    // back into an earlier deleted gap.
    const list = Array.isArray(pages) ? pages : [];
    const start = coverOnRight ? 1 : 0;
    return getSpreadMeta(Math.max(start, list.length));
  }

  global.BookModel = {
    createBlankPage,
    normalizeSlots,
    compactPagesOnly,
    getSpreadMeta,
    getPageNumberMap,
    buildSpreads,
    insertAtSlot,
    swapSlots,
    swapById,
    placeRelative,
    moveToSpreadSlot,
    insertAndShiftById,
    moveToPositionShift,
    insertAtSlotShift,
    insertBlankAtSlotShift,
    setBlankAtSlot,
    removeSpread,
    removePageById,
    moveSinglePage,
    toggleCoverOnRight,
    insertBlankRelative,
    addBlankSpread,
    reorderSingle,
    describeNextCaptureSlot
  };
})(window);

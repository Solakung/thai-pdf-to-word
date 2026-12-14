/**
 * PDF Page Layout & Table Detection Engine
 *
 * Detects two categories of tables and merges them in visual reading order
 * with headings and body paragraphs:
 *  1. Ruled Tables: Built from vector horizontal/vertical line segments
 *     extracted from PDF graphics operators (supports colSpan/rowSpan).
 *     Hardened against form checkboxes, short underlines, and empty sliver columns.
 *  2. Borderless Tables: Built from whitespace-aligned multi-column text lines
 *     when consistent column gutters appear across consecutive rows.
 *     Hardened against OCR scatter and form fill-in lines.
 *
 * Coordinate system: All inputs use normalized top-down page coordinates
 * where `y = 0` is top of page and `y` increases downward.
 */

import { fixThaiText, createEmptyFixStats, mergeFixStats } from './thai-fixer.js';

const COMBINING_START_RE = /^[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\uF701-\uF71A\uF884-\uF89C]/;

/**
 * Cluster 1D numeric coordinates within a tolerance and return sorted cluster centers.
 */
function clusterCoords(values, tolerance = 4) {
  if (!values.length) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const clusters = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const lastCluster = clusters[clusters.length - 1];
    const mean = lastCluster.reduce((s, v) => s + v, 0) / lastCluster.length;
    if (Math.abs(cur - mean) <= tolerance) {
      lastCluster.push(cur);
    } else {
      clusters.push([cur]);
    }
  }
  return clusters.map((c) => c.reduce((s, v) => s + v, 0) / c.length);
}

/**
 * Collapse grid boundary coordinates that are closer than `minSpacing` (e.g., double borders
 * or checkbox edges inside a form frame) so sliver ghost columns are never formed.
 */
function collapseCloseCoords(sortedCoords, minSpacing) {
  if (sortedCoords.length < 2) return sortedCoords;
  const result = [sortedCoords[0]];
  for (let i = 1; i < sortedCoords.length; i++) {
    if (sortedCoords[i] - result[result.length - 1] < minSpacing) {
      result[result.length - 1] = (result[result.length - 1] + sortedCoords[i]) * 0.5;
    } else {
      result.push(sortedCoords[i]);
    }
  }
  return result;
}

/**
 * Merge collinear overlapping or nearly touching line segments.
 */
function mergeSegments(segments, axisTolerance = 3.5, gapTolerance = 5) {
  if (!segments.length) return [];
  const sorted = [...segments].sort((a, b) => a.pos - b.pos || a.start - b.start);
  const groups = [];

  for (const seg of sorted) {
    let group = groups.find((g) => Math.abs(g.pos - seg.pos) <= axisTolerance);
    if (!group) {
      group = { pos: seg.pos, items: [] };
      groups.push(group);
    }
    group.items.push(seg);
    group.pos = group.items.reduce((s, it) => s + it.pos, 0) / group.items.length;
  }

  const merged = [];
  for (const g of groups) {
    const items = g.items.sort((a, b) => a.start - b.start);
    let cur = { pos: g.pos, start: items[0].start, end: items[0].end };
    for (let i = 1; i < items.length; i++) {
      if (items[i].start <= cur.end + gapTolerance) {
        cur.end = Math.max(cur.end, items[i].end);
      } else {
        merged.push(cur);
        cur = { pos: g.pos, start: items[i].start, end: items[i].end };
      }
    }
    merged.push(cur);
  }
  return merged;
}

/**
 * Assemble raw text items into visual lines with smart Thai glyph spacing.
 * Each item: `{ str, x, y, width, height, fontSize, isBold, isItalic }`
 */
export function groupItemsIntoLines(items) {
  const valid = (items || []).filter((it) => it && typeof it.str === 'string' && it.str.length > 0);
  if (!valid.length) return [];

  const sorted = [...valid].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];

  for (const item of sorted) {
    const fontSize = Math.max(6, item.fontSize || item.height || 12);
    const yTol = Math.max(4, fontSize * 0.52);

    let bestLine = null;
    let bestDist = Infinity;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 8); i--) {
      const dist = Math.abs(lines[i].y - item.y);
      if (dist <= yTol && dist < bestDist) {
        bestDist = dist;
        bestLine = lines[i];
      }
    }

    if (bestLine) {
      bestLine.items.push(item);
      if (!COMBINING_START_RE.test(item.str) && !item.isFillBlank) {
        const count = bestLine.items.length;
        bestLine.y = (bestLine.y * (count - 1) + item.y) / count;
      }
      bestLine.minY = Math.min(bestLine.minY, item.y - fontSize);
      bestLine.maxY = Math.max(bestLine.maxY, item.y + fontSize * 0.25);
    } else {
      lines.push({
        y: item.y,
        minY: item.y - fontSize,
        maxY: item.y + fontSize * 0.25,
        items: [item],
      });
    }
  }

  return lines
    .sort((a, b) => a.y - b.y)
    .map((line) => {
      line.items.sort((a, b) => a.x - b.x);
      const first = line.items[0];
      const last = line.items[line.items.length - 1];
      const avgFontSize =
        line.items.reduce((s, it) => s + (it.fontSize || it.height || 12), 0) / line.items.length;
      const boldChars = line.items.reduce((s, it) => s + (it.isBold ? it.str.length : 0), 0);
      const totalChars = line.items.reduce((s, it) => s + it.str.length, 0) || 1;

      return {
        y: line.y,
        minY: line.minY,
        maxY: line.maxY,
        xStart: first.x,
        xEnd: last.x + (last.width || 0),
        fontSize: avgFontSize,
        isBold: boldChars / totalChars >= 0.65,
        hasFillBlank: line.items.some((it) => it.isFillBlank),
        items: line.items,
        text: joinLineItems(line.items),
      };
    });
}

/**
 * Join horizontally sorted text items on a single line, inserting spaces only when
 * the visual gap genuinely represents whitespace (never between Thai combining marks).
 */
export function joinLineItems(items) {
  if (!items || !items.length) return '';
  let result = '';
  let prevEnd = null;
  let prevFontSize = 12;

  for (const item of items) {
    const str = item.str;
    if (!str) continue;

    if (prevEnd !== null) {
      const gap = item.x - prevEnd;
      const fontSize = Math.max(6, item.fontSize || prevFontSize || 12);
      const isCombining = COMBINING_START_RE.test(str);
      const prevEndsSpace = /\s$/.test(result);
      const curStartsSpace = /^\s/.test(str);

      const spaceThreshold = Math.max(2.2, fontSize * 0.24);
      if (!isCombining && !prevEndsSpace && !curStartsSpace && gap > spaceThreshold) {
        result += ' ';
      }
    }

    result += str;
    const width = item.width && item.width > 0 ? item.width : 0;
    if (width > 0 || !COMBINING_START_RE.test(str)) {
      prevEnd = Math.max(prevEnd ?? -Infinity, item.x + width);
    }
    prevFontSize = item.fontSize || prevFontSize;
  }

  return result.replace(/[ \t]{2,}/g, ' ').trim();
}

/**
 * Prune completely empty columns from a simple unmerged table so empty ghost columns
 * don't clutter the Word output.
 */
function pruneEmptyTableColumns(rows, colRatios) {
  if (!rows.length) return { rows, colRatios };
  const hasMerged = rows.some((r) => r.some((c) => (c.colSpan || 1) > 1 || (c.rowSpan || 1) > 1));
  if (hasMerged) return { rows, colRatios };

  const numCols = rows[0].length;
  if (numCols <= 2 || rows.some((r) => r.length !== numCols)) {
    return { rows, colRatios };
  }

  const keepIdx = [];
  for (let c = 0; c < numCols; c++) {
    const hasContent = rows.some((r) => (r[c]?.text || '').trim().length > 0);
    if (hasContent) keepIdx.push(c);
  }

  if (keepIdx.length === numCols || keepIdx.length < 2) {
    return { rows, colRatios };
  }

  const prunedRows = rows.map((r) => keepIdx.map((c) => r[c]));
  const prunedRatios = Array.isArray(colRatios)
    ? keepIdx.map((c) => colRatios[c] || 0.1)
    : colRatios;
  return { rows: prunedRows, colRatios: prunedRatios };
}

/**
 * Detect ruled table grids from extracted PDF vector lines.
 * Hardened to ignore small form checkboxes, short underlines, and sparse page-frame boxes.
 */
export function detectRuledTables(vectorLines, textItems, thaiFixOptions = {}) {
  // Ignore tiny checkbox/underline strokes (< 42pt horizontal or < 22pt vertical)
  const hMerged = mergeSegments(vectorLines?.hLines || [], 3.5, 6).filter((s) => s.end - s.start >= 42);
  const vMerged = mergeSegments(vectorLines?.vLines || [], 3.5, 6).filter((s) => s.end - s.start >= 22);

  if (hMerged.length < 2 || vMerged.length < 2) {
    return { tables: [], consumedItemIds: new Set(), stats: createEmptyFixStats() };
  }

  const tol = 6;
  const intersects = (h, v) =>
    v.pos >= h.start - tol &&
    v.pos <= h.end + tol &&
    h.pos >= v.start - tol &&
    h.pos <= v.end + tol;

  const hVisited = new Array(hMerged.length).fill(false);
  const vVisited = new Array(vMerged.length).fill(false);
  const components = [];

  for (let hi = 0; hi < hMerged.length; hi++) {
    if (hVisited[hi]) continue;
    const compH = [];
    const compV = [];
    const queue = [{ type: 'h', idx: hi }];
    hVisited[hi] = true;

    while (queue.length) {
      const node = queue.shift();
      if (node.type === 'h') {
        const h = hMerged[node.idx];
        compH.push(h);
        for (let vi = 0; vi < vMerged.length; vi++) {
          if (!vVisited[vi] && intersects(h, vMerged[vi])) {
            vVisited[vi] = true;
            queue.push({ type: 'v', idx: vi });
          }
        }
      } else {
        const v = vMerged[node.idx];
        compV.push(v);
        for (let hj = 0; hj < hMerged.length; hj++) {
          if (!hVisited[hj] && intersects(hMerged[hj], v)) {
            hVisited[hj] = true;
            queue.push({ type: 'h', idx: hj });
          }
        }
      }
    }

    if (compH.length >= 2 && compV.length >= 2) {
      components.push({ hLines: compH, vLines: compV });
    }
  }

  const tables = [];
  const consumedItemIds = new Set();
  const totalStats = createEmptyFixStats();

  for (const comp of components) {
    const rowYs = collapseCloseCoords(clusterCoords(comp.hLines.map((h) => h.pos), 4), 12);
    const colXs = collapseCloseCoords(clusterCoords(comp.vLines.map((v) => v.pos), 4), 20);

    // Require at least 2 rows x 2 cols (3 lines each) or 2x3 / 3x2
    if (rowYs.length < 3 || colXs.length < 3) {
      if (!(rowYs.length >= 2 && colXs.length >= 3) && !(rowYs.length >= 3 && colXs.length >= 2)) {
        continue;
      }
    }

    const minX = colXs[0];
    const maxX = colXs[colXs.length - 1];
    const minY = rowYs[0];
    const maxY = rowYs[rowYs.length - 1];

    if (maxX - minX < 60 || maxY - minY < 24) continue;

    const pad = 4;
    const gridItems = [];
    for (let idx = 0; idx < textItems.length; idx++) {
      if (consumedItemIds.has(idx)) continue;
      const it = textItems[idx];
      const cx = it.x + (it.width || 0) * 0.5;
      const cy = it.y - (it.fontSize || 12) * 0.35;
      if (cx >= minX - pad && cx <= maxX + pad && cy >= minY - pad && cy <= maxY + pad) {
        gridItems.push({ idx, item: it, cx, cy });
      }
    }

    if (gridItems.length === 0) continue;

    const numRows = rowYs.length - 1;
    const numCols = colXs.length - 1;

    const hasVerticalWall = (r, cLineIdx) => {
      const x = colXs[cLineIdx];
      const yTop = rowYs[r];
      const yBot = rowYs[r + 1];
      const segHeight = yBot - yTop;
      return comp.vLines.some(
        (v) =>
          Math.abs(v.pos - x) <= 6 &&
          Math.min(v.end, yBot) - Math.max(v.start, yTop) >= segHeight * 0.55
      );
    };

    const hasHorizontalWall = (rLineIdx, c) => {
      const y = rowYs[rLineIdx];
      const xLeft = colXs[c];
      const xRight = colXs[c + 1];
      const segWidth = xRight - xLeft;
      return comp.hLines.some(
        (h) =>
          Math.abs(h.pos - y) <= 6 &&
          Math.min(h.end, xRight) - Math.max(h.start, xLeft) >= segWidth * 0.55
      );
    };

    const occupied = Array.from({ length: numRows }, () => Array(numCols).fill(false));
    const tableRows = [];
    const candidateConsumed = [];
    const candidateStats = createEmptyFixStats();

    for (let r = 0; r < numRows; r++) {
      const rowCells = [];
      for (let c = 0; c < numCols; c++) {
        if (occupied[r][c]) continue;

        let colSpan = 1;
        while (c + colSpan < numCols && !occupied[r][c + colSpan] && !hasVerticalWall(r, c + colSpan)) {
          colSpan++;
        }

        let rowSpan = 1;
        while (r + rowSpan < numRows) {
          let openBelow = true;
          for (let k = 0; k < colSpan; k++) {
            if (occupied[r + rowSpan][c + k] || hasHorizontalWall(r + rowSpan, c + k)) {
              openBelow = false;
              break;
            }
          }
          if (!openBelow) break;
          rowSpan++;
        }

        for (let rr = r; rr < r + rowSpan; rr++) {
          for (let cc = c; cc < c + colSpan; cc++) {
            occupied[rr][cc] = true;
          }
        }

        const cellMinX = colXs[c];
        const cellMaxX = colXs[c + colSpan];
        const cellMinY = rowYs[r];
        const cellMaxY = rowYs[r + rowSpan];

        const cellItems = [];
        for (const gi of gridItems) {
          if (
            gi.cx >= cellMinX - 2 &&
            gi.cx <= cellMaxX + 2 &&
            gi.cy >= cellMinY - 2 &&
            gi.cy <= cellMaxY + 2
          ) {
            cellItems.push(gi.item);
            candidateConsumed.push(gi.idx);
          }
        }

        const cellLines = groupItemsIntoLines(cellItems);
        const rawCellText = cellLines.map((l) => l.text).join('\n');
        const fixed = fixThaiText(rawCellText, thaiFixOptions);
        mergeFixStats(candidateStats, fixed.stats);

        const boldCount = cellLines.filter((l) => l.isBold).length;
        const isBold = cellLines.length > 0 && boldCount / cellLines.length >= 0.6;

        let align = 'left';
        if (cellLines.length > 0) {
          const avgLeftGap = cellLines.reduce((s, l) => s + (l.xStart - cellMinX), 0) / cellLines.length;
          const avgRightGap = cellLines.reduce((s, l) => s + (cellMaxX - l.xEnd), 0) / cellLines.length;
          if (avgLeftGap > 10 && Math.abs(avgLeftGap - avgRightGap) < 12) {
            align = 'center';
          } else if (avgLeftGap > 20 && avgRightGap < 12 && /^[\d,.\-%฿]+$/.test(fixed.text.trim())) {
            align = 'right';
          }
        }

        rowCells.push({
          text: fixed.text,
          rawText: rawCellText,
          colSpan,
          rowSpan,
          isHeader: r === 0,
          bold: isBold,
          align,
        });
      }
      tableRows.push(rowCells);
    }

    const nonEmptyRows = tableRows.filter((row) => row.some((c) => c.text.trim().length > 0));
    if (nonEmptyRows.length < 2) continue;

    // Validate table quality: reject sparse form frames / checkbox clusters
    let totalCells = 0;
    let filledCells = 0;
    for (const row of nonEmptyRows) {
      for (const cell of row) {
        totalCells++;
        if (cell.text.trim().length > 0) filledCells++;
      }
    }
    const fillDensity = totalCells > 0 ? filledCells / totalCells : 0;
    if (filledCells < 4) continue;
    if (numCols >= 5 && fillDensity < 0.35) continue;
    if (numCols >= 3 && fillDensity < 0.25) continue;

    const totalWidth = maxX - minX || 1;
    const rawRatios = [];
    for (let c = 0; c < numCols; c++) {
      rawRatios.push((colXs[c + 1] - colXs[c]) / totalWidth);
    }

    const { rows: finalRows, colRatios } = pruneEmptyTableColumns(nonEmptyRows, rawRatios);

    // Commit consumed items & stats only after table passes validation
    for (const idx of candidateConsumed) consumedItemIds.add(idx);
    mergeFixStats(totalStats, candidateStats);

    tables.push({
      type: 'table',
      source: 'ruled',
      yTop: minY,
      yBottom: maxY,
      colRatios,
      hasHeader: true,
      rows: finalRows,
    });
  }

  return { tables, consumedItemIds, stats: totalStats };
}

/**
 * Split a line's items into column segments separated by wide horizontal gaps.
 */
function splitLineIntoSegments(line, isOcr = false) {
  const items = line.items;
  if (!items.length) return [];

  const gapThreshold = isOcr
    ? Math.max(26, line.fontSize * 2.3)
    : Math.max(18, line.fontSize * 1.75);

  const segments = [];
  let curItems = [items[0]];
  let curEnd = items[0].x + (items[0].width || 0);

  for (let i = 1; i < items.length; i++) {
    const it = items[i];
    const gap = it.x - curEnd;
    if (gap >= gapThreshold) {
      segments.push({
        xStart: curItems[0].x,
        xEnd: curEnd,
        items: curItems,
        text: joinLineItems(curItems),
      });
      curItems = [it];
      curEnd = it.x + (it.width || 0);
    } else {
      curItems.push(it);
      curEnd = Math.max(curEnd, it.x + (it.width || 0));
    }
  }

  segments.push({
    xStart: curItems[0].x,
    xEnd: curEnd,
    items: curItems,
    text: joinLineItems(curItems),
  });

  return segments.filter((s) => s.text.trim().length > 0);
}

/**
 * Detect borderless tables from whitespace-aligned consecutive lines and assemble
 * all remaining lines into headings and paragraphs.
 */
export function buildPageBlocks(textItems, vectorLines, options = {}) {
  const {
    pageWidth = 595,
    detectTables = true,
    isOcr = false,
    thaiFixOptions = {},
  } = options;

  const totalStats = createEmptyFixStats();
  let ruledTables = [];
  let consumedIds = new Set();

  if (detectTables && vectorLines) {
    const ruled = detectRuledTables(vectorLines, textItems, thaiFixOptions);
    ruledTables = ruled.tables;
    consumedIds = ruled.consumedItemIds;
    mergeFixStats(totalStats, ruled.stats);
  }

  const remainingItems = textItems.filter((_, idx) => !consumedIds.has(idx));
  const lines = groupItemsIntoLines(remainingItems);

  const fontSizes = lines.map((l) => l.fontSize).sort((a, b) => a - b);
  const medianFontSize = fontSizes.length
    ? fontSizes[Math.floor(fontSizes.length / 2)]
    : 12;

  const blocks = [...ruledTables];

  let i = 0;
  while (i < lines.length) {
    if (detectTables) {
      const runLines = [];
      let j = i;
      while (j < lines.length) {
        // Form fill-in lines (`……`) are form paragraphs, not borderless data tables
        if (lines[j].hasFillBlank) break;

        const segs = splitLineIntoSegments(lines[j], isOcr);
        if (segs.length >= 2) {
          if (
            runLines.length > 0 &&
            lines[j].y - runLines[runLines.length - 1].line.y > lines[j].fontSize * 3.2
          ) {
            break;
          }
          runLines.push({ line: lines[j], segs });
          j++;
        } else {
          break;
        }
      }

      const maxCols = runLines.reduce((m, r) => Math.max(m, r.segs.length), 0);
      const minRowsNeeded = isOcr ? 3 : 2;
      const qualifies =
        (runLines.length >= 3 && maxCols >= 2) ||
        (!isOcr && runLines.length >= minRowsNeeded && maxCols >= 3);

      if (qualifies) {
        const colAnchors = clusterCoords(
          runLines.flatMap((r) => r.segs.map((s) => s.xStart)),
          isOcr ? 36 : 28
        );

        const maxAllowedCols = isOcr ? 6 : 10;
        if (colAnchors.length >= 2 && colAnchors.length <= maxAllowedCols) {
          const candidateStats = createEmptyFixStats();
          const tableRows = runLines.map((r, rIdx) => {
            const cells = Array.from({ length: colAnchors.length }, () => ({
              parts: [],
              rawParts: [],
              isHeader: rIdx === 0,
              bold: r.line.isBold,
            }));

            for (const seg of r.segs) {
              let bestCol = 0;
              let bestDist = Infinity;
              for (let c = 0; c < colAnchors.length; c++) {
                const dist = Math.abs(seg.xStart - colAnchors[c]);
                if (dist < bestDist) {
                  bestDist = dist;
                  bestCol = c;
                }
              }
              const fixed = fixThaiText(seg.text, thaiFixOptions);
              mergeFixStats(candidateStats, fixed.stats);
              cells[bestCol].parts.push(fixed.text);
              cells[bestCol].rawParts.push(seg.text);
            }

            return cells.map((cell) => ({
              text: cell.parts.join(' ').trim(),
              rawText: cell.rawParts.join(' ').trim(),
              colSpan: 1,
              rowSpan: 1,
              isHeader: cell.isHeader,
              bold: cell.bold,
              align: /^[\d,.\-%฿]+$/.test(cell.parts.join('').trim()) ? 'right' : 'left',
            }));
          });

          // Density check: reject sparse OCR scatter masquerading as a table
          let totalSlots = 0;
          let filledSlots = 0;
          for (const row of tableRows) {
            for (const c of row) {
              totalSlots++;
              if (c.text.length > 0) filledSlots++;
            }
          }
          const fillRatio = totalSlots > 0 ? filledSlots / totalSlots : 0;
          const minFillRatio = isOcr ? 0.62 : 0.48;

          if (fillRatio >= minFillRatio) {
            mergeFixStats(totalStats, candidateStats);
            const minX = Math.min(...runLines.map((r) => r.line.xStart));
            const maxX = Math.max(...runLines.map((r) => r.line.xEnd));
            const span = Math.max(100, maxX - minX);
            const colRatios = colAnchors.map((anchor, idx) => {
              const next = idx < colAnchors.length - 1 ? colAnchors[idx + 1] : maxX;
              return Math.max(0.08, (next - anchor) / span);
            });

            const { rows: prunedRows, colRatios: prunedRatios } = pruneEmptyTableColumns(tableRows, colRatios);

            blocks.push({
              type: 'table',
              source: 'borderless',
              yTop: runLines[0].line.minY,
              yBottom: runLines[runLines.length - 1].line.maxY,
              colRatios: prunedRatios,
              hasHeader: true,
              rows: prunedRows,
            });

            i = j;
            continue;
          }
        }
      }
    }

    const line = lines[i];
    const fixedFirst = fixThaiText(line.text, thaiFixOptions);
    mergeFixStats(totalStats, fixedFirst.stats);

    const isCentered =
      line.xStart > pageWidth * 0.14 &&
      Math.abs((line.xStart + line.xEnd) / 2 - pageWidth / 2) < pageWidth * 0.08 &&
      (line.xEnd - line.xStart) < pageWidth * 0.78;

    const isRightAligned =
      line.xStart > pageWidth * 0.55 &&
      pageWidth - line.xEnd < pageWidth * 0.18;

    const align = isCentered ? 'center' : isRightAligned ? 'right' : 'left';

    const sizeRatio = line.fontSize / (medianFontSize || 12);
    const isShortLine = fixedFirst.text.length <= 120 && !line.hasFillBlank;
    const isHeading = isShortLine && (sizeRatio >= 1.28 || (sizeRatio >= 1.12 && line.isBold));

    if (isHeading) {
      const level = sizeRatio >= 1.55 ? 1 : sizeRatio >= 1.28 ? 2 : 3;
      blocks.push({
        type: 'heading',
        level,
        yTop: line.minY,
        yBottom: line.maxY,
        text: fixedFirst.text,
        rawText: line.text,
        align,
        bold: true,
      });
      i++;
      continue;
    }

    // Merge consecutive wrapped paragraph lines (do not merge distinct form fill-in lines)
    const paraLines = [{ raw: line.text, fixed: fixedFirst.text, line }];
    let k = i + 1;
    while (k < lines.length && !line.hasFillBlank) {
      const prev = paraLines[paraLines.length - 1].line;
      const next = lines[k];

      if (next.hasFillBlank) break;
      if (detectTables && splitLineIntoSegments(next, isOcr).length >= 2) break;
      const vGap = next.y - prev.y;
      if (vGap > prev.fontSize * 1.95) break;
      if (next.fontSize / (medianFontSize || 12) >= 1.22) break;

      const fixedNext = fixThaiText(next.text, thaiFixOptions);
      const startsList = /^([•●◦▪☐☑□■\-–—]|\d+[.)]|[ก-ฮ][.)]|ข้อ\s*\d+|ส่วนที่\s*\d+)/.test(fixedNext.text);
      const isIndentedNewPara = next.xStart - prev.xStart > prev.fontSize * 1.8;
      const prevLooksShort = prev.xEnd < pageWidth * 0.62 && align === 'left';

      if (startsList || isIndentedNewPara || prevLooksShort || align !== 'left') {
        break;
      }

      mergeFixStats(totalStats, fixedNext.stats);
      paraLines.push({ raw: next.text, fixed: fixedNext.text, line: next });
      k++;
    }

    let joinedFixed = paraLines[0].fixed;
    let joinedRaw = paraLines[0].raw;
    for (let m = 1; m < paraLines.length; m++) {
      const prevTxt = joinedFixed;
      const nextTxt = paraLines[m].fixed;
      const endsThai = /[\u0E01-\u0E5B]$/.test(prevTxt);
      const startsThai = /^[\u0E01-\u0E5B]/.test(nextTxt);
      const glue = endsThai && startsThai ? '' : ' ';
      joinedFixed += glue + nextTxt;
      joinedRaw += glue + paraLines[m].raw;
    }

    blocks.push({
      type: 'paragraph',
      yTop: paraLines[0].line.minY,
      yBottom: paraLines[paraLines.length - 1].line.maxY,
      text: joinedFixed,
      rawText: joinedRaw,
      align,
      bold: paraLines.every((p) => p.line.isBold),
    });

    i = k;
  }

  blocks.sort((a, b) => a.yTop - b.yTop);

  return { blocks, stats: totalStats };
}

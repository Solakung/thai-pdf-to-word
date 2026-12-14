/**
 * PDF Page Layout & Table Detection Engine
 *
 * Detects two categories of tables and merges them in visual reading order
 * with headings and body paragraphs:
 *  1. Ruled Tables: Built from vector horizontal/vertical line segments
 *     extracted from PDF graphics operators (supports colSpan/rowSpan).
 *  2. Borderless Tables: Built from whitespace-aligned multi-column text lines
 *     when consistent column gutters appear across consecutive rows.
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

  // Sort primarily by top-down Y, then left-to-right X
  const sorted = [...valid].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];

  for (const item of sorted) {
    const fontSize = Math.max(6, item.fontSize || item.height || 12);
    const yTol = Math.max(3.5, fontSize * 0.48);

    // Find closest existing line on roughly the same baseline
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
      // Keep baseline anchored to non-combining glyphs where possible
      if (!COMBINING_START_RE.test(item.str)) {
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

  // Sort items within each line left-to-right and compute line metrics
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

      // Thai characters are tightly packed; require a meaningful gap (~0.24em) to insert a space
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
 * Detect ruled table grids from extracted PDF vector lines.
 * `vectorLines`: `{ hLines: [{ pos: y, start: x1, end: x2 }], vLines: [{ pos: x, start: y1, end: y2 }] }`
 */
export function detectRuledTables(vectorLines, textItems, thaiFixOptions = {}) {
  const hMerged = mergeSegments(vectorLines?.hLines || [], 3.5, 6).filter((s) => s.end - s.start >= 30);
  const vMerged = mergeSegments(vectorLines?.vLines || [], 3.5, 6).filter((s) => s.end - s.start >= 16);

  if (hMerged.length < 2 || vMerged.length < 2) {
    return { tables: [], consumedItemIds: new Set(), stats: createEmptyFixStats() };
  }

  // Build bipartite adjacency between intersecting horizontal & vertical lines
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
    const rowYs = clusterCoords(comp.hLines.map((h) => h.pos), 4);
    const colXs = clusterCoords(comp.vLines.map((v) => v.pos), 4);

    if (rowYs.length < 3 || colXs.length < 3) {
      // Need at least 2 rows x 2 cols (3 grid lines each) to avoid single boxed callouts
      if (!(rowYs.length >= 2 && colXs.length >= 3) && !(rowYs.length >= 3 && colXs.length >= 2)) {
        continue;
      }
    }

    const minX = colXs[0];
    const maxX = colXs[colXs.length - 1];
    const minY = rowYs[0];
    const maxY = rowYs[rowYs.length - 1];

    if (maxX - minX < 50 || maxY - minY < 20) continue;

    // Collect all text items falling inside the grid bounding box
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

    // Helper: check if an internal vertical divider exists between col c and c+1 on row r
    const hasVerticalWall = (r, cLineIdx) => {
      const x = colXs[cLineIdx];
      const yTop = rowYs[r];
      const yBot = rowYs[r + 1];
      const segHeight = yBot - yTop;
      return comp.vLines.some(
        (v) =>
          Math.abs(v.pos - x) <= 5 &&
          Math.min(v.end, yBot) - Math.max(v.start, yTop) >= segHeight * 0.55
      );
    };

    // Helper: check if an internal horizontal divider exists between row r and r+1 on col c
    const hasHorizontalWall = (rLineIdx, c) => {
      const y = rowYs[rLineIdx];
      const xLeft = colXs[c];
      const xRight = colXs[c + 1];
      const segWidth = xRight - xLeft;
      return comp.hLines.some(
        (h) =>
          Math.abs(h.pos - y) <= 5 &&
          Math.min(h.end, xRight) - Math.max(h.start, xLeft) >= segWidth * 0.55
      );
    };

    const occupied = Array.from({ length: numRows }, () => Array(numCols).fill(false));
    const tableRows = [];

    for (let r = 0; r < numRows; r++) {
      const rowCells = [];
      for (let c = 0; c < numCols; c++) {
        if (occupied[r][c]) continue;

        // Expand colSpan if no internal vertical border
        let colSpan = 1;
        while (c + colSpan < numCols && !occupied[r][c + colSpan] && !hasVerticalWall(r, c + colSpan)) {
          colSpan++;
        }

        // Expand rowSpan if no internal horizontal border across full colSpan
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
            consumedItemIds.add(gi.idx);
          }
        }

        const cellLines = groupItemsIntoLines(cellItems);
        const rawCellText = cellLines.map((l) => l.text).join('\n');
        const fixed = fixThaiText(rawCellText, thaiFixOptions);
        mergeFixStats(totalStats, fixed.stats);

        const boldCount = cellLines.filter((l) => l.isBold).length;
        const isBold = cellLines.length > 0 && boldCount / cellLines.length >= 0.6;

        // Estimate alignment inside cell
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

    // Filter out completely empty ghost rows
    const nonEmptyRows = tableRows.filter((row) => row.some((c) => c.text.trim().length > 0));
    if (nonEmptyRows.length < 2) continue;

    const totalWidth = maxX - minX || 1;
    const colRatios = [];
    for (let c = 0; c < numCols; c++) {
      colRatios.push((colXs[c + 1] - colXs[c]) / totalWidth);
    }

    tables.push({
      type: 'table',
      source: 'ruled',
      yTop: minY,
      yBottom: maxY,
      colRatios,
      hasHeader: true,
      rows: nonEmptyRows,
    });
  }

  return { tables, consumedItemIds, stats: totalStats };
}

/**
 * Split a line's items into column segments separated by wide horizontal gaps.
 */
function splitLineIntoSegments(line) {
  const items = line.items;
  if (!items.length) return [];

  const gapThreshold = Math.max(18, line.fontSize * 1.75);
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

  // Compute median body font size for heading detection
  const fontSizes = lines.map((l) => l.fontSize).sort((a, b) => a - b);
  const medianFontSize = fontSizes.length
    ? fontSizes[Math.floor(fontSizes.length / 2)]
    : 12;

  const blocks = [...ruledTables];

  // Scan remaining lines for borderless tables (contiguous runs of multi-segment aligned lines)
  let i = 0;
  while (i < lines.length) {
    if (detectTables) {
      const runLines = [];
      let j = i;
      while (j < lines.length) {
        const segs = splitLineIntoSegments(lines[j]);
        if (segs.length >= 2) {
          // Ensure vertical spacing stays consistent with a table row
          if (
            runLines.length > 0 &&
            lines[j].y - runLines[runLines.length - 1].line.y > lines[j].fontSize * 3.4
          ) {
            break;
          }
          runLines.push({ line: lines[j], segs });
          j++;
        } else {
          break;
        }
      }

      // Require >= 3 aligned rows (or >= 2 rows with >= 3 columns) to confirm borderless table
      const maxCols = runLines.reduce((m, r) => Math.max(m, r.segs.length), 0);
      if ((runLines.length >= 3 && maxCols >= 2) || (runLines.length >= 2 && maxCols >= 3)) {
        const colAnchors = clusterCoords(
          runLines.flatMap((r) => r.segs.map((s) => s.xStart)),
          28
        );

        if (colAnchors.length >= 2 && colAnchors.length <= 10) {
          const tableRows = runLines.map((r, rIdx) => {
            const cells = Array.from({ length: colAnchors.length }, () => ({
              parts: [],
              rawParts: [],
              isHeader: rIdx === 0,
              bold: r.line.isBold,
            }));

            for (const seg of r.segs) {
              // Map segment to nearest column anchor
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
              mergeFixStats(totalStats, fixed.stats);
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

          // Estimate column ratios from anchors
          const minX = Math.min(...runLines.map((r) => r.line.xStart));
          const maxX = Math.max(...runLines.map((r) => r.line.xEnd));
          const span = Math.max(100, maxX - minX);
          const colRatios = colAnchors.map((anchor, idx) => {
            const next = idx < colAnchors.length - 1 ? colAnchors[idx + 1] : maxX;
            return Math.max(0.08, (next - anchor) / span);
          });

          blocks.push({
            type: 'table',
            source: 'borderless',
            yTop: runLines[0].line.minY,
            yBottom: runLines[runLines.length - 1].line.maxY,
            colRatios,
            hasHeader: true,
            rows: tableRows,
          });

          i = j;
          continue;
        }
      }
    }

    // Not a table: classify as heading or merge consecutive body lines into a paragraph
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
    const isShortLine = fixedFirst.text.length <= 120;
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

    // Merge consecutive wrapped paragraph lines that share similar font size & small vertical gap
    const paraLines = [{ raw: line.text, fixed: fixedFirst.text, line }];
    let k = i + 1;
    while (k < lines.length) {
      const prev = paraLines[paraLines.length - 1].line;
      const next = lines[k];

      // Stop if next line looks like a table row, heading, bullet/numbered item, or big vertical gap
      if (detectTables && splitLineIntoSegments(next).length >= 2) break;
      const vGap = next.y - prev.y;
      if (vGap > prev.fontSize * 1.95) break;
      if (next.fontSize / (medianFontSize || 12) >= 1.22) break;

      const fixedNext = fixThaiText(next.text, thaiFixOptions);
      const startsList = /^([•●◦▪\-–—]|\d+[.)]|[ก-ฮ][.)]|ข้อ\s*\d+|ส่วนที่\s*\d+)/.test(fixedNext.text);
      const isIndentedNewPara = next.xStart - prev.xStart > prev.fontSize * 1.8;
      const prevLooksShort = prev.xEnd < pageWidth * 0.62 && align === 'left';

      if (startsList || isIndentedNewPara || prevLooksShort || align !== 'left') {
        break;
      }

      mergeFixStats(totalStats, fixedNext.stats);
      paraLines.push({ raw: next.text, fixed: fixedNext.text, line: next });
      k++;
    }

    // Join wrapped lines: Thai text wraps without spaces unless English/digits meet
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

  // Sort all blocks (ruled tables, borderless tables, headings, paragraphs) in visual top-to-bottom order
  blocks.sort((a, b) => a.yTop - b.yTop);

  return { blocks, stats: totalStats };
}

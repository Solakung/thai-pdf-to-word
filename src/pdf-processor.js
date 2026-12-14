/**
 * PDF Processing Orchestrator (PDF.js v4 ESM)
 *
 * Extracts:
 *  - Text items with accurate top-down coordinates, font size, bold/italic hints
 *  - Vector horizontal/vertical line segments from the PDF graphics operator list
 *  - Automatic scanned-page detection with seamless fallback to browser Thai OCR
 */

import {
  assessTextQuality,
  createEmptyFixStats,
  mergeFixStats,
} from './thai-fixer.js';
import { buildPageBlocks } from './table-detector.js';
import { recognizePageCanvas } from './ocr-engine.js';

const PDFJS_VERSION = '4.10.38';
const PDFJS_CDN_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}`;
const PDFJS_MODULE_URL = `${PDFJS_CDN_BASE}/build/pdf.min.mjs`;
const PDFJS_WORKER_URL = `${PDFJS_CDN_BASE}/build/pdf.worker.min.mjs`;
const PDFJS_CMAP_URL = `${PDFJS_CDN_BASE}/cmaps/`;
const PDFJS_STD_FONTS_URL = `${PDFJS_CDN_BASE}/standard_fonts/`;

let pdfjsPromise = null;

export async function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(PDFJS_MODULE_URL).then((pdfjsLib) => {
      pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      return pdfjsLib;
    }).catch((err) => {
      pdfjsPromise = null;
      throw new Error(`โหลด PDF.js ไม่สำเร็จ: ${err.message}`);
    });
  }
  return pdfjsPromise;
}

/**
 * Parse a user page-range expression like "1-3, 5, 8-10" into sorted unique 1-based page numbers.
 */
export function parsePageRange(rangeText, totalPages) {
  if (!rangeText || !rangeText.trim()) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = new Set();
  const tokens = rangeText.split(/[,;\s]+/).filter(Boolean);

  for (const token of tokens) {
    const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      let start = parseInt(rangeMatch[1], 10);
      let end = parseInt(rangeMatch[2], 10);
      if (start > end) [start, end] = [end, start];
      for (let p = Math.max(1, start); p <= Math.min(totalPages, end); p++) {
        pages.add(p);
      }
    } else if (/^\d+$/.test(token)) {
      const p = parseInt(token, 10);
      if (p >= 1 && p <= totalPages) {
        pages.add(p);
      }
    }
  }

  const list = [...pages].sort((a, b) => a - b);
  return list.length > 0 ? list : Array.from({ length: totalPages }, (_, i) => i + 1);
}

/**
 * Multiply two 2D affine matrices `[a, b, c, d, e, f]`.
 */
function multiplyMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m, x, y) {
  return [
    m[0] * x + m[2] * y + m[4],
    m[1] * x + m[3] * y + m[5],
  ];
}

/**
 * Extract horizontal & vertical ruled lines from a PDF page's graphics operator list.
 * Returned coordinates are in top-down viewport space (matching text items).
 */
export async function extractVectorLines(page, viewport, OPS) {
  const hLines = [];
  const vLines = [];

  try {
    const opList = await page.getOperatorList();
    const fnArray = opList.fnArray;
    const argsArray = opList.argsArray;

    let ctm = [...viewport.transform];
    const stack = [];
    let pendingSegments = [];
    let curX = 0;
    let curY = 0;
    let startX = 0;
    let startY = 0;

    const pushSegment = (x1, y1, x2, y2) => {
      const [tx1, ty1] = applyMatrix(ctm, x1, y1);
      const [tx2, ty2] = applyMatrix(ctm, x2, y2);
      pendingSegments.push({ x1: tx1, y1: ty1, x2: tx2, y2: ty2 });
    };

    const pushRect = (x, y, w, h) => {
      const [x1, y1] = applyMatrix(ctm, x, y);
      const [x2, y2] = applyMatrix(ctm, x + w, y);
      const [x3, y3] = applyMatrix(ctm, x + w, y + h);
      const [x4, y4] = applyMatrix(ctm, x, y + h);

      // Thin filled rectangles are very frequently used as table borders in Word/Chrome PDFs!
      const widthAbs = Math.hypot(x2 - x1, y2 - y1);
      const heightAbs = Math.hypot(x4 - x1, y4 - y1);

      if (heightAbs <= 4 && widthAbs >= 18) {
        const yMid = (y1 + y4) / 2;
        pendingSegments.push({ x1: Math.min(x1, x2), y1: yMid, x2: Math.max(x1, x2), y2: yMid });
      } else if (widthAbs <= 4 && heightAbs >= 12) {
        const xMid = (x1 + x2) / 2;
        pendingSegments.push({ x1: xMid, y1: Math.min(y1, y4), x2: xMid, y2: Math.max(y1, y4) });
      } else {
        // Normal rectangle -> 4 border segments
        pendingSegments.push({ x1, y1, x2, y2 });
        pendingSegments.push({ x1: x2, y1: y2, x2: x3, y2: y3 });
        pendingSegments.push({ x1: x3, y1: y3, x2: x4, y2: y4 });
        pendingSegments.push({ x1: x4, y1: y4, x2: x1, y2: y1 });
      }
    };

    const commitPending = () => {
      for (const seg of pendingSegments) {
        const dx = Math.abs(seg.x2 - seg.x1);
        const dy = Math.abs(seg.y2 - seg.y1);
        if (dy <= 2 && dx >= 16) {
          hLines.push({
            pos: (seg.y1 + seg.y2) / 2,
            start: Math.min(seg.x1, seg.x2),
            end: Math.max(seg.x1, seg.x2),
          });
        } else if (dx <= 2 && dy >= 12) {
          vLines.push({
            pos: (seg.x1 + seg.x2) / 2,
            start: Math.min(seg.y1, seg.y2),
            end: Math.max(seg.y1, seg.y2),
          });
        }
      }
      pendingSegments = [];
    };

    const processPathOps = (ops, args) => {
      let argIdx = 0;
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        if (op === OPS.moveTo) {
          curX = args[argIdx++];
          curY = args[argIdx++];
          startX = curX;
          startY = curY;
        } else if (op === OPS.lineTo) {
          const nx = args[argIdx++];
          const ny = args[argIdx++];
          pushSegment(curX, curY, nx, ny);
          curX = nx;
          curY = ny;
        } else if (op === OPS.curveTo) {
          argIdx += 4;
          curX = args[argIdx++];
          curY = args[argIdx++];
        } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
          argIdx += 2;
          curX = args[argIdx++];
          curY = args[argIdx++];
        } else if (op === OPS.closePath) {
          if (curX !== startX || curY !== startY) {
            pushSegment(curX, curY, startX, startY);
          }
          curX = startX;
          curY = startY;
        } else if (op === OPS.rectangle) {
          const rx = args[argIdx++];
          const ry = args[argIdx++];
          const rw = args[argIdx++];
          const rh = args[argIdx++];
          pushRect(rx, ry, rw, rh);
        }
      }
    };

    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i];
      const args = argsArray[i];

      if (fn === OPS.save) {
        stack.push([...ctm]);
      } else if (fn === OPS.restore) {
        if (stack.length) ctm = stack.pop();
      } else if (fn === OPS.transform) {
        ctm = multiplyMatrix(ctm, args);
      } else if (fn === OPS.constructPath) {
        processPathOps(args[0], args[1]);
      } else if (fn === OPS.moveTo) {
        curX = args[0];
        curY = args[1];
        startX = curX;
        startY = curY;
      } else if (fn === OPS.lineTo) {
        pushSegment(curX, curY, args[0], args[1]);
        curX = args[0];
        curY = args[1];
      } else if (fn === OPS.rectangle) {
        pushRect(args[0], args[1], args[2], args[3]);
      } else if (
        fn === OPS.stroke ||
        fn === OPS.closeStroke ||
        fn === OPS.fill ||
        fn === OPS.eoFill ||
        fn === OPS.fillStroke ||
        fn === OPS.eoFillStroke ||
        fn === OPS.closeFillStroke ||
        fn === OPS.closeEOFillStroke
      ) {
        commitPending();
      } else if (fn === OPS.endPath) {
        pendingSegments = [];
      }
    }
  } catch (err) {
    console.warn('Vector line extraction skipped for page:', err);
  }

  return { hLines, vLines };
}

/**
 * Extract normalized top-down text items from PDF.js `page.getTextContent()`.
 */
async function extractTextItems(page, viewport) {
  const textContent = await page.getTextContent({
    includeMarkedContent: false,
  });
  const styles = textContent.styles || {};
  const items = [];

  for (const raw of textContent.items) {
    if (!raw || typeof raw.str !== 'string' || raw.str.length === 0) continue;

    // Transform PDF text matrix into viewport top-down coordinates
    const tx = multiplyMatrix(viewport.transform, raw.transform);
    const fontSize = Math.max(6, Math.hypot(tx[2], tx[3]) || Math.abs(raw.height) || 12);
    const x = tx[4];
    const y = tx[5];
    const width = Math.max(0, (raw.width || 0) * viewport.scale);

    const fontStyle = styles[raw.fontName] || {};
    const fontDesc = `${raw.fontName || ''} ${fontStyle.fontFamily || ''}`.toLowerCase();
    const isBold = /bold|black|heavy|demi|semibold/.test(fontDesc);
    const isItalic = /italic|oblique/.test(fontDesc);

    items.push({
      str: raw.str,
      x,
      y,
      width,
      height: fontSize,
      fontSize,
      fontName: raw.fontName || '',
      isBold,
      isItalic,
    });
  }

  return items;
}

/**
 * Render a PDF page onto an offscreen canvas at the requested scale.
 */
async function renderPageToCanvas(page, scale = 2.5) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;
  return { canvas, viewport };
}

/**
 * Convert a PDF binary (ArrayBuffer or Uint8Array) into structured pages ready for
 * preview and .docx export.
 *
 * @param {ArrayBuffer|Uint8Array} pdfData
 * @param {object} options
 * @param {'auto'|'text'|'ocr'} [options.mode='auto']
 * @param {string} [options.ocrLang='tha+eng']
 * @param {number} [options.ocrScale=2.5]
 * @param {boolean} [options.enhanceOcrImage=true]
 * @param {boolean} [options.detectTables=true]
 * @param {string} [options.pageRange='']
 * @param {object} [options.thaiFixOptions]
 * @param {AbortSignal} [options.signal]
 * @param {function} [options.onProgress]
 */
export async function processPdfDocument(pdfData, options = {}) {
  const {
    mode = 'auto',
    ocrLang = 'tha+eng',
    ocrModel = 'best',
    ocrScale = 3.0,
    enhanceOcrImage = true,
    cleanFormLines = true,
    detectTables = true,
    pageRange = '',
    thaiFixOptions = {},
    signal,
    onProgress,
  } = options;

  const emitProgress = (payload) => {
    if (onProgress) onProgress(payload);
  };

  emitProgress({ phase: 'loading', percent: 3, message: 'กำลังโหลด PDF.js และเปิดเอกสาร...' });

  const pdfjsLib = await loadPdfJs();
  const dataCopy = pdfData instanceof Uint8Array ? new Uint8Array(pdfData) : new Uint8Array(pdfData);

  const loadingTask = pdfjsLib.getDocument({
    data: dataCopy,
    cMapUrl: PDFJS_CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_STD_FONTS_URL,
    useSystemFonts: true,
  });

  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;
  const targetPages = parsePageRange(pageRange, totalPages);

  const convertedPages = [];
  const totalStats = createEmptyFixStats();
  let totalTables = 0;
  let ocrPageCount = 0;

  for (let idx = 0; idx < targetPages.length; idx++) {
    if (signal?.aborted) {
      throw new DOMException('ยกเลิกการแปลงไฟล์แล้ว', 'AbortError');
    }

    const pageNum = targetPages[idx];
    const basePct = 8 + Math.round((idx / targetPages.length) * 84);
    emitProgress({
      phase: 'extracting',
      pageNum,
      currentIndex: idx + 1,
      totalTargetPages: targetPages.length,
      percent: basePct,
      message: `กำลังวิเคราะห์หน้า ${pageNum} จาก ${totalPages}...`,
    });

    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });

    const [textItems, vectorLines] = await Promise.all([
      mode === 'ocr' ? Promise.resolve([]) : extractTextItems(page, viewport),
      detectTables ? extractVectorLines(page, viewport, pdfjsLib.OPS) : Promise.resolve({ hLines: [], vLines: [] }),
    ]);

    const rawTextPreview = textItems.map((it) => it.str).join('');
    const quality = assessTextQuality(rawTextPreview);
    const shouldUseOcr = mode === 'ocr' || (mode === 'auto' && quality.needsOcr);

    let finalItems = textItems;
    let method = 'text';
    let ocrConfidence = null;
    let methodNote = quality.reason;

    if (shouldUseOcr) {
      method = 'ocr';
      ocrPageCount++;
      methodNote = mode === 'ocr' ? 'บังคับใช้ Thai OCR' : `สลับเป็น Thai OCR อัตโนมัติ (${quality.reason})`;

      emitProgress({
        phase: 'ocr-render',
        pageNum,
        currentIndex: idx + 1,
        totalTargetPages: targetPages.length,
        percent: basePct + 2,
        message: `หน้า ${pageNum}: กำลังเรนเดอร์ภาพความละเอียดสูง (${ocrScale}x) และทำความสะอาดเส้นแบบฟอร์ม...`,
      });

      const { canvas } = await renderPageToCanvas(page, ocrScale);

      const ocrResult = await recognizePageCanvas(canvas, {
        lang: ocrLang,
        model: ocrModel,
        scale: ocrScale,
        enhanceImage: enhanceOcrImage,
        cleanFormLines,
        onProgress: (info) => {
          const ocrSubPct = Math.round((info.progress || 0) * (80 / targetPages.length));
          const modelLabel = ocrModel === 'fast' ? 'Fast' : 'Best';
          const label =
            info.status === 'recognizing text'
              ? `หน้า ${pageNum}: กำลังอ่านอักษรไทย (Thai OCR ${modelLabel}) ${Math.round((info.progress || 0) * 100)}%`
              : `หน้า ${pageNum}: กำลังโหลดโมเดล Thai OCR (${modelLabel}: ${info.status})...`;
          emitProgress({
            phase: 'ocr',
            pageNum,
            currentIndex: idx + 1,
            totalTargetPages: targetPages.length,
            percent: Math.min(95, basePct + ocrSubPct),
            message: label,
          });
        },
      });

      finalItems = ocrResult.items;
      ocrConfidence = ocrResult.confidence;
    }

    const pageFixOptions = {
      ...thaiFixOptions,
      ocrMode: method === 'ocr',
    };

    const { blocks, stats } = buildPageBlocks(finalItems, vectorLines, {
      pageWidth: viewport.width,
      detectTables,
      isOcr: method === 'ocr',
      thaiFixOptions: pageFixOptions,
    });

    mergeFixStats(totalStats, stats);
    const pageTables = blocks.filter((b) => b.type === 'table').length;
    totalTables += pageTables;

    convertedPages.push({
      pageNumber: pageNum,
      width: viewport.width,
      height: viewport.height,
      method,
      methodNote,
      ocrConfidence,
      blocks,
      stats,
      tableCount: pageTables,
    });
  }

  emitProgress({
    phase: 'done',
    percent: 100,
    message: `แปลงเสร็จสมบูรณ์ ${convertedPages.length} หน้า`,
  });

  return {
    totalPdfPages: totalPages,
    pages: convertedPages,
    stats: totalStats,
    totalTables,
    ocrPageCount,
  };
}

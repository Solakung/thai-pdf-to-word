/**
 * Client-side Thai OCR Engine powered by Tesseract.js v5 (WASM + Web Worker).
 *
 * Key accuracy improvements for real-world Thai documents & registration forms:
 *  1. Uses `tessdata_best` (4.0.0_best) by default for vastly superior Thai vowel/tone accuracy
 *     (with optional `4.0.0_fast` toggle for speed).
 *  2. Erases long solid horizontal/vertical table borders & underlines on the OCR canvas
 *     (preserving intersecting character strokes) so borders aren't misread as `|`, `111`, `=`.
 *  3. Detects and erases dotted fill-in lines (`.............`) via connected-component analysis
 *     (strictly preserving Thai combining marks above/below consonants) so Tesseract stops
 *     hallucinating long digit/Thai-digit soup like `2020620600...` or `๐ต๖๐๐๐๐๓...`, and
 *     injects clean `…………` fill-in placeholders at the exact coordinates.
 *  4. Filters low-confidence border/logo/symbol OCR noise before layout reconstruction.
 */

const TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

export const OCR_MODEL_PATHS = Object.freeze({
  best: 'https://tessdata.projectnaptha.com/4.0.0_best',
  fast: 'https://tessdata.projectnaptha.com/4.0.0_fast',
});

let tesseractLoadPromise = null;
let cachedWorker = null;
let cachedWorkerKey = null;

function loadTesseractScript() {
  if (typeof window !== 'undefined' && window.Tesseract) {
    return Promise.resolve(window.Tesseract);
  }
  if (tesseractLoadPromise) return tesseractLoadPromise;

  tesseractLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TESSERACT_CDN;
    script.async = true;
    script.onload = () => {
      if (window.Tesseract) {
        resolve(window.Tesseract);
      } else {
        reject(new Error('ไม่สามารถโหลด Tesseract.js ได้'));
      }
    };
    script.onerror = () => {
      tesseractLoadPromise = null;
      reject(new Error('ดาวน์โหลด Tesseract.js จาก CDN ไม่สำเร็จ กรุณาตรวจสอบการเชื่อมต่ออินเทอร์เน็ต'));
    };
    document.head.appendChild(script);
  });

  return tesseractLoadPromise;
}

/**
 * Erase thin solid horizontal and vertical lines (table borders, underlines, frames)
 * from a grayscale pixel buffer without cutting through touching letter strokes.
 */
function eraseSolidRuleLines(gray, w, h, scale = 3.0) {
  const darkThresh = 178;
  const minHRun = Math.max(36, Math.round(scale * 22));
  const minVRun = Math.max(36, Math.round(scale * 20));
  const maxThickness = Math.max(4, Math.round(scale * 2.2));

  // Mark pixels belonging to thin horizontal/vertical rules and track their endpoints
  const eraseMask = new Uint8Array(w * h);
  const hSegs = [];
  const vSegs = [];

  // 1. Horizontal lines
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let x = 0;
    while (x < w) {
      if (gray[rowOff + x] < darkThresh) {
        const start = x;
        let gap = 0;
        while (x < w) {
          if (gray[rowOff + x] < darkThresh) {
            gap = 0;
          } else {
            gap++;
            if (gap > 2) break;
          }
          x++;
        }
        const end = x - gap;
        if (end - start >= minHRun) {
          hSegs.push({ y, start, end });
          for (let rx = start; rx < end; rx++) {
            let up = 0;
            while (y - up - 1 >= 0 && up <= maxThickness && gray[(y - up - 1) * w + rx] < darkThresh) {
              up++;
            }
            let down = 0;
            while (y + down + 1 < h && down <= maxThickness && gray[(y + down + 1) * w + rx] < darkThresh) {
              down++;
            }
            if (up + 1 + down <= maxThickness) {
              for (let yy = y - up; yy <= y + down; yy++) {
                eraseMask[yy * w + rx] = 1;
              }
            }
          }
        }
      } else {
        x++;
      }
    }
  }

  // 2. Vertical lines
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (gray[y * w + x] < darkThresh) {
        const start = y;
        let gap = 0;
        while (y < h) {
          if (gray[y * w + x] < darkThresh) {
            gap = 0;
          } else {
            gap++;
            if (gap > 2) break;
          }
          y++;
        }
        const end = y - gap;
        if (end - start >= minVRun) {
          vSegs.push({ x, start, end });
          for (let ry = start; ry < end; ry++) {
            let left = 0;
            while (x - left - 1 >= 0 && left <= maxThickness && gray[ry * w + (x - left - 1)] < darkThresh) {
              left++;
            }
            let right = 0;
            while (x + right + 1 < w && right <= maxThickness && gray[ry * w + (x + right + 1)] < darkThresh) {
              right++;
            }
            if (left + 1 + right <= maxThickness) {
              for (let xx = x - left; xx <= x + right; xx++) {
                eraseMask[ry * w + xx] = 1;
              }
            }
          }
        }
      } else {
        y++;
      }
    }
  }

  // 3. Clean small box/grid corner intersections where H and V lines meet
  const cornerPad = Math.max(4, Math.round(scale * 2));
  for (const hs of hSegs) {
    for (const vs of vSegs) {
      if (
        vs.x >= hs.start - cornerPad &&
        vs.x <= hs.end + cornerPad &&
        hs.y >= vs.start - cornerPad &&
        hs.y <= vs.end + cornerPad
      ) {
        for (let yy = Math.max(0, hs.y - cornerPad); yy <= Math.min(h - 1, hs.y + cornerPad); yy++) {
          const off = yy * w;
          for (let xx = Math.max(0, vs.x - cornerPad); xx <= Math.min(w - 1, vs.x + cornerPad); xx++) {
            eraseMask[off + xx] = 1;
          }
        }
      }
    }
  }

  for (let i = 0; i < eraseMask.length; i++) {
    if (eraseMask[i]) gray[i] = 255;
  }
}

/**
 * Detect and erase horizontal dotted/dashed fill-in lines (`.............` or `----------`)
 * commonly found on Thai registration/government forms, while preserving all Thai
 * combining vowels and tone marks (which always sit directly above/below a tall consonant).
 *
 * Returns bounding boxes of erased fill-in blanks so clean placeholders (`………`) can be restored.
 */
export function eraseDottedFillLines(gray, w, h, scale = 3.0) {
  const darkThresh = 180;
  const maxDotW = Math.max(6, Math.round(scale * 2.8));
  const maxDotH = Math.max(6, Math.round(scale * 2.6));
  const visited = new Uint8Array(w * h);
  const smallBlobs = [];

  // Flood-fill (4-connected) to find tiny dark components
  const stackX = new Int32Array(1024);
  const stackY = new Int32Array(1024);

  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const idx = rowOff + x;
      if (visited[idx] || gray[idx] >= darkThresh) continue;

      visited[idx] = 1;
      let sp = 0;
      stackX[sp] = x;
      stackY[sp] = y;
      sp++;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;
      let overflow = false;

      while (sp > 0) {
        sp--;
        const cx = stackX[sp];
        const cy = stackY[sp];
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (maxX - minX > maxDotW || maxY - minY > maxDotH || area > maxDotW * maxDotH) {
          overflow = true;
        }

        const neighbors = [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ];
        for (let n = 0; n < 4; n++) {
          const nx = neighbors[n][0];
          const ny = neighbors[n][1];
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const nIdx = ny * w + nx;
          if (!visited[nIdx] && gray[nIdx] < darkThresh) {
            visited[nIdx] = 1;
            if (sp < stackX.length) {
              stackX[sp] = nx;
              stackY[sp] = ny;
              sp++;
            } else {
              overflow = true;
            }
          }
        }
      }

      if (!overflow && area >= 2) {
        const bw = maxX - minX + 1;
        const bh = maxY - minY + 1;
        if (bw <= maxDotW && bh <= maxDotH) {
          smallBlobs.push({
            minX,
            maxX,
            minY,
            maxY,
            cx: (minX + maxX) * 0.5,
            cy: (minY + maxY) * 0.5,
            w: bw,
            h: bh,
          });
        }
      }
    }
  }

  if (smallBlobs.length < 5) return [];

  // Helper: verify a candidate dot has mostly blank space above it (i.e., NOT a Thai vowel/tone mark attached to a consonant!)
  const checkAboveOffset = Math.max(6, Math.round(scale * 3));
  const checkAboveHeight = Math.max(12, Math.round(scale * 7));
  const hasTallInkAboveOrBelow = (blob) => {
    const x0 = Math.max(0, blob.minX - 1);
    const x1 = Math.min(w - 1, blob.maxX + 1);
    let darkAbove = 0;
    const yTop = Math.max(0, blob.minY - checkAboveOffset - checkAboveHeight);
    const yBot = Math.max(0, blob.minY - checkAboveOffset);
    for (let yy = yTop; yy < yBot; yy++) {
      const off = yy * w;
      for (let xx = x0; xx <= x1; xx++) {
        if (gray[off + xx] < darkThresh) darkAbove++;
      }
    }
    const spanArea = Math.max(1, (x1 - x0 + 1) * Math.max(1, yBot - yTop));
    if (darkAbove / spanArea > 0.12) return true;

    let darkBelow = 0;
    const byTop = Math.min(h - 1, blob.maxY + checkAboveOffset);
    const byBot = Math.min(h, blob.maxY + checkAboveOffset + checkAboveHeight);
    for (let yy = byTop; yy < byBot; yy++) {
      const off = yy * w;
      for (let xx = x0; xx <= x1; xx++) {
        if (gray[off + xx] < darkThresh) darkBelow++;
      }
    }
    const belowArea = Math.max(1, (x1 - x0 + 1) * Math.max(1, byBot - byTop));
    return darkBelow / belowArea > 0.14;
  };

  const isolatedDots = smallBlobs.filter((b) => !hasTallInkAboveOrBelow(b));
  if (isolatedDots.length < 5) return [];

  // Group isolated dots into horizontal bands (within ±max(3, scale*1.5) px)
  const yTol = Math.max(3, scale * 1.5);
  isolatedDots.sort((a, b) => a.cy - b.cy || a.cx - b.cx);

  const bands = [];
  for (const dot of isolatedDots) {
    let band = null;
    for (let i = bands.length - 1; i >= Math.max(0, bands.length - 6); i--) {
      if (Math.abs(bands[i].cy - dot.cy) <= yTol) {
        band = bands[i];
        break;
      }
    }
    if (band) {
      band.dots.push(dot);
      band.cy = (band.cy * (band.dots.length - 1) + dot.cy) / band.dots.length;
    } else {
      bands.push({ cy: dot.cy, dots: [dot] });
    }
  }

  const maxGap = Math.max(12, scale * 7.5);
  const minChainLen = 5;
  const erasedRanges = [];

  for (const band of bands) {
    if (band.dots.length < minChainLen) continue;
    band.dots.sort((a, b) => a.minX - b.minX);

    let chain = [band.dots[0]];
    const flushChain = () => {
      if (chain.length >= minChainLen) {
        const x0 = chain[0].minX;
        const x1 = chain[chain.length - 1].maxX;
        const y0 = Math.min(...chain.map((d) => d.minY));
        const y1 = Math.max(...chain.map((d) => d.maxY));
        // Erase every dot in this chain with 2px padding (removes JPEG ringing halos too)
        const padPx = Math.max(2, Math.round(scale * 0.7));
        for (const d of chain) {
          for (let yy = Math.max(0, d.minY - padPx); yy <= Math.min(h - 1, d.maxY + padPx); yy++) {
            const off = yy * w;
            for (let xx = Math.max(0, d.minX - padPx); xx <= Math.min(w - 1, d.maxX + padPx); xx++) {
              gray[off + xx] = 255;
            }
          }
        }
        erasedRanges.push({ x0, y0, x1, y1, dotCount: chain.length });
      }
    };

    for (let i = 1; i < band.dots.length; i++) {
      const prev = chain[chain.length - 1];
      const cur = band.dots[i];
      const gap = cur.minX - prev.maxX;
      if (gap >= -1 && gap <= maxGap) {
        chain.push(cur);
      } else {
        flushChain();
        chain = [cur];
      }
    }
    flushChain();
  }

  return erasedRanges;
}

/**
 * Preprocess a rendered PDF page canvas for high-accuracy Thai OCR.
 * Converts to clean contrast-normalized grayscale, optionally removes solid table lines
 * and dotted fill-in blanks (`..........`) that cause severe Tesseract hallucinations.
 */
export function preprocessCanvasForThaiOcr(sourceCanvas, options = {}) {
  const {
    enhance = true,
    cleanFormLines = true,
    scale = 3.0,
  } = typeof options === 'boolean' ? { enhance: options } : options;

  if (!enhance && !cleanFormLines) {
    return { canvas: sourceCanvas, fillBlanks: [] };
  }

  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, 0, 0);

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const gray = new Uint8Array(w * h);

  for (let p = 0, i = 0; i < data.length; p++, i += 4) {
    let lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (enhance) {
      if (lum > 226) {
        lum = 255;
      } else if (lum < 42) {
        lum = 0;
      } else {
        lum = ((lum - 42) / 184) * 255;
      }
    }
    gray[p] = Math.max(0, Math.min(255, Math.round(lum)));
  }

  let fillBlanks = [];
  if (cleanFormLines) {
    eraseSolidRuleLines(gray, w, h, scale);
    fillBlanks = eraseDottedFillLines(gray, w, h, scale);
  }

  for (let p = 0, i = 0; i < data.length; p++, i += 4) {
    const v = gray[p];
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }

  ctx.putImageData(imgData, 0, 0);
  return { canvas: outCanvas, fillBlanks };
}

/**
 * Determine whether an OCR word token is likely border, logo, or dotted-line noise.
 */
export function isLikelyOcrNoise(text, confidence = 100) {
  const t = (text || '').trim();
  if (!t) return true;

  // Pure line/border punctuation artifacts
  if (/^[|_~`^=\\/\-+.,:;'"<>[\]{}()]+$/.test(t)) {
    // Keep meaningful short punctuation if very confident (e.g. '-', ':')
    if (t.length === 1 && /[-:/.()]/.test(t) && confidence >= 78) return false;
    return true;
  }

  // Very low confidence single/double char gibberish (e.g., "od", "oad", "1ว่", "๒AA")
  const hasThai = /[\u0E01-\u0E5B]/.test(t);
  if (confidence < 26) return true;
  if (!hasThai && t.length <= 3 && confidence < 58) return true;
  if (hasThai && t.length <= 2 && confidence < 45 && !/^[\u0E01-\u0E2E\u0E30-\u0E4E]{2}$/.test(t)) {
    return true;
  }

  // Long hallucinated dot-line digit/Thai-digit soup (e.g. "2020620600206060306635603586", "๐ต๖๐๐๐๐๓๐๐๐๐")
  if (t.length >= 10 && /^[0-9๐-๙oOlI|!.,ตฉจง]+$/.test(t) && confidence < 78) {
    return true;
  }

  // Repeating hallucination pattern like "แร5แร5แระแร5" or "โโโไรโร"
  if (t.length >= 8 && /(..)\1{2,}/.test(t) && confidence < 72) {
    return true;
  }

  return false;
}

async function getOcrWorker(lang, model, onProgress) {
  const Tesseract = await loadTesseractScript();
  const modelKey = model === 'fast' ? 'fast' : 'best';
  const workerKey = `${lang}::${modelKey}`;

  if (cachedWorker && cachedWorkerKey === workerKey) {
    return cachedWorker;
  }

  if (cachedWorker) {
    try {
      await cachedWorker.terminate();
    } catch {
      // Ignore cleanup errors
    }
    cachedWorker = null;
    cachedWorkerKey = null;
  }

  const langPath = OCR_MODEL_PATHS[modelKey] || OCR_MODEL_PATHS.best;
  const worker = await Tesseract.createWorker(lang, 1, {
    langPath,
    logger: (msg) => {
      if (onProgress && msg) {
        onProgress({
          status: msg.status || 'initializing',
          progress: typeof msg.progress === 'number' ? msg.progress : 0,
        });
      }
    },
  });

  await worker.setParameters({
    preserve_interword_spaces: '1',
    user_defined_dpi: '300',
    tessedit_pageseg_mode: '4',
  });

  cachedWorker = worker;
  cachedWorkerKey = workerKey;
  return worker;
}

/**
 * Run Thai OCR on a canvas element representing a PDF page.
 * Returns normalized text items matching the layout detector's coordinate format
 * (scaled back to PDF point coordinates).
 *
 * @param {HTMLCanvasElement} canvas
 * @param {object} options
 * @param {string} [options.lang='tha+eng']
 * @param {'best'|'fast'} [options.model='best']
 * @param {number} [options.scale=3.0]
 * @param {boolean} [options.enhanceImage=true]
 * @param {boolean} [options.cleanFormLines=true]
 * @param {function} [options.onProgress]
 */
export async function recognizePageCanvas(canvas, options = {}) {
  const {
    lang = 'tha+eng',
    model = 'best',
    scale = 3.0,
    enhanceImage = true,
    cleanFormLines = true,
    onProgress,
  } = options;

  const { canvas: processed, fillBlanks } = preprocessCanvasForThaiOcr(canvas, {
    enhance: enhanceImage,
    cleanFormLines,
    scale,
  });

  const worker = await getOcrWorker(lang, model, onProgress);
  const { data } = await worker.recognize(processed);
  const items = [];
  let filteredNoiseCount = 0;

  const lines = data.lines || [];
  if (lines.length > 0) {
    // Compute median line height to spot tiny detached Thai diacritic micro-lines (e.g., "ยฆั ๕ เว")
    const heights = lines
      .map((l) => Math.max(1, ((l.bbox?.y1 || 0) - (l.bbox?.y0 || 0)) / scale))
      .sort((a, b) => a - b);
    const medianLineH = heights.length ? heights[Math.floor(heights.length / 2)] : 16;

    for (const line of lines) {
      const lineWords = line.words || [];
      const lb = line.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
      const lineH = Math.max(1, (lb.y1 - lb.y0) / scale);
      const lineText = (line.text || '').trim();
      const lineConf = typeof line.confidence === 'number' ? line.confidence : 100;

      // Drop miniature detached diacritic/border micro-lines (short fragmented low-conf tokens with tiny height)
      const allShortTokens =
        lineWords.length > 0 && lineWords.every((w) => ((w.text || '').trim().length <= 4));
      if (
        lineH < medianLineH * 0.58 &&
        lineConf < 76 &&
        allShortTokens &&
        lineText.length <= 18
      ) {
        filteredNoiseCount += Math.max(1, lineWords.length);
        continue;
      }

      if (lineWords.length > 0) {
        for (const word of lineWords) {
          const text = (word.text || '').trim();
          if (!text) continue;
          if (isLikelyOcrNoise(text, word.confidence)) {
            filteredNoiseCount++;
            continue;
          }

          const bbox = word.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
          const x = bbox.x0 / scale;
          const yBottom = bbox.y1 / scale;
          const width = Math.max(1, (bbox.x1 - bbox.x0) / scale);
          const height = Math.max(8, (bbox.y1 - bbox.y0) / scale);

          // Ignore giant logo/graphic bounding boxes falsely OCR'd as 1–3 chars
          if (height > 55 && text.length <= 4 && word.confidence < 75) {
            filteredNoiseCount++;
            continue;
          }

          items.push({
            str: text,
            x,
            y: yBottom,
            width,
            height,
            fontSize: Math.max(9, Math.min(28, height * 0.84)),
            isBold: false,
            isItalic: false,
            confidence: word.confidence,
            fromOcr: true,
          });
        }
      } else if (lineText && !isLikelyOcrNoise(lineText, lineConf)) {
        items.push({
          str: lineText,
          x: lb.x0 / scale,
          y: lb.y1 / scale,
          width: Math.max(10, (lb.x1 - lb.x0) / scale),
          height: Math.max(10, lineH),
          fontSize: Math.max(9, Math.min(28, lineH * 0.84)),
          isBold: false,
          isItalic: false,
          confidence: lineConf,
          fromOcr: true,
        });
      }
    }
  }

  // Restore clean fill-in blank placeholders where dotted lines were erased
  for (const blank of fillBlanks) {
    const widthPt = (blank.x1 - blank.x0) / scale;
    if (widthPt < 25) continue;
    const dotChars = Math.max(4, Math.min(24, Math.round(widthPt / 11)));
    items.push({
      str: ' ' + '…'.repeat(dotChars) + ' ',
      x: blank.x0 / scale,
      y: blank.y1 / scale,
      width: widthPt,
      height: 12,
      fontSize: 12,
      isBold: false,
      isItalic: false,
      confidence: 95,
      fromOcr: true,
      isFillBlank: true,
    });
  }

  // Recompute mean confidence across kept non-placeholder words
  const keptConfs = items
    .filter((it) => !it.isFillBlank && typeof it.confidence === 'number')
    .map((it) => it.confidence);
  const avgConf = keptConfs.length
    ? Math.round(keptConfs.reduce((a, b) => a + b, 0) / keptConfs.length)
    : (typeof data.confidence === 'number' ? Math.round(data.confidence) : null);

  return {
    items,
    rawText: data.text || '',
    confidence: avgConf,
    filteredNoiseCount,
    cleanedDotLinesCount: fillBlanks.length,
  };
}

/**
 * Terminate cached Tesseract worker to free browser memory.
 */
export async function terminateOcrWorker() {
  if (cachedWorker) {
    try {
      await cachedWorker.terminate();
    } catch {
      // Ignore
    }
    cachedWorker = null;
    cachedWorkerKey = null;
  }
}

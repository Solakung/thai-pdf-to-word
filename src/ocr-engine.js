/**
 * Client-side Thai OCR Engine powered by Tesseract.js v5 (WASM + Web Worker).
 *
 * Runs 100% inside the user's browser — no images or documents leave the device.
 * Includes gentle contrast/grayscale preprocessing tuned specifically to keep
 * small Thai above/below vowels and tone marks (ิ ี ึ ื ุ ู ่ ้ ๊ ๋ ์) sharp.
 */

const TESSERACT_CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

let tesseractLoadPromise = null;
let cachedWorker = null;
let cachedLang = null;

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
 * Preprocess a rendered PDF page canvas for higher Thai OCR accuracy.
 * Avoids harsh hard-thresholding that erodes tiny Thai tone marks; instead
 * converts to high-contrast clean grayscale with background whitening.
 */
export function preprocessCanvasForThaiOcr(sourceCanvas, enhance = true) {
  if (!enhance) return sourceCanvas;

  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, 0, 0);

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // Compute soft contrast stretch (keeps anti-aliased Thai diacritics crisp)
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    let lum = 0.299 * r + 0.587 * g + 0.114 * b;

    // Gentle S-curve / background push to pure white while darkening ink
    if (lum > 228) {
      lum = 255;
    } else if (lum < 40) {
      lum = 0;
    } else {
      // Stretch [40..228] -> [0..255] with slight ink emphasis
      lum = ((lum - 40) / 188) * 255;
      lum = lum < 140 ? lum * 0.85 : Math.min(255, lum * 1.06);
    }

    const v = Math.max(0, Math.min(255, Math.round(lum)));
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }

  ctx.putImageData(imgData, 0, 0);
  return outCanvas;
}

async function getOcrWorker(lang, onProgress) {
  const Tesseract = await loadTesseractScript();

  if (cachedWorker && cachedLang === lang) {
    return cachedWorker;
  }

  if (cachedWorker) {
    try {
      await cachedWorker.terminate();
    } catch {
      // Ignore cleanup errors
    }
    cachedWorker = null;
    cachedLang = null;
  }

  const worker = await Tesseract.createWorker(lang, 1, {
    logger: (msg) => {
      if (onProgress && msg) {
        onProgress({
          status: msg.status || 'initializing',
          progress: typeof msg.progress === 'number' ? msg.progress : 0,
        });
      }
    },
  });

  // Preserve spacing metrics for column/table detection
  await worker.setParameters({
    preserve_interword_spaces: '1',
  });

  cachedWorker = worker;
  cachedLang = lang;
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
 * @param {number} [options.scale=2.5] - Rendering scale used to create canvas
 * @param {boolean} [options.enhanceImage=true]
 * @param {function} [options.onProgress]
 */
export async function recognizePageCanvas(canvas, options = {}) {
  const {
    lang = 'tha+eng',
    scale = 2.5,
    enhanceImage = true,
    onProgress,
  } = options;

  const processed = preprocessCanvasForThaiOcr(canvas, enhanceImage);
  const worker = await getOcrWorker(lang, onProgress);

  const { data } = await worker.recognize(processed);
  const items = [];

  const words = data.words || [];
  if (words.length > 0) {
    for (const word of words) {
      const text = (word.text || '').trim();
      if (!text) continue;
      // Ignore very low-confidence noise punctuation
      if (word.confidence < 18 && text.length <= 1) continue;

      const bbox = word.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
      const x = bbox.x0 / scale;
      const yBottom = bbox.y1 / scale;
      const width = Math.max(1, (bbox.x1 - bbox.x0) / scale);
      const height = Math.max(8, (bbox.y1 - bbox.y0) / scale);

      items.push({
        str: text,
        x,
        y: yBottom,
        width,
        height,
        fontSize: Math.max(9, height * 0.85),
        isBold: false,
        isItalic: false,
        confidence: word.confidence,
      });
    }
  } else if (data.lines && data.lines.length > 0) {
    for (const line of data.lines) {
      const text = (line.text || '').trim();
      if (!text) continue;
      const bbox = line.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
      const height = Math.max(10, (bbox.y1 - bbox.y0) / scale);
      items.push({
        str: text,
        x: bbox.x0 / scale,
        y: bbox.y1 / scale,
        width: Math.max(10, (bbox.x1 - bbox.x0) / scale),
        height,
        fontSize: Math.max(9, height * 0.85),
        isBold: false,
        isItalic: false,
        confidence: line.confidence || 0,
      });
    }
  }

  return {
    items,
    rawText: data.text || '',
    confidence: typeof data.confidence === 'number' ? Math.round(data.confidence) : null,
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
    cachedLang = null;
  }
}

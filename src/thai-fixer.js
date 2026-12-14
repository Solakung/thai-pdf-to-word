/**
 * Thai PDF Text Repair & Normalization Engine
 *
 * Fixes the most common Thai text corruption patterns produced by PDF generators
 * (Microsoft Word, LibreOffice, Chrome/PDFium, InDesign, Thai government forms,
 * legacy Thai TrueType/OpenType fonts, and Tesseract Thai OCR):
 *  1. Windows / Thai font PUA glyphs (U+F700–U+F71A) & Apple Thai PUA (U+F884–U+F89F)
 *  2. TIS-620 / Windows-874 bytes mistakenly decoded as Latin-1 / WinAnsi
 *  3. Decomposed Sara Am (ํ + า -> ำ) and misplaced tone marks around Sara Am
 *  4. Swapped combining mark order (tone mark before above/below vowel)
 *  5. Split Sara Ae (เ + เ -> แ) and duplicate combining marks
 *  6. Stray spaces before combining marks or inside Thai words
 */

/**
 * Windows / TH Sarabun / Angsana / Cordia / Browallia / PSL Private Use Area mapping.
 */
export const THAI_PUA_MAP = Object.freeze({
  // Standard Thai Windows/OpenType PUA block (U+F700 - U+F71A)
  '\uF700': '\u0E10', // ฐ (base-less variant for below vowel)
  '\uF701': '\u0E34', // ิ (left-shifted)
  '\uF702': '\u0E35', // ี (left-shifted)
  '\uF703': '\u0E36', // ึ (left-shifted)
  '\uF704': '\u0E37', // ื (left-shifted)
  '\uF705': '\u0E48', // ่ (low-left)
  '\uF706': '\u0E49', // ้ (low-left)
  '\uF707': '\u0E4A', // ๊ (low-left)
  '\uF708': '\u0E4B', // ๋ (low-left)
  '\uF709': '\u0E4C', // ์ (low-left)
  '\uF70A': '\u0E48', // ่ (low)
  '\uF70B': '\u0E49', // ้ (low)
  '\uF70C': '\u0E4A', // ๊ (low)
  '\uF70D': '\u0E4B', // ๋ (low)
  '\uF70E': '\u0E4C', // ์ (low)
  '\uF70F': '\u0E0D', // ญ (tail-less variant for below vowel)
  '\uF710': '\u0E31', // ั (left-shifted)
  '\uF711': '\u0E4D', // ํ (left-shifted nikhahit)
  '\uF712': '\u0E47', // ็ (left-shifted maitaikhu)
  '\uF713': '\u0E48', // ่ (high-left)
  '\uF714': '\u0E49', // ้ (high-left)
  '\uF715': '\u0E4A', // ๊ (high-left)
  '\uF716': '\u0E4B', // ๋ (high-left)
  '\uF717': '\u0E4C', // ์ (high-left)
  '\uF718': '\u0E38', // ุ (low-shifted)
  '\uF719': '\u0E39', // ู (low-shifted)
  '\uF71A': '\u0E3A', // ฺ (low-shifted phinthu)

  // Apple / macOS Thai PUA block (U+F884 - U+F89F)
  '\uF884': '\u0E34', // ิ
  '\uF885': '\u0E35', // ี
  '\uF886': '\u0E36', // ึ
  '\uF887': '\u0E37', // ื
  '\uF888': '\u0E38', // ุ
  '\uF889': '\u0E39', // ู
  '\uF88A': '\u0E3A', // ฺ
  '\uF88B': '\u0E48', // ่
  '\uF88C': '\u0E48', // ่
  '\uF88D': '\u0E48', // ่
  '\uF88E': '\u0E49', // ้
  '\uF88F': '\u0E49', // ้
  '\uF890': '\u0E49', // ้
  '\uF891': '\u0E4A', // ๊
  '\uF892': '\u0E4A', // ๊
  '\uF893': '\u0E4A', // ๊
  '\uF894': '\u0E4B', // ๋
  '\uF895': '\u0E4B', // ๋
  '\uF896': '\u0E4B', // ๋
  '\uF897': '\u0E4C', // ์
  '\uF898': '\u0E4C', // ์
  '\uF899': '\u0E4C', // ์
  '\uF89A': '\u0E31', // ั
  '\uF89B': '\u0E47', // ็
  '\uF89C': '\u0E4D', // ํ
  '\uF89E': '\u0E0D', // ญ
  '\uF89F': '\u0E10', // ฐ
});

const PUA_REGEX = /[\uF700-\uF71A\uF884-\uF89F]/g;

// Thai character classes
const THAI_CONSONANT = '\u0E01-\u0E2E';
const THAI_LEADING_VOWEL = '\u0E40-\u0E44'; // เ แ โ ใ ไ
const THAI_ABOVE_BELOW_VOWEL = '\u0E31\u0E34-\u0E3A'; // ั ิ ี ึ ื ุ ู ฺ
const THAI_TONE_AND_SIGN = '\u0E47-\u0E4E'; // ็ ่ ้ ๊ ๋ ์ ํ ๎
const THAI_TONE = '\u0E48-\u0E4B'; // ่ ้ ๊ ๋
const THAI_COMBINING = '\u0E31\u0E34-\u0E3A\u0E47-\u0E4E';
const THAI_ALL = '\u0E01-\u0E5B';

// Reverse WinAnsi (CP1252) 0x80-0x9F map for legacy Windows-874 PDFs
const CP1252_TO_BYTE = Object.freeze({
  0x20AC: 0x80,
  0x2026: 0x85,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201C: 0x93,
  0x201D: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
});

function tis620ByteToThaiChar(byte) {
  if ((byte >= 0xA1 && byte <= 0xDA) || (byte >= 0xDF && byte <= 0xFB)) {
    return String.fromCharCode(byte - 0xA0 + 0x0E00);
  }
  return null;
}

/**
 * Detects runs of Latin-1 (0xA1-0xFB) characters that are actually TIS-620/Windows-874
 * Thai bytes decoded without a ToUnicode CMap, and converts them to Unicode Thai.
 * Uses strict heuristics so legitimate French/German/Spanish diacritics are left untouched.
 */
export function repairTis620GarbledRuns(text) {
  if (!text) return { text, count: 0 };

  let count = 0;
  // Match tokens containing at least 3 high-Latin characters (0xA1-0xFB)
  const replaced = text.replace(/[\u00A1-\u00FB]{3,}/g, (segment) => {
    let decoded = '';
    let validThai = 0;
    let consonants = 0;
    let combiningOrVowels = 0;
    let invalidBytes = 0;

    for (let i = 0; i < segment.length; i++) {
      const code = segment.charCodeAt(i);
      const byte = code <= 0xFF ? code : CP1252_TO_BYTE[code];
      const thai = byte !== undefined ? tis620ByteToThaiChar(byte) : null;
      if (!thai) {
        invalidBytes++;
        decoded += segment[i];
      } else {
        validThai++;
        const tc = thai.charCodeAt(0);
        if (tc >= 0x0E01 && tc <= 0x0E2E) consonants++;
        else if (tc >= 0x0E30 && tc <= 0x0E4E) combiningOrVowels++;
        decoded += thai;
      }
    }

    // Require strong Thai statistical signature:
    // - zero invalid gap bytes (0xDB-0xDE, 0xFC-0xFF)
    // - at least 2 consonants and mix of consonants/vowels or length >= 4 all valid
    // - cannot start with a combining tone mark/above vowel unless preceded by Thai
    const startsWithCombining = /^[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/.test(decoded);
    const hasHighSymbolSpam = /^[¡¢£¤¥¦§¨©ª«¬­®¯°±²³´µ¶·¸¹º»¼½¾¿]+$/.test(segment);

    if (
      invalidBytes === 0 &&
      validThai >= 3 &&
      consonants >= 2 &&
      !startsWithCombining &&
      (combiningOrVowels >= 1 || validThai >= 4) &&
      !(hasHighSymbolSpam && combiningOrVowels === 0)
    ) {
      count += validThai;
      return decoded;
    }
    return segment;
  });

  return { text: replaced, count };
}

/**
 * Create an empty stats object for aggregating across pages/blocks.
 */
export function createEmptyFixStats() {
  return {
    puaFixed: 0,
    tis620Fixed: 0,
    saraAmFixed: 0,
    markOrderFixed: 0,
    doubleSaraEFixed: 0,
    spaceBeforeMarkFixed: 0,
    thaiSpacesCleaned: 0,
    duplicateMarksFixed: 0,
  };
}

/**
 * Merge child fix stats into a target stats object.
 */
export function mergeFixStats(target, source) {
  if (!source) return target;
  for (const key of Object.keys(target)) {
    target[key] += source[key] || 0;
  }
  return target;
}

/**
 * Total number of individual repairs recorded in a stats object.
 */
export function getTotalFixCount(stats) {
  if (!stats) return 0;
  return Object.values(stats).reduce((sum, v) => sum + (v || 0), 0);
}

/**
 * Repair Thai PDF/OCR text and return `{ text, stats, changed }`.
 *
 * @param {string} input
 * @param {object} [options]
 * @param {boolean} [options.fixPua=true]
 * @param {boolean} [options.fixTis620=true]
 * @param {boolean} [options.fixSaraAm=true]
 * @param {boolean} [options.fixMarkOrder=true]
 * @param {boolean} [options.fixSpaces=true]
 * @param {boolean} [options.ocrMode=false]
 */
export function fixThaiText(input, options = {}) {
  const {
    fixPua = true,
    fixTis620 = true,
    fixSaraAm = true,
    fixMarkOrder = true,
    fixSpaces = true,
    ocrMode = false,
  } = options;

  const stats = createEmptyFixStats();
  if (!input || typeof input !== 'string') {
    return { text: input || '', stats, changed: false };
  }

  let text = input;

  // Strip BOM and soft-hyphens / zero-width chars that split Thai clusters
  text = text.replace(/[\uFEFF\u00AD\u200B\u200C\u200D]/g, '');

  // 1. Replace Thai PUA glyphs (U+F700-U+F71A and Apple U+F884-U+F89F)
  if (fixPua) {
    text = text.replace(PUA_REGEX, (ch) => {
      const mapped = THAI_PUA_MAP[ch];
      if (mapped) {
        stats.puaFixed++;
        return mapped;
      }
      return ch;
    });
  }

  // 2. Repair TIS-620 / Windows-874 decoded as Latin-1
  if (fixTis620) {
    const tisResult = repairTis620GarbledRuns(text);
    text = tisResult.text;
    stats.tis620Fixed += tisResult.count;
  }

  // 3. Remove stray spaces directly before Thai combining marks (e.g. "ก ิ", "น ํ า")
  if (fixSpaces || fixMarkOrder) {
    const spaceBeforeCombiningRe = new RegExp(`([${THAI_ALL}])([ \\t]+)([${THAI_COMBINING}])`, 'g');
    let prev;
    do {
      prev = text;
      text = text.replace(spaceBeforeCombiningRe, (_, base, _sp, mark) => {
        stats.spaceBeforeMarkFixed++;
        return base + mark;
      });
    } while (text !== prev);
  }

  // 4. Fix decomposed Sara Am (ำ = U+0E33) and tone mark ordering around it.
  // Handles:
  //   - ํ + [optional space] + า -> ำ
  //   - ํ + tone + [optional space] + า -> tone + ำ
  //   - tone + ํ + [optional space] + า -> tone + ำ
  //   - ํ + า + tone -> tone + ำ
  //   - ำ + tone -> tone + ำ
  if (fixSaraAm) {
    // Pattern A: ํ + tone + optional space + า  -> tone + ำ
    text = text.replace(/\u0E4D([\u0E48-\u0E4B])[ \t]*\u0E32/g, (_, tone) => {
      stats.saraAmFixed++;
      return tone + '\u0E33';
    });

    // Pattern B: tone + ํ + optional space + า -> tone + ำ
    text = text.replace(/([\u0E48-\u0E4B])\u0E4D[ \t]*\u0E32/g, (_, tone) => {
      stats.saraAmFixed++;
      return tone + '\u0E33';
    });

    // Pattern C: ํ + optional space + า + tone -> tone + ำ
    text = text.replace(/\u0E4D[ \t]*\u0E32([\u0E48-\u0E4B])/g, (_, tone) => {
      stats.saraAmFixed++;
      return tone + '\u0E33';
    });

    // Pattern D: plain ํ + optional space + า -> ำ
    text = text.replace(/\u0E4D[ \t]*\u0E32/g, () => {
      stats.saraAmFixed++;
      return '\u0E33';
    });

    // Pattern E: ำ + tone -> tone + ำ (e.g., นำ้ -> น้ำ, คำ้ -> ค้ำ)
    text = text.replace(/\u0E33([\u0E48-\u0E4B])/g, (_, tone) => {
      stats.saraAmFixed++;
      return tone + '\u0E33';
    });
  }

  // 5. Fix combining mark order, double Sara E (เเ -> แ), and duplicate marks
  if (fixMarkOrder) {
    // Split Sara Ae: เ + เ -> แ
    text = text.replace(/\u0E40\u0E40/g, () => {
      stats.doubleSaraEFixed++;
      return '\u0E41';
    });

    // Reversed tone/thanthakhat before above/below vowel: e.g. ก่ี -> กี่, สู้ -> สู้, พ้ืน -> พื้น
    const swappedOrderRe = new RegExp(`([${THAI_TONE_AND_SIGN}])([${THAI_ABOVE_BELOW_VOWEL}])`, 'g');
    let prev;
    do {
      prev = text;
      text = text.replace(swappedOrderRe, (_, sign, vowel) => {
        stats.markOrderFixed++;
        return vowel + sign;
      });
    } while (text !== prev);

    // Deduplicate identical consecutive combining marks (e.g. ีี -> ี, ่่ -> ่)
    const dupCombiningRe = new RegExp(`([${THAI_COMBINING}])\\1+`, 'g');
    text = text.replace(dupCombiningRe, (match, single) => {
      stats.duplicateMarksFixed += match.length - 1;
      return single;
    });
  }

  // 6. Clean stray spaces inside Thai words
  if (fixSpaces) {
    // Space right after Thai leading vowel (เ แ โ ใ ไ) before Thai consonant: "เ ขา" -> "เขา"
    const afterLeadingRe = new RegExp(`([${THAI_LEADING_VOWEL}])[ \\t]+([${THAI_CONSONANT}])`, 'g');
    text = text.replace(afterLeadingRe, (_, lv, cons) => {
      stats.thaiSpacesCleaned++;
      return lv + cons;
    });

    // Space right before follow-vowels า ำ ะ ๅ: "ม า" -> "มา", "ท ำ" -> "ทำ"
    const beforeFollowVowelRe = new RegExp(`([${THAI_CONSONANT}${THAI_COMBINING}])[ \\t]+([\u0E30\u0E32\u0E33\u0E45])`, 'g');
    text = text.replace(beforeFollowVowelRe, (_, base, fv) => {
      stats.thaiSpacesCleaned++;
      return base + fv;
    });

    // In OCR mode, clean residual dotted-line hallucinations and stray spaces between Thai words.
    if (ocrMode) {
      // Replace long hallucinated dot-line digit/Thai-digit soup (e.g. 2020620600206060 or ๐ต๖๐๐๐๐๓๐๐๐๐)
      text = text.replace(/[0-9๐-๙]{12,}/g, (match) => {
        // Real Thai IDs are 13 digits and phone numbers are 9-10 digits; dot-line soup is usually 14+ chars
        // or heavily dominated by 0,2,5,6,๐,๓,๖
        const soupChars = (match.match(/[0256๐๓๖]/g) || []).length;
        if (match.length >= 15 || (match.length >= 12 && soupChars / match.length >= 0.72)) {
          stats.thaiSpacesCleaned++;
          return ' ………… ';
        }
        return match;
      });

      // Collapse single spaces between Thai characters (keep double+ spaces as intentional phrase gaps).
      const ocrThaiSingleSpaceRe = new RegExp(
        `([${THAI_CONSONANT}${THAI_COMBINING}\u0E30\u0E32\u0E33\u0E45]) ([${THAI_CONSONANT}${THAI_LEADING_VOWEL}])`,
        'g'
      );
      let prev;
      do {
        prev = text;
        text = text.replace(ocrThaiSingleSpaceRe, (_, a, b) => {
          stats.thaiSpacesCleaned++;
          return a + b;
        });
      } while (text !== prev);

      // Normalize multiple spaces around ellipsis fill-in blanks
      text = text.replace(/\s*…{3,}\s*/g, (m) => ` ${m.trim()} `);
    }
  }

  return {
    text,
    stats,
    changed: text !== input,
  };
}

/**
 * Assess extracted PDF page text quality to decide whether Auto mode should trigger Thai OCR.
 */
export function assessTextQuality(rawText) {
  const cleaned = (rawText || '').replace(/\s+/g, '');
  const charCount = cleaned.length;

  if (charCount === 0) {
    return {
      charCount: 0,
      thaiCharCount: 0,
      readableRatio: 0,
      garbledRatio: 1,
      puaCount: 0,
      needsOcr: true,
      reason: 'ไม่พบชั้นข้อความในหน้านี้ (หน้าสแกน/รูปภาพ)',
    };
  }

  let thaiCharCount = 0;
  let latinDigitCount = 0;
  let puaCount = 0;
  let replacementOrControl = 0;

  for (let i = 0; i < cleaned.length; i++) {
    const code = cleaned.charCodeAt(i);
    if (code >= 0x0E01 && code <= 0x0E5B) {
      thaiCharCount++;
    } else if ((code >= 0xF700 && code <= 0xF71A) || (code >= 0xF884 && code <= 0xF89F)) {
      puaCount++;
      thaiCharCount++;
    } else if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5A) ||
      (code >= 0x61 && code <= 0x7A) ||
      (code >= 0x21 && code <= 0x2F) ||
      (code >= 0x3A && code <= 0x40) ||
      (code >= 0x5B && code <= 0x60) ||
      (code >= 0x7B && code <= 0x7E)
    ) {
      latinDigitCount++;
    } else if (code === 0xFFFD || code < 0x20 || (code >= 0xE000 && code <= 0xF8FF)) {
      replacementOrControl++;
    }
  }

  const readableCount = thaiCharCount + latinDigitCount;
  const readableRatio = readableCount / charCount;
  const garbledRatio = replacementOrControl / charCount;

  // Trigger OCR if very few characters (< 12) or too many replacement/unmapped PUA glyphs (> 35%)
  let needsOcr = false;
  let reason = 'พบชั้นข้อความปกติ';
  if (charCount < 12) {
    needsOcr = true;
    reason = 'ข้อความน้อยมาก คาดว่าเป็นหน้าสแกนหรือรูปภาพ';
  } else if (garbledRatio > 0.35) {
    needsOcr = true;
    reason = 'พบอักขระเสียหาย/ไม่รู้จักจำนวนมาก (ฟอนต์ไม่มี ToUnicode)';
  }

  return {
    charCount,
    thaiCharCount,
    readableRatio,
    garbledRatio,
    puaCount,
    needsOcr,
    reason,
  };
}

/**
 * Produce an array of character inspection tokens highlighting PUA and decomposed Sara Am.
 */
export function inspectThaiCodepoints(text) {
  const items = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = ch.charCodeAt(0);
    const hex = 'U+' + code.toString(16).toUpperCase().padStart(4, '0');
    const isPua = Boolean(THAI_PUA_MAP[ch]);
    const isNikhahit = code === 0x0E4D;
    items.push({
      char: ch,
      code,
      hex,
      isPua,
      isNikhahit,
      mappedTo: isPua ? THAI_PUA_MAP[ch] : null,
    });
  }
  return items;
}

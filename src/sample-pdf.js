/**
 * Built-in Sample Thai PDF Generator (100% browser-side, zero external files).
 *
 * Creates a real, valid 2-page PDF 1.4 document demonstrating all core features:
 *  - Page 1: Digital PDF using a realistic per-character Type3 font + ToUnicode CMap
 *    containing genuine Thai PUA glyphs (U+F70A, U+F70B, U+F701, U+F713, U+F700),
 *    decomposed Sara Am (ํ + า), swapped tone marks, split เเ, AND a genuine
 *    4-column ruled vector table drawn with PDF path operators.
 *  - Page 2: Scanned-image PDF (embedded JPEG rendered from HTML Canvas with Thai text
 *    and NO text layer) so Auto mode automatically triggers live browser Thai OCR!
 */

const COMBINING_CHAR_RE = /^[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\uF701-\uF71A\uF884-\uF89C]$/;

function toUtf16BeHex(str) {
  let hex = '';
  for (let i = 0; i < str.length; i++) {
    hex += str.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  }
  return hex;
}

function encodeAscii(str) {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i) & 0xFF;
  }
  return bytes;
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function canvasToJpegBytes(canvas, quality = 0.92) {
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const base64 = dataUrl.split(',')[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function renderSamplePage1Visual() {
  const canvas = document.createElement('canvas');
  canvas.width = 1190;
  canvas.height = 1684;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#111827';
  ctx.font = 'bold 44px "Sarabun", "IBM Plex Sans Thai", sans-serif';
  ctx.fillText('รายงานสรุปงบประมาณประจำปี 2569', 110, 148);

  ctx.font = '28px "Sarabun", "IBM Plex Sans Thai", sans-serif';
  ctx.fillStyle = '#1F2937';
  ctx.fillText('เอกสารตัวอย่างนี้จำลองปัญหาฟอนต์ภาษาไทยในไฟล์ PDF เช่น อักขระ PUA', 110, 224);
  ctx.fillText('สระอำแยกเป็น นิคหิต+สระอา (สำคัญ น้ำดื่ม กำหนดการ) และวรรณยุกต์สลับตำแหน่ง', 110, 268);

  ctx.font = 'bold 26px "Sarabun", "IBM Plex Sans Thai", sans-serif';
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(110, 340, 970, 68);
  ctx.fillStyle = '#0F172A';
  ctx.fillText('ลำดับ', 135, 384);
  ctx.fillText('รายการสำคัญ', 270, 384);
  ctx.fillText('หน่วยงานรับผิดชอบ', 640, 384);
  ctx.fillText('งบประมาณ (บาท)', 875, 384);

  const rows = [
    ['1', 'จัดซื้อน้ำดื่มและอุปกรณ์สำนักงาน', 'ฝ่ายอำนวยการ', '45,000'],
    ['2', 'ปรับปรุงฐานข้อมูลและระบบเครือข่าย', 'ฝ่ายเทคโนโลยี', '128,500'],
    ['3', 'จัดทำคู่มือการใช้งานภาษาไทย', 'ฝ่ายประชาสัมพันธ์', '32,000'],
  ];

  ctx.font = '26px "Sarabun", "IBM Plex Sans Thai", sans-serif';
  rows.forEach((r, idx) => {
    const y = 452 + idx * 68;
    ctx.fillText(r[0], 148, y);
    ctx.fillText(r[1], 270, y);
    ctx.fillText(r[2], 640, y);
    ctx.fillText(r[3], 915, y);
  });

  ctx.fillStyle = '#475569';
  ctx.font = '24px "Sarabun", "IBM Plex Sans Thai", sans-serif';
  ctx.fillText('หมายเหตุ: ตารางด้านบนสร้างด้วยเส้นเวกเตอร์จริงใน PDF เพื่อทดสอบการแปลงเป็นตาราง Word', 110, 720);

  return canvas;
}

function renderSamplePage2ScannedVisual() {
  const canvas = document.createElement('canvas');
  canvas.width = 1190;
  canvas.height = 1684;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FCFBFA';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Outer form box border (tests solid border erasure before OCR)
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 2;
  ctx.strokeRect(85, 95, 1020, 740);

  ctx.fillStyle = '#141414';
  ctx.font = 'bold 46px "Sarabun", "IBM Plex Sans Thai", sans-serif';
  ctx.fillText('ใบสมัครเข้ารับการศึกษาอบรม (หน้าสแกน OCR)', 120, 175);

  ctx.beginPath();
  ctx.moveTo(110, 205);
  ctx.lineTo(1080, 205);
  ctx.stroke();

  ctx.font = '32px "Sarabun", "IBM Plex Sans Thai", sans-serif';
  ctx.fillText('หลักสูตร ........................................................................................', 120, 280);
  ctx.fillText('ชื่อ-นามสกุล .................................................. ตำแหน่ง .........................', 120, 355);
  ctx.fillText('หรือสามารถเข้าอบรมได้ช่วงเดือน .............................. (ส่ง FAX ล่วงหน้าได้ทันที)', 120, 430);

  ctx.fillText('หน่วยงาน: สำนักงานพัฒนาระบบเอกสารดิจิทัล', 120, 520);
  ctx.fillText('วันที่: 14 ธันวาคม 2569', 120, 585);
  ctx.fillText('หน้านี้เป็นภาพสแกนทั้งหน้าพร้อมเส้นประกรอกข้อมูลและกรอบเส้นขอบ', 120, 665);
  ctx.fillText('ระบบจะลบเส้นประ/เส้นขอบก่อนอ่านด้วย Thai OCR (Best) เพื่อความแม่นยำสูงสุด', 120, 730);

  return canvas;
}

/**
 * Generate a 2-page sample Thai PDF Uint8Array ready for testing the full pipeline.
 * @param {{ includeOcrPage?: boolean }} [options]
 * @returns {Uint8Array}
 */
export function generateSampleThaiPdf(options = {}) {
  const { includeOcrPage = true } = options;

  // Text entries with intentional PUA glyphs, decomposed Sara Am (ํ+า), swapped tone marks, and เเ
  const textEntries = [
    { text: 'รายงานสรุปงบประมาณประจ\u0E4Dาป\uF702 2569', x: 55, y: 768, size: 20 },
    {
      text: 'เอกสารตัวอย\uF70Aางน\u0E35\uF714จ\u0E4Dาลองป\u0E31ญหาฟอนต\uF70Eภาษาไทยในไฟล\uF70E PDF เช\uF70Aน อ\uF710กขระ PUA',
      x: 55,
      y: 730,
      size: 13,
    },
    {
      text: 'สระอ\u0E4Dา\u0E40\u0E40ยกเป\uF712น นิคหิต+สระอา (ส\u0E4Dาคัญ น\u0E4D\uF70Bาด\u0E37\uF70Aม ก\u0E4Dาหนดการ) \u0E40\u0E40ละวรรณยุกต\uF70Eสล\u0E31บต\u0E4Dา\u0E40\u0E40หน\uF70Aง',
      x: 55,
      y: 708,
      size: 13,
    },

    // Table header row (colXs: [55, 125, 310, 430, 540], row 0 y: 672..638)
    { text: 'ล\u0E4Dาดับ', x: 66, y: 650, size: 11 },
    { text: 'รายการส\u0E4Dาคัญ', x: 135, y: 650, size: 11 },
    { text: 'หน\uF70Aวยงานรับผิดชอบ', x: 318, y: 650, size: 11 },
    { text: 'งบประมาณ (บาท)', x: 438, y: 650, size: 11 },

    // Table row 1 (y: 638..604)
    { text: '1', x: 84, y: 616, size: 11 },
    { text: 'จัดซ\u0E49\u0E37อน\u0E4D\uF70Bาด\u0E37\uF70Aม\u0E40\u0E40ละอุปกรณ\uF70Eส\u0E4Dานักงาน', x: 135, y: 616, size: 11 },
    { text: 'ฝ\uF70Aายอ\u0E4Dานวยการ', x: 318, y: 616, size: 11 },
    { text: '45,000', x: 486, y: 616, size: 11 },

    // Table row 2 (y: 604..570)
    { text: '2', x: 84, y: 582, size: 11 },
    { text: 'ปรับปรุง\uF700านข\uF70Bอมูล\u0E40\u0E40ละระบบเครือข\uF70Aาย', x: 135, y: 582, size: 11 },
    { text: 'ฝ\uF70Aายเทคโนโลยี', x: 318, y: 582, size: 11 },
    { text: '128,500', x: 480, y: 582, size: 11 },

    // Table row 3 (y: 570..536)
    { text: '3', x: 84, y: 548, size: 11 },
    { text: 'จัดท\u0E4Dาคู\uF70Aมือการใช\uF70Bงานภาษาไทย', x: 135, y: 548, size: 11 },
    { text: 'ฝ\uF70Aายประชาส\u0E31มพันธ\uF70E', x: 318, y: 548, size: 11 },
    { text: '32,000', x: 486, y: 548, size: 11 },

    // Footnote below table
    {
      text: 'หมายเหตุ: ตารางด\uF70Bานบนสร\uF70Bางด\uF70Bวยเส\uF70Bนเวกเตอร\uF70Eจริงใน PDF เพ\u0E37\uF70Aอทดสอบการ\u0E40\u0E40ปลงเป\uF712นตาราง Word',
      x: 55,
      y: 482,
      size: 11,
    },
  ];

  // Build per-character glyph table (code 1..M) with realistic character widths so
  // PDF.js measures every word & table column accurately just like a real Thai PDF font!
  const charToCode = new Map();
  const codeToChar = [];
  for (const entry of textEntries) {
    for (let i = 0; i < entry.text.length; i++) {
      const ch = entry.text[i];
      if (!charToCode.has(ch)) {
        codeToChar.push(ch);
        charToCode.set(ch, codeToChar.length); // 1-based byte code (<= 255)
      }
    }
  }

  const bfLines = codeToChar.map((ch, idx) => {
    const codeHex = (idx + 1).toString(16).toUpperCase().padStart(2, '0');
    return `<${codeHex}> <${toUtf16BeHex(ch)}>`;
  });

  const cmapStream = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /ThaiSample-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<01> <FF>',
    'endcodespacerange',
    `${bfLines.length} beginbfchar`,
    ...bfLines,
    'endbfchar',
    'endcmap',
    'CMapName currentdict /CMap defineresource pop',
    'end',
    'end',
  ].join('\n');

  const glyphNames = codeToChar.map((_, i) => `/c${i + 1}`);
  const widths = codeToChar.map((ch) => {
    if (COMBINING_CHAR_RE.test(ch)) return 0;
    if (ch === ' ') return 280;
    return 440;
  });

  const encodeTextToHex = (str) => {
    let hex = '';
    for (let i = 0; i < str.length; i++) {
      const code = charToCode.get(str[i]);
      hex += code.toString(16).toUpperCase().padStart(2, '0');
    }
    return hex;
  };

  const img1Canvas = renderSamplePage1Visual();
  const img1Jpeg = canvasToJpegBytes(img1Canvas, 0.9);

  // Real PDF vector table grid lines (4 columns x 4 rows)
  const tableXs = [55, 125, 310, 430, 540];
  const tableYs = [672, 638, 604, 570, 536];

  const vectorLinesOps = [
    'q',
    '0.75 w',
    '0.45 0.52 0.62 RG',
    ...tableYs.map((y) => `${tableXs[0]} ${y} m ${tableXs[tableXs.length - 1]} ${y} l S`),
    ...tableXs.map((x) => `${x} ${tableYs[0]} m ${x} ${tableYs[tableYs.length - 1]} l S`),
    'Q',
  ].join('\n');

  const textLayerOps = textEntries
    .map((entry) => {
      const hex = encodeTextToHex(entry.text);
      return `BT /F1 ${entry.size} Tf 3 Tr 1 0 0 1 ${entry.x} ${entry.y} Tm <${hex}> Tj ET`;
    })
    .join('\n');

  const page1Stream = [
    'q 595 0 0 842 0 0 cm /Im1 Do Q',
    vectorLinesOps,
    textLayerOps,
  ].join('\n');

  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  // Reserve 1 = Catalog, 2 = Pages
  addObj('');
  addObj('');

  // 3 = Normal glyph proc (440 width), 4 = Zero-width combining glyph proc, 5 = Space proc
  const normalProcId = addObj('<< /Length 9 >>\nstream\n440 0 d0\nendstream');
  const zeroProcId = addObj('<< /Length 7 >>\nstream\n0 0 d0\nendstream');
  const spaceProcId = addObj('<< /Length 9 >>\nstream\n280 0 d0\nendstream');

  // 6 = ToUnicode CMap
  const toUnicodeId = addObj(
    `<< /Length ${cmapStream.length} >>\nstream\n${cmapStream}\nendstream`
  );

  // 7 = Type3 Font with per-character metrics
  const charProcsDict = codeToChar
    .map((ch, i) => {
      const procId = COMBINING_CHAR_RE.test(ch)
        ? zeroProcId
        : ch === ' '
          ? spaceProcId
          : normalProcId;
      return `/c${i + 1} ${procId} 0 R`;
    })
    .join(' ');

  const fontId = addObj(
    `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] ` +
      `/CharProcs << ${charProcsDict} >> ` +
      `/Encoding << /Type /Encoding /Differences [1 ${glyphNames.join(' ')}] >> ` +
      `/FirstChar 1 /LastChar ${codeToChar.length} /Widths [${widths.join(' ')}] ` +
      `/ToUnicode ${toUnicodeId} 0 R >>`
  );

  // 8 = Page 1 visual JPEG XObject
  const img1Header = encodeAscii(
    `<< /Type /XObject /Subtype /Image /Width ${img1Canvas.width} /Height ${img1Canvas.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img1Jpeg.length} >>\nstream\n`
  );
  const img1Id = addObj(concatBytes([img1Header, img1Jpeg, encodeAscii('\nendstream')]));

  // 9 = Page 1 content stream
  const page1ContentId = addObj(
    `<< /Length ${page1Stream.length} >>\nstream\n${page1Stream}\nendstream`
  );

  // 10 = Page 1 object
  const page1Id = addObj(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ` +
      `/Resources << /Font << /F1 ${fontId} 0 R >> /XObject << /Im1 ${img1Id} 0 R >> >> ` +
      `/Contents ${page1ContentId} 0 R >>`
  );

  const pageIds = [page1Id];

  if (includeOcrPage) {
    const img2Canvas = renderSamplePage2ScannedVisual();
    const img2Jpeg = canvasToJpegBytes(img2Canvas, 0.92);
    const img2Header = encodeAscii(
      `<< /Type /XObject /Subtype /Image /Width ${img2Canvas.width} /Height ${img2Canvas.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img2Jpeg.length} >>\nstream\n`
    );
    const img2Id = addObj(concatBytes([img2Header, img2Jpeg, encodeAscii('\nendstream')]));

    const page2Stream = 'q 595 0 0 842 0 0 cm /Im2 Do Q';
    const page2ContentId = addObj(
      `<< /Length ${page2Stream.length} >>\nstream\n${page2Stream}\nendstream`
    );
    const page2Id = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ` +
        `/Resources << /XObject << /Im2 ${img2Id} 0 R >> >> ` +
        `/Contents ${page2ContentId} 0 R >>`
    );
    pageIds.push(page2Id);
  }

  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const chunks = [encodeAscii('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n')];
  let byteOffset = chunks[0].length;
  const offsets = [0];

  for (let i = 0; i < objects.length; i++) {
    offsets.push(byteOffset);
    const objStart = encodeAscii(`${i + 1} 0 obj\n`);
    const bodyBytes = typeof objects[i] === 'string' ? encodeAscii(objects[i]) : objects[i];
    const objEnd = encodeAscii('\nendobj\n');
    chunks.push(objStart, bodyBytes, objEnd);
    byteOffset += objStart.length + bodyBytes.length + objEnd.length;
  }

  const xrefOffset = byteOffset;
  const xrefLines = [
    'xref',
    `0 ${objects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.slice(1).map((off) => `${String(off).padStart(10, '0')} 00000 n `),
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(xrefOffset),
    '%%EOF\n',
  ];
  chunks.push(encodeAscii(xrefLines.join('\n')));

  return concatBytes(chunks);
}

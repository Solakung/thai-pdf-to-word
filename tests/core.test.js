import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  fixThaiText,
  assessTextQuality,
  repairTis620GarbledRuns,
  getTotalFixCount,
} from '../src/thai-fixer.js';
import { buildPageBlocks, detectRuledTables } from '../src/table-detector.js';
import { buildDocxBytes } from '../src/docx-builder.js';
import { parsePageRange } from '../src/pdf-processor.js';
import { eraseDottedFillLines, isLikelyOcrNoise } from '../src/ocr-engine.js';

test('fixThaiText repairs Windows & Mac Thai PUA glyphs (U+F700-F71A, U+F884-F89F)', () => {
  const broken = 'เอกสารตัวอย\uF70Aางน\u0E35\uF714 ประช\uF718ม \uF700านข\uF70Bอมูล \uF70Fาติ ป\uF701ด ฟอนต\uF70E เป\uF712น ผ\uF88Bาน ผ\uF88Eา';
  const res = fixThaiText(broken);
  assert.equal(res.text, 'เอกสารตัวอย่างนี้ ประชุม ฐานข้อมูล ญาติ ปิด ฟอนต์ เป็น ผ่าน ผ้า');
  assert.ok(res.stats.puaFixed >= 10, `expected >= 10 PUA fixes, got ${res.stats.puaFixed}`);
});

test('fixThaiText repairs all decomposed Sara Am (ำ) and tone-mark ordering patterns', () => {
  assert.equal(fixThaiText('ส\u0E4Dาคัญ').text, 'สำคัญ');
  assert.equal(fixThaiText('น\u0E4D\u0E49า').text, 'น้ำ');
  assert.equal(fixThaiText('น\u0E49\u0E4Dา').text, 'น้ำ');
  assert.equal(fixThaiText('น\u0E4Dา\u0E49').text, 'น้ำ');
  assert.equal(fixThaiText('น\u0E33\u0E49').text, 'น้ำ');
  assert.equal(fixThaiText('ค\u0E4D\u0E49 า').text, 'ค้ำ');
  assert.equal(fixThaiText('ท\u0E4D า ก\u0E4Dาหนดการ').text, 'ทำ กำหนดการ');
});

test('fixThaiText reorders swapped vowels/tones, merges เเ -> แ, removes duplicate marks & stray spaces', () => {
  assert.equal(fixThaiText('ก\u0E48\u0E35 ส\u0E49\u0E39 พ\u0E49\u0E37น').text, 'กี่ สู้ พื้น');
  assert.equal(fixThaiText('\u0E40\u0E40ละ \u0E40\u0E40ก\u0E49ไข').text, 'และ แก้ไข');
  assert.equal(fixThaiText('ด\u0E35\u0E35มาก\u0E48\u0E48').text, 'ดีมาก่');
  assert.equal(fixThaiText('ก ิน ข ้ าว เ ขา').text, 'กิน ข้าว เขา');
});

test('fixThaiText OCR mode collapses spurious spaces between Thai words cleanly', () => {
  const ocrBroken = 'เ ขา ไ ป ท ำ งา น ท\u0E48\u0E35 สำ นัก งาน 2569';
  const res = fixThaiText(ocrBroken, { ocrMode: true });
  assert.equal(res.text, 'เขาไปทำงานที่สำนักงาน 2569');
});

test('repairTis620GarbledRuns fixes garbled TIS-620 Thai without touching real European words', () => {
  // "สวัสดีประเทศไทย" encoded as TIS-620 bytes decoded as Latin-1
  const garbled = 'ÊÇÑÊ´Õ»ÃÐà·Èä·Â';
  const fixed = repairTis620GarbledRuns(garbled);
  assert.equal(fixed.text, 'สวัสดีประเทศไทย');
  assert.ok(fixed.count >= 10);

  // Legitimate accented Latin words should stay untouched
  const french = 'Café résumé naïve über façade';
  assert.equal(repairTis620GarbledRuns(french).text, french);
});

test('assessTextQuality identifies scanned/empty vs readable Thai pages', () => {
  assert.equal(assessTextQuality('').needsOcr, true);
  assert.equal(assessTextQuality('12').needsOcr, true);
  assert.equal(assessTextQuality('\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD\uFFFD').needsOcr, true);
  assert.equal(assessTextQuality('รายงานสรุปงบประมาณประจำปี 2569 ของหน่วยงาน').needsOcr, false);
});

test('parsePageRange parses ranges, single pages, reversed ranges, and bounds', () => {
  assert.deepEqual(parsePageRange('', 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(parsePageRange('1-3, 5', 6), [1, 2, 3, 5]);
  assert.deepEqual(parsePageRange('4-2, 99', 5), [2, 3, 4]);
});

test('detectRuledTables builds structured tables with Thai repair and colSpan support', () => {
  // 3 rows x 3 cols grid, with row 2 merging col 0+1 (missing internal vertical wall)
  const vectorLines = {
    hLines: [
      { pos: 100, start: 50, end: 500 },
      { pos: 140, start: 50, end: 500 },
      { pos: 180, start: 50, end: 500 },
      { pos: 220, start: 50, end: 500 },
    ],
    vLines: [
      { pos: 50, start: 100, end: 220 },
      { pos: 200, start: 100, end: 180 }, // stops before row 2 -> merged cell on row 2
      { pos: 350, start: 100, end: 220 },
      { pos: 500, start: 100, end: 220 },
    ],
  };

  const textItems = [
    { str: 'ล\u0E4Dาดับ', x: 65, y: 125, width: 40, height: 12, fontSize: 12, isBold: true },
    { str: 'รายการส\u0E4Dาคัญ', x: 215, y: 125, width: 80, height: 12, fontSize: 12, isBold: true },
    { str: 'งบประมาณ', x: 365, y: 125, width: 70, height: 12, fontSize: 12, isBold: true },

    { str: '1', x: 65, y: 165, width: 10, height: 12, fontSize: 12, isBold: false },
    { str: 'น\u0E4D\uF70Bาด\u0E37\uF70Aม', x: 215, y: 165, width: 50, height: 12, fontSize: 12, isBold: false },
    { str: '45,000', x: 430, y: 165, width: 50, height: 12, fontSize: 12, isBold: false },

    { str: 'รวมท\u0E31\uF70Bงส\u0E34\uF70Bน', x: 100, y: 205, width: 80, height: 12, fontSize: 12, isBold: true },
    { str: '45,000', x: 430, y: 205, width: 50, height: 12, fontSize: 12, isBold: true },
  ];

  const { tables, stats } = detectRuledTables(vectorLines, textItems);
  assert.equal(tables.length, 1);
  assert.equal(tables[0].rows.length, 3);
  assert.equal(tables[0].rows[0][0].text, 'ลำดับ');
  assert.equal(tables[0].rows[0][1].text, 'รายการสำคัญ');
  assert.equal(tables[0].rows[1][1].text, 'น้ำดื่ม');
  // Row 2 has merged cell spanning 2 columns
  assert.equal(tables[0].rows[2].length, 2);
  assert.equal(tables[0].rows[2][0].colSpan, 2);
  assert.equal(tables[0].rows[2][0].text, 'รวมทั้งสิ้น');
  assert.ok(getTotalFixCount(stats) >= 5);
});

test('buildPageBlocks detects borderless aligned tables and separates headings/paragraphs', () => {
  const items = [
    { str: 'สรุปยอดขาย', x: 60, y: 60, width: 120, height: 20, fontSize: 20, isBold: true },
    { str: 'เดือน', x: 60, y: 120, width: 40, height: 12, fontSize: 12, isBold: true },
    { str: 'ยอดขาย', x: 240, y: 120, width: 50, height: 12, fontSize: 12, isBold: true },
    { str: 'เติบโต', x: 400, y: 120, width: 45, height: 12, fontSize: 12, isBold: true },

    { str: 'มกราคม', x: 60, y: 145, width: 50, height: 12, fontSize: 12, isBold: false },
    { str: '120,000', x: 240, y: 145, width: 55, height: 12, fontSize: 12, isBold: false },
    { str: '+12%', x: 400, y: 145, width: 35, height: 12, fontSize: 12, isBold: false },

    { str: 'กุมภาพันธ์', x: 60, y: 170, width: 65, height: 12, fontSize: 12, isBold: false },
    { str: '145,000', x: 240, y: 170, width: 55, height: 12, fontSize: 12, isBold: false },
    { str: '+20%', x: 400, y: 170, width: 35, height: 12, fontSize: 12, isBold: false },
  ];

  const { blocks } = buildPageBlocks(items, { hLines: [], vLines: [] }, { detectTables: true });
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[0].text, 'สรุปยอดขาย');
  assert.equal(blocks[1].type, 'table');
  assert.equal(blocks[1].source, 'borderless');
  assert.equal(blocks[1].rows.length, 3);
  assert.equal(blocks[1].rows[2][1].text, '145,000');
});

test('buildDocxBytes creates a valid ZIP/.docx archive with Thai Complex Script XML and Word tables', async () => {
  const pages = [
    {
      pageNumber: 1,
      blocks: [
        { type: 'heading', level: 1, text: 'รายงานประจำปี 2569', align: 'center' },
        { type: 'paragraph', text: 'ทดสอบภาษาไทย: น้ำดื่ม สำคัญ กำหนดการ & XML <escaped>', align: 'left' },
        {
          type: 'table',
          hasHeader: true,
          colRatios: [0.2, 0.5, 0.3],
          rows: [
            [
              { text: 'ลำดับ', isHeader: true, colSpan: 1, rowSpan: 1 },
              { text: 'รายการ', isHeader: true, colSpan: 1, rowSpan: 1 },
              { text: 'งบประมาณ', isHeader: true, colSpan: 1, rowSpan: 1 },
            ],
            [
              { text: 'รวม', isHeader: false, colSpan: 2, rowSpan: 1 },
              { text: '45,000', isHeader: false, colSpan: 1, rowSpan: 1, align: 'right' },
            ],
          ],
        },
      ],
    },
  ];

  const bytes = await buildDocxBytes(pages, {
    fontFamily: 'TH Sarabun New',
    baseFontSizePt: 16,
    pageSize: 'A4',
  });

  // Verify PKZIP signature
  assert.equal(bytes[0], 0x50); // P
  assert.equal(bytes[1], 0x4B); // K

  // Validate ZIP structure & parse XML using Python's zipfile + xml.etree.ElementTree
  const tmpPath = join(tmpdir(), `thai-pdf-to-word-test-${Date.now()}.docx`);
  writeFileSync(tmpPath, bytes);

  try {
    const out = execFileSync('python3', [
      '-c',
      `
import zipfile, xml.etree.ElementTree as ET, sys
p = sys.argv[1]
with zipfile.ZipFile(p, 'r') as zf:
    assert zf.testzip() is None, 'CRC check failed'
    names = set(zf.namelist())
    for req in ['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/settings.xml']:
        assert req in names, f'Missing {req}'
        ET.fromstring(zf.read(req))
    doc_xml = zf.read('word/document.xml').decode('utf-8')
    styles_xml = zf.read('word/styles.xml').decode('utf-8')
    assert 'รายงานประจำปี 2569' in doc_xml
    assert 'น้ำดื่ม สำคัญ กำหนดการ &amp; XML &lt;escaped&gt;' in doc_xml
    assert '<w:tbl>' in doc_xml
    assert '<w:gridSpan w:val="2"/>' in doc_xml
    assert 'w:cs="TH Sarabun New"' in doc_xml
    assert 'w:bidi="th-TH"' in styles_xml
    assert 'w:szCs w:val="32"' in styles_xml
print('DOCX_VALID_OK')
      `,
      tmpPath,
    ], { encoding: 'utf-8' });

    assert.match(out, /DOCX_VALID_OK/);
  } finally {
    unlinkSync(tmpPath);
  }
});

test('eraseDottedFillLines removes horizontal dotted fill-in lines while preserving Thai vowel marks above consonants', () => {
  const w = 260;
  const h = 100;
  const gray = new Uint8Array(w * h).fill(255);

  // Draw a tall Thai consonant block at x=20..32, y=40..68 AND a small tone/vowel dot directly above it at x=24..28, y=28..32
  for (let y = 40; y <= 68; y++) {
    for (let x = 20; x <= 32; x++) gray[y * w + x] = 20;
  }
  for (let y = 28; y <= 32; y++) {
    for (let x = 24; x <= 28; x++) gray[y * w + x] = 20;
  }

  // Draw a dotted fill-in line of 12 dots at y=60..62, x=60, 70, 80, ..., 170 (blank above & below)
  for (let i = 0; i < 12; i++) {
    const dx = 60 + i * 10;
    for (let y = 60; y <= 62; y++) {
      for (let x = dx; x <= dx + 2; x++) gray[y * w + x] = 20;
    }
  }

  const erased = eraseDottedFillLines(gray, w, h, 3.0);
  assert.equal(erased.length, 1);
  assert.equal(erased[0].dotCount, 12);
  // Dotted fill-in pixels are erased to white
  assert.equal(gray[61 * w + 61], 255);
  assert.equal(gray[61 * w + 171], 255);
  // Thai combining mark above the consonant is preserved untouched
  assert.equal(gray[30 * w + 26], 20);
});

test('isLikelyOcrNoise filters border/dot-line garbage while preserving real Thai and English tokens', () => {
  assert.equal(isLikelyOcrNoise('"-', 45), true);
  assert.equal(isLikelyOcrNoise('=', 50), true);
  assert.equal(isLikelyOcrNoise('od', 42), true);
  assert.equal(isLikelyOcrNoise('oad', 38), true);
  assert.equal(isLikelyOcrNoise('2020620600206060306635603586', 55), true);
  assert.equal(isLikelyOcrNoise('๐ต๖๐๐๐๐๓๐๐๐๐๓๓๐๓๓๓๐', 60), true);

  assert.equal(isLikelyOcrNoise('ใบสมัครเข้ารับการศึกษาอบรม', 88), false);
  assert.equal(isLikelyOcrNoise('หลักสูตร', 91), false);
  assert.equal(isLikelyOcrNoise('FAX', 85), false);
  assert.equal(isLikelyOcrNoise('2569', 92), false);
});

test('fixThaiText ocrMode cleans residual dotted-line digit soup into clean fill-in blanks', () => {
  const res = fixThaiText('หลักสูตร2020620600206060306635603586และช่วงเดือน๐๐๐๐๓๐๐๐๐๓๓๐๓๓๓๐', { ocrMode: true });
  assert.equal(res.text.includes('2020620600'), false);
  assert.equal(res.text.includes('…………'), true);
});

test('detectRuledTables rejects sparse 7-column form-frame grids and keeps form lines clean', () => {
  // Simulate a form outer frame with 7 vertical lines where only col 0 has text (sparse < 25%)
  const vectorLines = {
    hLines: [
      { pos: 100, start: 40, end: 540 },
      { pos: 180, start: 40, end: 540 },
      { pos: 240, start: 40, end: 540 },
    ],
    vLines: [40, 260, 300, 340, 380, 420, 460, 540].map((x) => ({ pos: x, start: 100, end: 240 })),
  };
  const items = [
    { str: 'ใบสมัครเข้ารับการศึกษาอบรม', x: 55, y: 140, width: 160, height: 14, fontSize: 14 },
    { str: 'หลักสูตร', x: 55, y: 210, width: 60, height: 12, fontSize: 12 },
  ];

  const { tables } = detectRuledTables(vectorLines, items);
  assert.equal(tables.length, 0);
});


/**
 * Office Open XML (.docx) Document Builder tuned for Thai typography.
 *
 * Ensures Thai complex-script font and size properties (`w:cs`, `w:szCs`,
 * `w:lang w:bidi="th-TH"`) are properly written on every style and run so
 * Microsoft Word, LibreOffice Writer, and Google Docs render Thai fonts
 * cleanly without falling back to mismatched sizes.
 */

import { createZipArchive } from './zip-writer.js';

const PAGE_DIMENSIONS = {
  A4: { width: 11906, height: 16838 }, // 210mm x 297mm in twips
  Letter: { width: 12240, height: 15840 }, // 8.5in x 11in in twips
};

/**
 * Strip illegal XML 1.0 control characters and escape special XML entities.
 */
export function escapeXml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildRunXml(run, defaultFont, defaultSizeHalfPt) {
  const text = run.text ?? '';
  if (text === '') return '';

  const font = escapeXml(run.font || defaultFont);
  const sizeHalfPt = run.fontSizePt ? Math.round(run.fontSizePt * 2) : defaultSizeHalfPt;

  const rPrParts = [
    `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}" w:eastAsia="${font}"/>`,
    `<w:sz w:val="${sizeHalfPt}"/>`,
    `<w:szCs w:val="${sizeHalfPt}"/>`,
    `<w:lang w:val="en-US" w:bidi="th-TH"/>`,
  ];

  if (run.bold) {
    rPrParts.push('<w:b/>', '<w:bCs/>');
  }
  if (run.italic) {
    rPrParts.push('<w:i/>', '<w:iCs/>');
  }
  if (run.color) {
    rPrParts.push(`<w:color w:val="${escapeXml(run.color)}"/>`);
  }

  // Split by newlines into <w:br/> inside the run so multi-line cells keep line breaks
  const lines = text.split(/\r?\n/);
  const textNodes = lines
    .map((line, idx) => {
      const escaped = escapeXml(line);
      const tTag = `<w:t xml:space="preserve">${escaped}</w:t>`;
      return idx > 0 ? `<w:br/>${tTag}` : tTag;
    })
    .join('');

  return `<w:r><w:rPr>${rPrParts.join('')}</w:rPr>${textNodes}</w:r>`;
}

function normalizeAlign(align) {
  switch (align) {
    case 'center':
      return 'center';
    case 'right':
      return 'right';
    case 'justify':
      return 'both';
    default:
      return 'left';
  }
}

function buildParagraphXml(block, options) {
  const { fontFamily, baseFontSizePt, isInCell = false } = options;
  const baseHalfPt = Math.round(baseFontSizePt * 2);

  const pPrParts = [];

  if (block.type === 'heading') {
    const level = Math.min(3, Math.max(1, block.level || 1));
    pPrParts.push(`<w:pStyle w:val="Heading${level}"/>`);
  }

  const jc = normalizeAlign(block.align);
  if (jc !== 'left') {
    pPrParts.push(`<w:jc w:val="${jc}"/>`);
  }

  if (isInCell) {
    pPrParts.push('<w:spacing w:before="40" w:after="40" w:line="260" w:lineRule="auto"/>');
  } else if (block.type === 'heading') {
    pPrParts.push('<w:spacing w:before="200" w:after="100" w:line="276" w:lineRule="auto"/>');
  } else {
    pPrParts.push('<w:spacing w:before="0" w:after="100" w:line="276" w:lineRule="auto"/>');
  }

  if (block.indentTwips && block.indentTwips > 0 && !isInCell) {
    pPrParts.push(`<w:ind w:firstLine="${Math.round(block.indentTwips)}"/>`);
  }

  if (block.pageBreakBefore) {
    pPrParts.push('<w:pageBreakBefore/>');
  }

  let runs = block.runs;
  if (!runs || runs.length === 0) {
    const headingScale = block.type === 'heading'
      ? (block.level === 1 ? 1.35 : block.level === 2 ? 1.2 : 1.1)
      : 1;
    runs = [{
      text: block.text || '',
      bold: block.type === 'heading' || Boolean(block.bold),
      italic: Boolean(block.italic),
      fontSizePt: block.fontSizePt || (block.type === 'heading' ? Math.round(baseFontSizePt * headingScale) : baseFontSizePt),
    }];
  }

  const runsXml = runs
    .map((r) => buildRunXml(r, fontFamily, baseHalfPt))
    .join('');

  return `<w:p><w:pPr>${pPrParts.join('')}</w:pPr>${runsXml}</w:p>`;
}

function buildTableXml(tableBlock, options) {
  const { fontFamily, baseFontSizePt, contentWidthTwips } = options;
  const rows = tableBlock.rows || [];
  if (rows.length === 0) return '';

  // Determine column count from the widest row accounting for colSpan
  let colCount = 0;
  for (const row of rows) {
    let spanSum = 0;
    for (const cell of row) {
      spanSum += Math.max(1, cell.colSpan || 1);
    }
    if (spanSum > colCount) colCount = spanSum;
  }
  if (colCount === 0) return '';

  // Calculate column widths in twips
  let colWidthsTwips;
  if (Array.isArray(tableBlock.colRatios) && tableBlock.colRatios.length === colCount) {
    const sum = tableBlock.colRatios.reduce((a, b) => a + b, 0) || 1;
    colWidthsTwips = tableBlock.colRatios.map((r) => Math.max(500, Math.round((r / sum) * contentWidthTwips)));
  } else {
    const evenWidth = Math.max(500, Math.floor(contentWidthTwips / colCount));
    colWidthsTwips = Array.from({ length: colCount }, () => evenWidth);
  }

  const tblGrid = colWidthsTwips
    .map((w) => `<w:gridCol w:w="${w}"/>`)
    .join('');

  const tblPr = `
    <w:tblPr>
      <w:tblW w:w="${contentWidthTwips}" w:type="dxa"/>
      <w:tblLayout w:type="fixed"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="6" w:space="0" w:color="94A3B8"/>
        <w:left w:val="single" w:sz="6" w:space="0" w:color="94A3B8"/>
        <w:bottom w:val="single" w:sz="6" w:space="0" w:color="94A3B8"/>
        <w:right w:val="single" w:sz="6" w:space="0" w:color="94A3B8"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
      </w:tblBorders>
      <w:tblCellMar>
        <w:top w:w="70" w:type="dxa"/>
        <w:left w:w="110" w:type="dxa"/>
        <w:bottom w:w="70" w:type="dxa"/>
        <w:right w:w="110" w:type="dxa"/>
      </w:tblCellMar>
    </w:tblPr>`.replace(/\s+/g, ' ').trim();

  // Track vertical merges across rows
  const activeVMerge = Array.from({ length: colCount }, () => 0);
  const rowsXml = [];

  for (let rIdx = 0; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    const isHeaderRow = rIdx === 0 && (tableBlock.hasHeader !== false);
    const trPr = isHeaderRow ? '<w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>' : '<w:trPr><w:cantSplit/></w:trPr>';
    const cellsXml = [];

    let colCursor = 0;
    let cellIdx = 0;

    while (colCursor < colCount) {
      if (activeVMerge[colCursor] > 0) {
        // Emit continuation cell for active rowSpan
        const width = colWidthsTwips[colCursor] || 1000;
        activeVMerge[colCursor]--;
        cellsXml.push(
          `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:vMerge/></w:tcPr><w:p/></w:tc>`
        );
        colCursor++;
        continue;
      }

      const cell = row[cellIdx++];
      if (!cell) {
        const width = colWidthsTwips[colCursor] || 1000;
        cellsXml.push(
          `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`
        );
        colCursor++;
        continue;
      }

      const colSpan = Math.min(colCount - colCursor, Math.max(1, cell.colSpan || 1));
      const rowSpan = Math.max(1, cell.rowSpan || 1);

      let cellWidth = 0;
      for (let k = 0; k < colSpan; k++) {
        cellWidth += colWidthsTwips[colCursor + k] || 1000;
        if (rowSpan > 1) {
          activeVMerge[colCursor + k] = rowSpan - 1;
        }
      }

      const tcPrParts = [`<w:tcW w:w="${cellWidth}" w:type="dxa"/>`];
      if (colSpan > 1) {
        tcPrParts.push(`<w:gridSpan w:val="${colSpan}"/>`);
      }
      if (rowSpan > 1) {
        tcPrParts.push('<w:vMerge w:val="restart"/>');
      }
      if (isHeaderRow || cell.isHeader) {
        tcPrParts.push('<w:shd w:val="clear" w:color="auto" w:fill="EEF2F7"/>');
      }
      tcPrParts.push('<w:vAlign w:val="center"/>');

      const cellText = cell.text ?? '';
      const cellParagraph = buildParagraphXml(
        {
          type: 'paragraph',
          text: cellText,
          bold: isHeaderRow || Boolean(cell.isHeader) || Boolean(cell.bold),
          align: cell.align || 'left',
          fontSizePt: Math.max(11, baseFontSizePt - 1),
          runs: cell.runs,
        },
        { fontFamily, baseFontSizePt: Math.max(11, baseFontSizePt - 1), isInCell: true }
      );

      cellsXml.push(`<w:tc><w:tcPr>${tcPrParts.join('')}</w:tcPr>${cellParagraph}</w:tc>`);
      colCursor += colSpan;
    }

    rowsXml.push(`<w:tr>${trPr}${cellsXml.join('')}</w:tr>`);
  }

  return `<w:tbl>${tblPr}<w:tblGrid>${tblGrid}</w:tblGrid>${rowsXml.join('')}</w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="80"/></w:pPr></w:p>`;
}

function buildStylesXml(fontFamily, baseFontSizePt) {
  const font = escapeXml(fontFamily);
  const baseHalf = Math.round(baseFontSizePt * 2);
  const h1Half = Math.round(baseFontSizePt * 1.4 * 2);
  const h2Half = Math.round(baseFontSizePt * 1.25 * 2);
  const h3Half = Math.round(baseFontSizePt * 1.12 * 2);

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}" w:eastAsia="${font}"/>
        <w:sz w:val="${baseHalf}"/>
        <w:szCs w:val="${baseHalf}"/>
        <w:lang w:val="en-US" w:eastAsia="th-TH" w:bidi="th-TH"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="100" w:line="276" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:next w:val="Normal"/>
    <w:qFormat/>
    <w:pPr>
      <w:keepNext/>
      <w:spacing w:before="240" w:after="100"/>
    </w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>
      <w:b/>
      <w:bCs/>
      <w:color w:val="1B365D"/>
      <w:sz w:val="${h1Half}"/>
      <w:szCs w:val="${h1Half}"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:next w:val="Normal"/>
    <w:qFormat/>
    <w:pPr>
      <w:keepNext/>
      <w:spacing w:before="200" w:after="80"/>
    </w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>
      <w:b/>
      <w:bCs/>
      <w:color w:val="1E293B"/>
      <w:sz w:val="${h2Half}"/>
      <w:szCs w:val="${h2Half}"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:next w:val="Normal"/>
    <w:qFormat/>
    <w:pPr>
      <w:keepNext/>
      <w:spacing w:before="160" w:after="60"/>
    </w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>
      <w:b/>
      <w:bCs/>
      <w:sz w:val="${h3Half}"/>
      <w:szCs w:val="${h3Half}"/>
    </w:rPr>
  </w:style>
</w:styles>`;
}

/**
 * Build a valid .docx binary archive (Uint8Array) from converted PDF pages.
 *
 * @param {Array<{ pageNumber: number, blocks: Array<object> }>} pages
 * @param {object} [options]
 * @param {string} [options.fontFamily='TH Sarabun New']
 * @param {number} [options.baseFontSizePt=16]
 * @param {'A4'|'Letter'} [options.pageSize='A4']
 * @param {number} [options.marginTwips=1134] - ~2cm default margin
 * @param {boolean} [options.pageBreaks=true]
 * @param {string} [options.title='Thai PDF to Word Document']
 * @returns {Promise<Uint8Array>}
 */
export async function buildDocxBytes(pages, options = {}) {
  const {
    fontFamily = 'TH Sarabun New',
    baseFontSizePt = 16,
    pageSize = 'A4',
    marginTwips = 1134, // 2.0 cm
    pageBreaks = true,
    title = 'Converted Thai Document',
  } = options;

  const dims = PAGE_DIMENSIONS[pageSize] || PAGE_DIMENSIONS.A4;
  const contentWidthTwips = dims.width - marginTwips * 2;

  const bodyParts = [];

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const page = pages[pIdx];
    const blocks = page.blocks || [];

    if (pIdx > 0 && pageBreaks) {
      bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    }

    if (blocks.length === 0) {
      bodyParts.push('<w:p/>');
      continue;
    }

    for (const block of blocks) {
      if (block.type === 'table') {
        bodyParts.push(buildTableXml(block, { fontFamily, baseFontSizePt, contentWidthTwips }));
      } else {
        bodyParts.push(buildParagraphXml(block, { fontFamily, baseFontSizePt }));
      }
    }
  }

  if (bodyParts.length === 0) {
    bodyParts.push('<w:p/>');
  }

  const sectPr = `<w:sectPr><w:pgSz w:w="${dims.width}" w:h="${dims.height}"/><w:pgMar w:top="${marginTwips}" w:right="${marginTwips}" w:bottom="${marginTwips}" w:left="${marginTwips}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyParts.join('\n    ')}
    ${sectPr}
  </w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

  const documentRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
</Relationships>`;

  const settingsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:defaultTabStop w:val="720"/>
  <w:themeFontLang w:val="en-US" w:bidi="th-TH"/>
  <w:compat>
    <w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>
  </w:compat>
</w:settings>`;

  const nowIso = new Date().toISOString();
  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(title)}</dc:title>
  <dc:creator>Thai PDF to Word</dc:creator>
  <dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified>
</cp:coreProperties>`;

  const appXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>Thai PDF to Word</Application>
</Properties>`;

  const files = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: relsXml },
    { name: 'word/document.xml', data: documentXml },
    { name: 'word/_rels/document.xml.rels', data: documentRelsXml },
    { name: 'word/styles.xml', data: buildStylesXml(fontFamily, baseFontSizePt) },
    { name: 'word/settings.xml', data: settingsXml },
    { name: 'docProps/core.xml', data: coreXml },
    { name: 'docProps/app.xml', data: appXml },
  ];

  return createZipArchive(files);
}

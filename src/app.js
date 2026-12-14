/**
 * Thai PDF to Word — Main Browser Application Controller
 */

import { processPdfDocument } from './pdf-processor.js';
import { buildDocxBytes } from './docx-builder.js';
import {
  fixThaiText,
  getTotalFixCount,
  inspectThaiCodepoints,
  THAI_PUA_MAP,
} from './thai-fixer.js';
import { generateSampleThaiPdf } from './sample-pdf.js';

const MODE_HINTS = {
  auto: 'ดึงข้อความจาก PDF โดยตรง และสลับใช้ Thai OCR อัตโนมัติเฉพาะหน้าที่เป็นภาพสแกนหรือฟอนต์อ่านไม่ได้',
  text: 'อ่านเฉพาะชั้นข้อความจาก PDF (เร็วที่สุด เหมาะกับไฟล์ PDF ที่สร้างจาก Word/ระบบเอกสาร)',
  ocr: 'เรนเดอร์ทุกหน้าเป็นภาพความละเอียดสูงแล้วอ่านด้วย Thai OCR (เหมาะกับไฟล์สแกนหรือ PDF ที่ฟอนต์เพี้ยนหนัก)',
};

const QUICK_PRESETS = {
  pua: 'รายงานประจ\u0E4Dาป\uF702: จัดซ\u0E49\u0E37อน\u0E4D\uF70Bาด\u0E37\uF70Aม ส\u0E4Dาคัญมาก ก\u0E4Dาหนดการประช\uF718ม \uF700านข\uF70Bอมูล\u0E40\u0E40ห\uF70Aงชาติ',
  tis: 'ÊÇÑÊ´Õ»ÃÐà·Èä·Â ÃÐººá»Å§ä¿ÅìàÍ¡ÊÒÃÀÒÉÒä·Â',
  ocr: 'เ ขา ไ ป ท ำ งา น ท\u0E48\u0E35 สำ นัก งาน เเ ละ ส่ง ราย งาน สำ คัญ ครบ ถ้วน',
};

const state = {
  fileBytes: null,
  fileName: '',
  result: null,
  docxBytes: null,
  abortController: null,
  isConverting: false,
};

// DOM References
const el = {
  dropzone: document.getElementById('dropzone'),
  fileInput: document.getElementById('pdf-file-input'),
  selectedFileBox: document.getElementById('selected-file-box'),
  selectedFileName: document.getElementById('selected-file-name'),
  selectedFileSize: document.getElementById('selected-file-size'),
  clearFileBtn: document.getElementById('clear-file-btn'),
  loadSampleDigitalBtn: document.getElementById('load-sample-digital-btn'),
  loadSampleOcrBtn: document.getElementById('load-sample-ocr-btn'),

  modeRadios: document.querySelectorAll('input[name="conv-mode"]'),
  modeHint: document.getElementById('mode-hint'),
  optFixPua: document.getElementById('opt-fix-pua'),
  optFixSaraAm: document.getElementById('opt-fix-sara-am'),
  optDetectTables: document.getElementById('opt-detect-tables'),
  optPageBreaks: document.getElementById('opt-page-breaks'),
  optFontFamily: document.getElementById('opt-font-family'),
  optFontSize: document.getElementById('opt-font-size'),
  optPageSize: document.getElementById('opt-page-size'),
  optPageRange: document.getElementById('opt-page-range'),
  optOcrModel: document.getElementById('opt-ocr-model'),
  optOcrLang: document.getElementById('opt-ocr-lang'),
  optOcrScale: document.getElementById('opt-ocr-scale'),
  optCleanFormLines: document.getElementById('opt-clean-form-lines'),
  optOcrEnhance: document.getElementById('opt-ocr-enhance'),

  convertBtn: document.getElementById('convert-btn'),
  cancelBtn: document.getElementById('cancel-btn'),
  progressBox: document.getElementById('progress-box'),
  progressLabel: document.getElementById('progress-label'),
  progressPct: document.getElementById('progress-pct'),
  progressFill: document.getElementById('progress-fill'),
  errorBox: document.getElementById('error-box'),

  tabs: [
    { btn: document.getElementById('tab-preview'), panel: document.getElementById('panel-preview') },
    { btn: document.getElementById('tab-report'), panel: document.getElementById('panel-report') },
    { btn: document.getElementById('tab-quick'), panel: document.getElementById('panel-quick') },
  ],
  reportFixBadge: document.getElementById('report-fix-badge'),

  resultToolbar: document.getElementById('result-toolbar'),
  resultStats: document.getElementById('result-stats'),
  copyAllBtn: document.getElementById('copy-all-btn'),
  downloadDocxBtn: document.getElementById('download-docx-btn'),
  previewEmpty: document.getElementById('preview-empty'),
  previewPages: document.getElementById('preview-pages'),

  reportEmpty: document.getElementById('report-empty'),
  reportContent: document.getElementById('report-content'),
  fixSummaryGrid: document.getElementById('fix-summary-grid'),
  diffList: document.getElementById('diff-list'),

  quickInput: document.getElementById('quick-input'),
  quickOutput: document.getElementById('quick-output'),
  quickStats: document.getElementById('quick-stats'),
  quickOcrMode: document.getElementById('quick-ocr-mode'),
  quickCopyBtn: document.getElementById('quick-copy-btn'),
  quickInspector: document.getElementById('quick-inspector'),
  quickInspectorChips: document.getElementById('quick-inspector-chips'),
  quickPresetPua: document.getElementById('quick-preset-pua'),
  quickPresetTis: document.getElementById('quick-preset-tis'),
  quickPresetOcr: document.getElementById('quick-preset-ocr'),

  toast: document.getElementById('toast'),
};

let toastTimer = null;
function showToast(message) {
  el.toast.textContent = message;
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.classList.remove('show');
  }, 2600);
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function showError(msg) {
  if (!msg) {
    el.errorBox.hidden = true;
    el.errorBox.textContent = '';
  } else {
    el.errorBox.hidden = false;
    el.errorBox.textContent = msg;
  }
}

function activateTab(tabIndex) {
  el.tabs.forEach((t, idx) => {
    const selected = idx === tabIndex;
    t.btn.setAttribute('aria-selected', String(selected));
    t.panel.hidden = !selected;
  });
}

function getSelectedMode() {
  for (const r of el.modeRadios) {
    if (r.checked) return r.value;
  }
  return 'auto';
}

function setSelectedFile(bytes, name) {
  state.fileBytes = bytes;
  state.fileName = name;
  state.result = null;
  state.docxBytes = null;

  el.selectedFileName.textContent = name;
  el.selectedFileSize.textContent = formatBytes(bytes.byteLength);
  el.selectedFileBox.hidden = false;
  el.convertBtn.disabled = false;
  showError('');
}

function clearSelectedFile() {
  state.fileBytes = null;
  state.fileName = '';
  state.result = null;
  state.docxBytes = null;
  el.fileInput.value = '';
  el.selectedFileBox.hidden = true;
  el.convertBtn.disabled = true;
  el.progressBox.hidden = true;
  showError('');
}

async function handleFileInput(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
    showError('กรุณาเลือกไฟล์นามสกุล .pdf เท่านั้น');
    return;
  }
  const buffer = await file.arrayBuffer();
  setSelectedFile(new Uint8Array(buffer), file.name);
}

function buildPlainTextOutput(result) {
  const pageTexts = result.pages.map((page) => {
    const blockStrings = page.blocks.map((block) => {
      if (block.type === 'table') {
        return block.rows
          .map((row) => row.map((cell) => cell.text.replace(/\n/g, ' ')).join('\t'))
          .join('\n');
      }
      return block.text || '';
    });
    return blockStrings.filter(Boolean).join('\n\n');
  });
  return pageTexts.join('\n\n--- หน้าถัดไป ---\n\n');
}

function renderDocumentPreview(result) {
  el.previewEmpty.hidden = true;
  el.resultToolbar.hidden = false;
  el.previewPages.innerHTML = '';

  const totalFixed = getTotalFixCount(result.stats);

  // Summary chips
  el.resultStats.innerHTML = '';
  const chips = [
    { label: 'หน้า', val: `${result.pages.length}/${result.totalPdfPages}`, cls: '' },
    { label: 'ตาราง', val: String(result.totalTables), cls: '' },
    { label: 'ซ่อมภาษาไทย', val: `${totalFixed} จุด`, cls: totalFixed > 0 ? 'stat-fixed' : '' },
  ];
  if (result.ocrPageCount > 0) {
    chips.push({ label: 'Thai OCR', val: `${result.ocrPageCount} หน้า`, cls: 'stat-ocr' });
  }

  for (const ch of chips) {
    const span = document.createElement('span');
    span.className = `stat-chip ${ch.cls}`.trim();
    span.innerHTML = `${ch.label}: <strong>${ch.val}</strong>`;
    el.resultStats.appendChild(span);
  }

  // Render each page as an editorial document sheet
  for (const page of result.pages) {
    const sheet = document.createElement('article');
    sheet.className = 'doc-sheet';

    const header = document.createElement('div');
    header.className = 'doc-sheet-header';

    const pageTitle = document.createElement('span');
    pageTitle.textContent = `หน้า ${page.pageNumber}`;

    const badge = document.createElement('span');
    badge.className = `method-badge ${page.method}`;
    if (page.method === 'ocr') {
      const conf = page.ocrConfidence !== null ? ` (${page.ocrConfidence}%)` : '';
      badge.textContent = `Thai OCR${conf}`;
    } else {
      const pageFixed = getTotalFixCount(page.stats);
      badge.textContent = pageFixed > 0 ? `Text Layer • ซ่อม ${pageFixed} จุด` : 'Text Layer';
    }

    header.append(pageTitle, badge);
    sheet.appendChild(header);

    const body = document.createElement('div');
    body.className = 'doc-sheet-body';

    if (!page.blocks.length) {
      const emptyP = document.createElement('p');
      emptyP.style.color = '#6b7280';
      emptyP.textContent = '(ไม่พบข้อความในหน้านี้)';
      body.appendChild(emptyP);
    }

    for (const block of page.blocks) {
      if (block.type === 'table') {
        const wrap = document.createElement('div');
        wrap.className = 'doc-table-wrap';
        const table = document.createElement('table');
        table.className = 'doc-table';

        if (Array.isArray(block.colRatios) && block.colRatios.length > 0) {
          const sum = block.colRatios.reduce((a, b) => a + b, 0) || 1;
          const colgroup = document.createElement('colgroup');
          for (const ratio of block.colRatios) {
            const col = document.createElement('col');
            col.style.width = `${((ratio / sum) * 100).toFixed(1)}%`;
            colgroup.appendChild(col);
          }
          table.appendChild(colgroup);
        }

        block.rows.forEach((row, rIdx) => {
          const tr = document.createElement('tr');
          row.forEach((cell) => {
            const cellEl = document.createElement(rIdx === 0 && block.hasHeader ? 'th' : 'td');
            cellEl.textContent = cell.text;
            if (cell.colSpan > 1) cellEl.colSpan = cell.colSpan;
            if (cell.rowSpan > 1) cellEl.rowSpan = cell.rowSpan;
            if (cell.align === 'center') cellEl.style.textAlign = 'center';
            if (cell.align === 'right') cellEl.style.textAlign = 'right';
            tr.appendChild(cellEl);
          });
          table.appendChild(tr);
        });

        wrap.appendChild(table);
        body.appendChild(wrap);
      } else if (block.type === 'heading') {
        const tag = block.level === 1 ? 'h1' : block.level === 2 ? 'h2' : 'h3';
        const h = document.createElement(tag);
        h.textContent = block.text;
        if (block.align === 'center') h.className = 'align-center';
        if (block.align === 'right') h.className = 'align-right';
        body.appendChild(h);
      } else {
        const p = document.createElement('p');
        p.textContent = block.text;
        if (block.align === 'center') p.className = 'align-center';
        if (block.align === 'right') p.className = 'align-right';
        if (block.bold) p.style.fontWeight = '700';
        body.appendChild(p);
      }
    }

    sheet.appendChild(body);
    el.previewPages.appendChild(sheet);
  }
}

function renderAnnotatedRawText(rawText) {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    const code = ch.charCodeAt(0);
    if (THAI_PUA_MAP[ch] || code === 0x0E4D) {
      const span = document.createElement('span');
      span.className = 'codepoint-mark';
      const hex = 'U+' + code.toString(16).toUpperCase().padStart(4, '0');
      span.textContent = `${ch}[${hex}]`;
      span.title = THAI_PUA_MAP[ch]
        ? `PUA ${hex} → ${THAI_PUA_MAP[ch]}`
        : `Nikhahit ${hex}`;
      frag.appendChild(span);
    } else {
      frag.appendChild(document.createTextNode(ch));
    }
  }
  return frag;
}

function renderRepairReport(result) {
  const stats = result.stats;
  const totalFixed = getTotalFixCount(stats);

  el.reportFixBadge.textContent = String(totalFixed);
  el.reportFixBadge.hidden = totalFixed === 0;

  el.reportEmpty.hidden = true;
  el.reportContent.hidden = false;

  // Metrics Grid
  const metrics = [
    { val: stats.puaFixed, label: 'อักขระ PUA ที่ซ่อม' },
    { val: stats.saraAmFixed, label: 'สระอำ (ํ+า → ำ)' },
    { val: stats.markOrderFixed + stats.duplicateMarksFixed, label: 'เรียงลำดับวรรณยุกต์' },
    { val: stats.doubleSaraEFixed, label: 'รวม เเ → แ' },
    { val: stats.spaceBeforeMarkFixed + stats.thaiSpacesCleaned, label: 'จัดช่องว่างไทย' },
    { val: stats.tis620Fixed, label: 'แก้ TIS-620 ต่างดาว' },
  ];

  el.fixSummaryGrid.innerHTML = '';
  for (const m of metrics) {
    const card = document.createElement('div');
    card.className = 'fix-metric';
    card.innerHTML = `
      <div class="fix-metric-val">${m.val}</div>
      <div class="fix-metric-label">${m.label}</div>
    `;
    el.fixSummaryGrid.appendChild(card);
  }

  // Collect changed blocks for Before / After view
  const diffs = [];
  for (const page of result.pages) {
    for (const block of page.blocks) {
      if (block.type === 'table') {
        block.rows.forEach((row, rIdx) => {
          row.forEach((cell, cIdx) => {
            if (cell.rawText && cell.rawText !== cell.text) {
              diffs.push({
                label: `หน้า ${page.pageNumber} • ตารางแถว ${rIdx + 1} คอลัมน์ ${cIdx + 1}`,
                before: cell.rawText,
                after: cell.text,
              });
            }
          });
        });
      } else if (block.rawText && block.rawText !== block.text) {
        diffs.push({
          label: `หน้า ${page.pageNumber} • ${block.type === 'heading' ? 'หัวข้อ' : 'ย่อหน้า'}`,
          before: block.rawText,
          after: block.text,
        });
      }
    }
  }

  el.diffList.innerHTML = '';
  if (diffs.length === 0) {
    const ok = document.createElement('p');
    ok.style.color = '#6b7280';
    ok.style.fontSize = '0.9rem';
    ok.textContent = 'ไม่พบจุดที่ต้องซ่อมแซมเพิ่มเติม ข้อความในเอกสารเป็น Unicode ภาษาไทยมาตรฐานอยู่แล้ว';
    el.diffList.appendChild(ok);
    return;
  }

  for (const item of diffs.slice(0, 60)) {
    const box = document.createElement('div');
    box.className = 'diff-item';

    const head = document.createElement('div');
    head.className = 'diff-item-head';
    head.textContent = item.label;

    const cols = document.createElement('div');
    cols.className = 'diff-cols';

    const beforeCol = document.createElement('div');
    beforeCol.className = 'diff-col before';
    const beforeTag = document.createElement('span');
    beforeTag.className = 'diff-col-tag';
    beforeTag.textContent = 'ก่อนซ่อม (จาก PDF)';
    beforeCol.appendChild(beforeTag);
    beforeCol.appendChild(renderAnnotatedRawText(item.before));

    const afterCol = document.createElement('div');
    afterCol.className = 'diff-col after';
    const afterTag = document.createElement('span');
    afterTag.className = 'diff-col-tag';
    afterTag.textContent = 'หลังซ่อม (Unicode ไทย)';
    afterCol.appendChild(afterTag);
    afterCol.appendChild(document.createTextNode(item.after));

    cols.append(beforeCol, afterCol);
    box.append(head, cols);
    el.diffList.appendChild(box);
  }
}

async function generateDocxForCurrentResult() {
  if (!state.result) return null;
  const title = state.fileName.replace(/\.pdf$/i, '') || 'Thai Document';
  return buildDocxBytes(state.result.pages, {
    fontFamily: el.optFontFamily.value,
    baseFontSizePt: parseInt(el.optFontSize.value, 10) || 16,
    pageSize: el.optPageSize.value,
    pageBreaks: el.optPageBreaks.checked,
    title,
  });
}

function triggerDocxDownload(bytes, pdfFileName) {
  const outName = (pdfFileName || 'document.pdf').replace(/\.pdf$/i, '') + '.docx';
  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = outName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function runConversion() {
  if (!state.fileBytes || state.isConverting) return;

  state.isConverting = true;
  state.abortController = new AbortController();
  showError('');

  el.convertBtn.disabled = true;
  el.cancelBtn.hidden = false;
  el.progressBox.hidden = false;
  el.progressFill.style.width = '4%';
  el.progressPct.textContent = '4%';
  el.progressLabel.textContent = 'กำลังเริ่มต้นการแปลงเอกสาร...';

  try {
    const result = await processPdfDocument(state.fileBytes, {
      mode: getSelectedMode(),
      ocrModel: el.optOcrModel.value,
      ocrLang: el.optOcrLang.value,
      ocrScale: parseFloat(el.optOcrScale.value) || 3.0,
      enhanceOcrImage: el.optOcrEnhance.checked,
      cleanFormLines: el.optCleanFormLines.checked,
      detectTables: el.optDetectTables.checked,
      pageRange: el.optPageRange.value.trim(),
      thaiFixOptions: {
        fixPua: el.optFixPua.checked,
        fixTis620: el.optFixPua.checked,
        fixSaraAm: el.optFixSaraAm.checked,
        fixMarkOrder: el.optFixSaraAm.checked,
        fixSpaces: el.optFixSaraAm.checked,
      },
      signal: state.abortController.signal,
      onProgress: (p) => {
        const pct = Math.max(0, Math.min(100, Math.round(p.percent || 0)));
        el.progressFill.style.width = `${pct}%`;
        el.progressPct.textContent = `${pct}%`;
        if (p.message) el.progressLabel.textContent = p.message;
      },
    });

    state.result = result;
    el.progressLabel.textContent = 'กำลังสร้างไฟล์ Microsoft Word (.docx)...';
    state.docxBytes = await generateDocxForCurrentResult();

    el.progressFill.style.width = '100%';
    el.progressPct.textContent = '100%';
    el.progressLabel.textContent = `แปลงเสร็จสมบูรณ์ (${result.pages.length} หน้า) — พร้อมดาวน์โหลด .docx`;

    renderDocumentPreview(result);
    renderRepairReport(result);
    activateTab(0);
    showToast('แปลงเป็นไฟล์ Word (.docx) เสร็จสมบูรณ์');
  } catch (err) {
    if (err && err.name === 'AbortError') {
      el.progressLabel.textContent = 'ยกเลิกการแปลงไฟล์แล้ว';
      showToast('ยกเลิกการแปลงแล้ว');
    } else {
      console.error('Conversion failed:', err);
      showError(`เกิดข้อผิดพลาดระหว่างแปลงไฟล์: ${err?.message || err}`);
      el.progressBox.hidden = true;
    }
  } finally {
    state.isConverting = false;
    state.abortController = null;
    el.convertBtn.disabled = !state.fileBytes;
    el.cancelBtn.hidden = true;
  }
}

// Quick Text Fixer Tab logic
function updateQuickFixer() {
  const raw = el.quickInput.value;
  const fixed = fixThaiText(raw, {
    fixPua: true,
    fixTis620: true,
    fixSaraAm: true,
    fixMarkOrder: true,
    fixSpaces: true,
    ocrMode: el.quickOcrMode.checked,
  });

  el.quickOutput.value = fixed.text;
  const total = getTotalFixCount(fixed.stats);

  el.quickStats.innerHTML = '';
  if (raw.length > 0) {
    const items = [
      { label: 'ซ่อมทั้งหมด', val: `${total} จุด`, cls: total > 0 ? 'stat-fixed' : '' },
      { label: 'PUA', val: fixed.stats.puaFixed },
      { label: 'สระอำ', val: fixed.stats.saraAmFixed },
      { label: 'วรรณยุกต์/เเ', val: fixed.stats.markOrderFixed + fixed.stats.doubleSaraEFixed },
      { label: 'TIS-620', val: fixed.stats.tis620Fixed },
    ];
    for (const it of items) {
      const chip = document.createElement('span');
      chip.className = `stat-chip ${it.cls || ''}`.trim();
      chip.innerHTML = `${it.label}: <strong>${it.val}</strong>`;
      el.quickStats.appendChild(chip);
    }
  }

  // Inspect unusual codepoints (PUA or Nikhahit)
  const inspected = inspectThaiCodepoints(raw).filter((c) => c.isPua || c.isNikhahit);
  if (inspected.length > 0) {
    el.quickInspector.hidden = false;
    el.quickInspectorChips.innerHTML = '';
    const seen = new Set();
    for (const cp of inspected) {
      const key = cp.hex;
      if (seen.has(key)) continue;
      seen.add(key);
      const chip = document.createElement('span');
      chip.className = `cp-chip ${cp.isPua ? 'is-pua' : 'is-nikhahit'}`;
      chip.textContent = cp.isPua
        ? `${cp.hex} → ${cp.mappedTo}`
        : `${cp.hex} (นิคหิต ํ)`;
      el.quickInspectorChips.appendChild(chip);
    }
  } else {
    el.quickInspector.hidden = true;
  }
}

// Event Bindings
el.tabs.forEach((t, idx) => {
  t.btn.addEventListener('click', () => activateTab(idx));
});

el.fileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) handleFileInput(file);
});

el.dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  el.dropzone.classList.add('drag-over');
});

el.dropzone.addEventListener('dragleave', () => {
  el.dropzone.classList.remove('drag-over');
});

el.dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  el.dropzone.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFileInput(file);
});

el.clearFileBtn.addEventListener('click', clearSelectedFile);

el.modeRadios.forEach((radio) => {
  radio.addEventListener('change', () => {
    el.modeHint.textContent = MODE_HINTS[getSelectedMode()] || '';
  });
});

el.convertBtn.addEventListener('click', runConversion);

el.cancelBtn.addEventListener('click', () => {
  if (state.abortController) {
    state.abortController.abort();
  }
});

// Rebuild .docx dynamically if user changes Word font/size/page size after converting
[el.optFontFamily, el.optFontSize, el.optPageSize, el.optPageBreaks].forEach((input) => {
  input.addEventListener('change', () => {
    state.docxBytes = null;
  });
});

el.downloadDocxBtn.addEventListener('click', async () => {
  if (!state.result) return;
  try {
    const bytes = state.docxBytes || (await generateDocxForCurrentResult());
    state.docxBytes = bytes;
    triggerDocxDownload(bytes, state.fileName);
    showToast('เริ่มดาวน์โหลดไฟล์ Word (.docx) แล้ว');
  } catch (err) {
    showError(`ไม่สามารถสร้างไฟล์ .docx ได้: ${err?.message || err}`);
  }
});

el.copyAllBtn.addEventListener('click', async () => {
  if (!state.result) return;
  try {
    await navigator.clipboard.writeText(buildPlainTextOutput(state.result));
    showToast('คัดลอกข้อความทั้งหมดลงคลิปบอร์ดแล้ว');
  } catch {
    showToast('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณากด Ctrl+C');
  }
});

// Sample PDF Demo buttons
el.loadSampleDigitalBtn.addEventListener('click', async () => {
  try {
    const pdfBytes = generateSampleThaiPdf({ includeOcrPage: false });
    setSelectedFile(pdfBytes, 'ตัวอย่าง-งบประมาณ-PUA-ตาราง.pdf');
    await runConversion();
  } catch (err) {
    showError(`สร้างไฟล์ตัวอย่างไม่สำเร็จ: ${err?.message || err}`);
  }
});

el.loadSampleOcrBtn.addEventListener('click', async () => {
  try {
    // Ensure Auto mode so Page 1 uses Text Layer + PUA/Table and Page 2 triggers Thai OCR
    document.getElementById('mode-auto').checked = true;
    el.modeHint.textContent = MODE_HINTS.auto;
    const pdfBytes = generateSampleThaiPdf({ includeOcrPage: true });
    setSelectedFile(pdfBytes, 'ตัวอย่าง-เอกสารไทย-พร้อมหน้าสแกนOCR.pdf');
    await runConversion();
  } catch (err) {
    showError(`สร้างไฟล์ตัวอย่างไม่สำเร็จ: ${err?.message || err}`);
  }
});

// Quick Fixer events
el.quickInput.addEventListener('input', updateQuickFixer);
el.quickOcrMode.addEventListener('change', updateQuickFixer);

el.quickPresetPua.addEventListener('click', () => {
  el.quickInput.value = QUICK_PRESETS.pua;
  el.quickOcrMode.checked = false;
  updateQuickFixer();
});

el.quickPresetTis.addEventListener('click', () => {
  el.quickInput.value = QUICK_PRESETS.tis;
  el.quickOcrMode.checked = false;
  updateQuickFixer();
});

el.quickPresetOcr.addEventListener('click', () => {
  el.quickInput.value = QUICK_PRESETS.ocr;
  el.quickOcrMode.checked = true;
  updateQuickFixer();
});

el.quickCopyBtn.addEventListener('click', async () => {
  if (!el.quickOutput.value) return;
  try {
    await navigator.clipboard.writeText(el.quickOutput.value);
    showToast('คัดลอกข้อความที่ซ่อมแล้วลงคลิปบอร์ด');
  } catch {
    showToast('คัดลอกไม่สำเร็จ กรุณาเลือกข้อความแล้วกด Ctrl+C');
  }
});

// Pre-populate quick fixer with a helpful PUA + Sara Am demo so tab 3 is immediately interactive
el.quickInput.value = QUICK_PRESETS.pua;
updateQuickFixer();

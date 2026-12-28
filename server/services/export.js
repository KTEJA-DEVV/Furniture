import zlib from 'node:zlib';

/*
 * Dependency-free exporters. A "sheet" is { name, title?, columns: [label], rows: [[cell]] }.
 * - CSV: all sheets concatenated, with formula-injection protection.
 * - XLSX: minimal OOXML workbook inside a ZIP (deflate).
 * - PDF: PDF 1.4, landscape A4, monospaced table text (WinAnsi characters only).
 */

// ---- CSV -----------------------------------------------------------------
const csvCell = (c) => {
  if (c == null) return '';
  let s = typeof c === 'number' ? String(c) : String(c);
  if (typeof c === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCSV(sheets, meta = []) {
  const lines = meta.map((m) => csvCell(m));
  for (const sh of sheets) {
    if (lines.length) lines.push('');
    lines.push(csvCell(sh.title || sh.name));
    lines.push(sh.columns.map(csvCell).join(','));
    for (const r of sh.rows) lines.push(r.map(csvCell).join(','));
  }
  return Buffer.from('\ufeff' + lines.join('\r\n') + '\r\n', 'utf8'); // BOM so Excel reads UTF-8
}

// ---- XLSX ----------------------------------------------------------------
const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]))
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colName = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

function sheetXml(sh) {
  const rows = [sh.columns, ...sh.rows];
  const out = rows.map((r, ri) => {
    const cells = r.map((c, ci) => {
      const ref = `${colName(ci)}${ri + 1}`;
      if (c == null || c === '') return '';
      if (typeof c === 'number' && Number.isFinite(c)) return `<c r="${ref}"${ri === 0 ? ' s="1"' : ''}><v>${c}</v></c>`;
      return `<c r="${ref}" t="inlineStr"${ri === 0 ? ' s="1"' : ''}><is><t xml:space="preserve">${xmlEsc(c)}</t></is></c>`;
    }).join('');
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join('');
  const widths = sh.columns.map((c, i) => {
    const max = Math.max(String(c).length, ...sh.rows.slice(0, 200).map((r) => String(r[i] ?? '').length));
    return `<col min="${i + 1}" max="${i + 1}" width="${Math.min(Math.max(max + 2, 8), 50)}" customWidth="1"/>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${out}</sheetData></worksheet>`;
}

function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBuf = Buffer.from(name);
    const comp = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12); // fixed DOS time/date (1980-01-01)
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

export function toXLSX(sheets) {
  const names = sheets.map((s, i) => xmlEsc(s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Sheet${i + 1}`));
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ].map(([n, d]) => [n, Buffer.from(d, 'utf8')]);
  return zip(files);
}

// ---- PDF -----------------------------------------------------------------
const pdfText = (s) => String(s ?? '').normalize('NFKD').replace(/[^\x20-\x7E]/g, '?').replace(/[\\()]/g, '\\$&');

export function toPDF(sheets, { title, subtitle } = {}) {
  const W = 842; const H = 595; const M = 36; const FS = 7.5; const CW = FS * 0.6; // Courier char width
  const maxChars = Math.floor((W - 2 * M) / CW);
  const lineH = 11;
  const pages = [];
  let cur = null;
  const newPage = () => { cur = []; pages.push(cur); return M + 40; };
  let y = newPage();
  const put = (text, { bold = false, size = FS, yy } = {}) => cur.push({ text, bold, size, y: yy ?? y });
  const ensure = (n = 1) => { if (y + n * lineH > H - M) y = newPage(); };

  cur.push({ text: title || 'Report', bold: true, size: 15, y: M + 6 });
  if (subtitle) cur.push({ text: subtitle, bold: false, size: 8.5, y: M + 22 });

  for (const sh of sheets) {
    ensure(4);
    y += 6; put(sh.title || sh.name, { bold: true, size: 10 }); y += lineH + 2;
    // column widths from content, then shrink the widest columns until the table fits the page
    const cols = sh.columns.map((c, i) => Math.min(30, Math.max(String(c).length, ...sh.rows.map((r) => String(r[i] ?? '').length))));
    const sep = 2;
    let guard = 0;
    while (cols.reduce((a, b) => a + b, 0) + sep * (cols.length - 1) > maxChars && guard++ < 500) {
      const i = cols.indexOf(Math.max(...cols)); if (cols[i] <= 4) break; cols[i]--;
    }
    const fmt = (r) => r.map((c, i) => {
      const t = pdfRaw(c);
      const cell = t.length > cols[i] ? t.slice(0, Math.max(cols[i] - 1, 1)) + '.' : t;
      return typeof c === 'number' ? cell.padStart(cols[i]) : cell.padEnd(cols[i]);
    }).join(' '.repeat(sep));
    put(fmt(sh.columns), { bold: true }); y += lineH;
    put('-'.repeat(Math.min(maxChars, cols.reduce((a, b) => a + b, 0) + sep * (cols.length - 1))), {}); y += lineH - 2;
    if (!sh.rows.length) { put('(no data)'); y += lineH; }
    for (const r of sh.rows) {
      ensure();
      put(fmt(r)); y += lineH;
    }
    y += 8;
  }

  // assemble objects
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalog = add(null); const pagesObj = add(null);
  const fReg = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
  const fBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  pages.forEach((items, idx) => {
    let stream = '';
    for (const it of items) {
      stream += `BT /${it.bold ? 'F2' : 'F1'} ${it.size} Tf ${M} ${(H - it.y).toFixed(1)} Td (${pdfText(it.text)}) Tj ET\n`;
    }
    stream += `BT /F1 7 Tf ${W - M - 80} ${M - 14} Td (Page ${idx + 1} of ${pages.length}) Tj ET\n`;
    const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${fReg} 0 R /F2 ${fBold} 0 R >> >> /Contents ${content} 0 R >>`));
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((b, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${b}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
// plain (unescaped) text used for width calculation; escaping happens when writing the stream
const pdfRaw = (c) => (c == null ? '' : typeof c === 'number' ? (Number.isInteger(c) ? String(c) : c.toFixed(2)) : String(c).normalize('NFKD').replace(/[^\x20-\x7E]/g, '?'));

export const CONTENT_TYPES = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};
export function render(format, sheets, meta) {
  if (format === 'csv') return toCSV(sheets, [meta.title, meta.subtitle].filter(Boolean));
  if (format === 'xlsx') return toXLSX(sheets);
  if (format === 'pdf') return toPDF(sheets, meta);
  throw new Error('Unsupported format');
}

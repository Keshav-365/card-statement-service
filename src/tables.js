import { readFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import { isOle, readXls } from './xls.js';

/** Splits CSV/TSV text into rows of strings (quoted fields may contain separators and line breaks). */
export function parseDelimited(text) {
  const sep = text.includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [], cell = '', quoted = false;
  const endRow = () => { row.push(cell); rows.push(row); row = []; cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) endRow();
  return rows;
}

async function readXlsx(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const plain = (v) => {
    if (v == null || typeof v !== 'object' || v instanceof Date) return v;
    if (v.richText) return v.richText.map((r) => r.text).join('');
    return plain(v.result ?? v.text ?? null);
  };
  return wb.worksheets.map((ws) => {
    const rows = [];
    ws.eachRow((r) => { const out = []; r.eachCell((c, n) => { out[n - 1] = plain(c.value); }); rows.push(out); });
    return rows;
  });
}

/** Reads .xls, .xlsx and .csv (banks also send tab-separated text named .xls). Returns sheets -> rows -> cells. */
export async function readSheets(path) {
  const buf = await readFile(path);
  if (isOle(buf)) return readXls(buf);
  if (buf.subarray(0, 2).toString('latin1') === 'PK') return readXlsx(buf);
  const text = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8');
  if (/^\s*</.test(text.replace(/^\ufeff/, ''))) throw new Error('This spreadsheet is a web page saved as Excel; open it in Excel and save it as .xlsx.');
  return [parseDelimited(text.replace(/^\ufeff/, ''))];
}

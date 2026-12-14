import ExcelJS from 'exceljs';
import { basename, dirname, relative } from 'node:path';
import { totalDebits, totalCredits, reconcileDiff, statementTransactions } from './parsers.js';
import { groupBy, fmtMonth } from './util.js';

const MONEY = '#,##0.00';
const DATE = 'dd-mmm-yyyy';
const HEAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } };
const r2 = (cents) => (cents == null ? null : cents / 100);

function styleHeader(row) {
  row.eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = HEAD_FILL; });
}
function autoWidth(ws, max = 60) {
  ws.columns.forEach((col) => {
    let w = 8;
    col.eachCell({ includeEmpty: false }, (c) => {
      const v = c.value instanceof Date ? 'dd-mmm-yyyy__' : c.value?.formula ? '1,00,00,000.00' : typeof c.value === 'number' ? c.value.toLocaleString('en-IN', { minimumFractionDigits: 2 }) : String(c.value ?? '');
      w = Math.max(w, v.length + 2);
    });
    col.width = Math.min(w, max);
  });
}
const monthKey = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const monthLabel = (k) => fmtMonth(new Date(k + '-01T00:00:00Z'));
const sheetName = (s) => s.replace(/[\\/?*[\]:]/g, '_').slice(0, 31);

export async function writeExcel(res, path) {
  const txns = res.statements
    .flatMap((s) => s.transactions.map((t) => ({ ...t, card: s.card, bank: s.bank, statementDate: s.statementDate, file: basename(s.sourceFile) })))
    .sort((a, b) => a.card.localeCompare(b.card) || a.txnDate - b.txnDate || a.statementDate - b.statementDate);
  const cards = [...new Set(res.statements.map((s) => s.card))].sort();
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();

  // ---- Summary ----
  const ws = wb.addWorksheet('Summary');
  ws.getCell('A1').value = res.statements.some((s) => s.kind === 'account') ? 'Credit Card and Bank Account Summary' : 'Credit Card Summary';
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = `Generated ${new Date().toLocaleString('en-IN')} from ${res.statements.length} statement(s)`;
  ws.getRow(4).values = ['Card', 'Bank', 'Statements', 'First Statement', 'Last Statement', 'Total Debits', 'Total Credits', 'Transactions'];
  styleHeader(ws.getRow(4));
  let r = 4;
  for (const [card, list] of [...groupBy(res.statements, (s) => s.card)].sort()) {
    r++;
    const dates = list.map((s) => s.statementDate).sort((a, b) => a - b);
    ws.getRow(r).values = [card, list[0].bank, list.length, dates[0], dates[dates.length - 1],
      r2(list.reduce((a, s) => a + totalDebits(s), 0)), r2(list.reduce((a, s) => a + totalCredits(s), 0)),
      list.reduce((a, s) => a + s.transactions.length, 0)];
  }
  r++;
  ws.getRow(r).values = ['TOTAL', null, { formula: `SUM(C5:C${r - 1})` }, null, null,
    { formula: `SUM(F5:F${r - 1})` }, { formula: `SUM(G5:G${r - 1})` }, { formula: `SUM(H5:H${r - 1})` }];
  ws.getRow(r).font = { bold: true };
  for (let k = 5; k <= r; k++) {
    ws.getCell(k, 4).numFmt = DATE; ws.getCell(k, 5).numFmt = DATE;
    ws.getCell(k, 6).numFmt = MONEY; ws.getCell(k, 7).numFmt = MONEY;
  }

  const pivot = (title, groups) => {
    r += 2;
    ws.getCell(r, 1).value = title; ws.getCell(r, 1).font = { bold: true };
    r++;
    ws.getRow(r).values = [title.startsWith('Debits by Month') ? 'Month' : 'Category', ...cards, 'Total'];
    styleHeader(ws.getRow(r));
    for (const [label, list] of groups) {
      r++;
      ws.getRow(r).values = [label, ...cards.map((c) => r2(list.filter((t) => t.card === c).reduce((a, t) => a + t.amount, 0))), r2(list.reduce((a, t) => a + t.amount, 0))];
      for (let c = 2; c <= cards.length + 2; c++) ws.getCell(r, c).numFmt = MONEY;
    }
  };
  const debits = txns.filter((t) => !t.isCredit);
  pivot('Debits by Category', [...groupBy(debits, (t) => t.category)].sort((a, b) => b[1].reduce((x, t) => x + t.amount, 0) - a[1].reduce((x, t) => x + t.amount, 0)));
  pivot('Debits by Month (transaction date)', [...groupBy(debits, (t) => monthKey(t.txnDate))].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => [monthLabel(k), v]));
  autoWidth(ws);

  // ---- All transactions + one sheet per card ----
  txnSheet(wb.addWorksheet('All Transactions', { views: [{ state: 'frozen', ySplit: 1 }] }), txns, true);
  for (const card of cards) txnSheet(wb.addWorksheet(sheetName(card), { views: [{ state: 'frozen', ySplit: 1 }] }), txns.filter((t) => t.card === card), false);

  // ---- Statements ----
  const ss = wb.addWorksheet('Statements', { views: [{ state: 'frozen', ySplit: 1 }] });
  ss.getRow(1).values = ['Card', 'Statement Date', 'Period', 'Previous Balance', 'Debits', 'Credits', 'Closing Balance', 'Total Due', 'Min Due', 'Due Date', 'Credit Limit', 'Reconciled', 'File'];
  styleHeader(ss.getRow(1));
  const baseDir = dirname(path);
  const sorted = [...res.statements].sort((a, b) => a.card.localeCompare(b.card) || a.statementDate - b.statementDate);
  sorted.forEach((s, i) => {
    const row = ss.getRow(i + 2);
    const diff = reconcileDiff(s);
    const all = { transactions: statementTransactions(s) };
    row.values = [s.card, s.statementDate, s.period, r2(s.previousBalance), r2(totalDebits(all)), r2(totalCredits(all)), r2(s.totalOutstanding),
      r2(s.totalDue), r2(s.minDue), s.dueDate, r2(s.creditLimit),
      diff == null ? 'n/a' : Math.abs(diff) <= 100 ? 'Yes' : `No (${(diff / 100).toFixed(2)})`, relative(baseDir, s.sourceFile)];
    row.getCell(2).numFmt = DATE; row.getCell(10).numFmt = DATE;
    for (const c of [4, 5, 6, 7, 8, 9, 11]) row.getCell(c).numFmt = MONEY;
    if (diff != null && Math.abs(diff) > 100) row.getCell(12).font = { color: { argb: 'FFFF0000' } };
  });
  ss.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, sorted.length + 1), column: 13 } };
  autoWidth(ss);

  // ---- Notes ----
  const nw = wb.addWorksheet('Notes');
  nw.getCell('A1').value = 'Notes / Issues';
  styleHeader(nw.getRow(1));
  if (!res.issues.length) nw.getCell('A2').value = 'None - all statements read and reconciled.';
  res.issues.forEach((t, i) => { nw.getCell(i + 2, 1).value = t; });
  nw.getColumn(1).width = 140;

  await wb.xlsx.writeFile(path);
}

function txnSheet(ws, txns, includeCard) {
  const cols = [...(includeCard ? ['Card', 'Bank'] : []), 'Txn Date', 'Statement Date', 'Description', 'Category', 'Debit', 'Credit', ...(includeCard ? [] : ['Cumulative (Dr - Cr)']), 'Source File'];
  ws.getRow(1).values = cols;
  styleHeader(ws.getRow(1));
  const d0 = includeCard ? 3 : 1; // first date column
  let run = 0;
  txns.forEach((t, i) => {
    run += t.isCredit ? -t.amount : t.amount;
    const row = ws.getRow(i + 2);
    row.values = [...(includeCard ? [t.card, t.bank] : []), t.txnDate, t.statementDate, t.description, t.category,
      t.isCredit ? null : t.amount / 100, t.isCredit ? t.amount / 100 : null, ...(includeCard ? [] : [run / 100]), t.file];
    row.getCell(d0).numFmt = DATE; row.getCell(d0 + 1).numFmt = DATE;
    for (let c = d0 + 4; c <= d0 + (includeCard ? 5 : 6); c++) row.getCell(c).numFmt = MONEY;
  });
  const n = txns.length + 1;
  const tr = ws.getRow(n + 1);
  const dc = ws.getColumn(d0 + 4).letter, cc = ws.getColumn(d0 + 5).letter;
  tr.getCell(d0 + 2).value = 'TOTAL';
  tr.getCell(d0 + 4).value = { formula: `SUM(${dc}2:${dc}${Math.max(n, 2)})` };
  tr.getCell(d0 + 5).value = { formula: `SUM(${cc}2:${cc}${Math.max(n, 2)})` };
  tr.getCell(d0 + 4).numFmt = MONEY; tr.getCell(d0 + 5).numFmt = MONEY;
  tr.font = { bold: true };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(n, 1), column: cols.length } };
  autoWidth(ws);
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { parseAccountPdf, parseAccountSheet } from '../src/accounts.js';
import { categorizeAccount } from '../src/categorizer.js';
import { reconcileDiff } from '../src/parsers.js';
import { processFolder, toDto } from '../src/processor.js';
import { buildServer } from '../src/server.js';
import { parseDelimited } from '../src/tables.js';
import { readXls } from '../src/xls.js';
import { kotak, makeXls, tempDir, writePdf } from './helpers.js';

const amounts = (st) => st.transactions.map((t) => (t.isCredit ? 1 : -1) * t.amount / 100);
const AXIS = [
  ['IFSC Code :- UTIB0000001'], ['Statement of Account No - 900000000001111 for the period (From : 01-04-2026 To : 30-04-2026)'],
  ['SRL NO', 'Tran Date', 'CHQNO', 'PARTICULARS', 'DR', 'CR', 'BAL', 'SOL'],
  [1, '02-04-2026', '-', 'UPI/P2M/100000000001/CRED Club   /paymen/AXIS BANK', '   100.00', ' ', '  900.00', '1'],
  [2, '03-04-2026', '-', 'NEFT/MB/AXOMB00000000001/Own Name/KOTAK MAHINDRA BANK /', '   300.00', ' ', '  600.00', '1'],
  [3, '04-04-2026', '-', 'UPI/P2M/100000000002/SOME PHARMACY/AIRTEL PAYMENTS BANK', '    50.00', ' ', '  550.00', '1'],
];
const AXIS_PDF = [
  'IFSC Code :UTIB0000001', 'Statement of Axis Account No :900000000001111 for the period (From : 01-04-2026 To : 30-04-2026)',
  'Tran Date  |  Value Date  |  Transaction Particulars  |  Chq No  |  Amount(INR)  |  DR/CR  |  Balance(INR) Branch Name',
  'OPENING BALANCE  |  1000.00', 'UPI/P2M/100000000001/CRED Club  |  /paymen/AXIS',
  '02-04-2026  |  02-04-2026 BANK  |  100.00  |  DR  |  900.00  |  BRANCH', '<<PAGE-END>>',
  'NEFT/MB/AXOMB00000000001/Own Name/KOTAK', '03-04-2026  |  03-04-2026 MAHINDRA BANK /  |  300.00  |  DR  |  600.00  |  BRANCH',
  '04-04-2026  |  04-04-2026 UPI/P2M/100000000002/SOME PHARMACY/AIRTEL PAYMENTS BANK  |  50.00  |  DR  |  550.00  |  BRANCH',
  'TRANSACTION TOTAL DR/CR  |  450.00/0.00', 'CLOSING BALANCE  |  550.00', 'Legends :',
];
const KOTAK_CSV = `"Own Name","","","","Account No.","8000002222"
"","","","","Period","From 01/04/2026 To 30/04/2026"
"","","","","IFSC","KKBK0000001"
"Sl. No.","Transaction Date","Value Date","Description","Chq /Ref No.","Amount","Dr / Cr","Balance","Dr / Cr"
"1","03-04-2026 10:00:00","03-04-2026","NEFT AXOMB00000000001 OWN NAME","N-1","300.00","CR","1,300.00","CR"
"2","05-04-2026 10:00:00","05-04-2026","UPI/Cafe, ""One""/100000000003/UPI","UPI-1","200.00","DR","1,100.00","CR"
"Closing Balance as on 30/04/2026 INR 1,100.00"
`;
const csv = (rows) => rows.map((r) => r.map((v) => `"${v}"`).join(',')).join('\n');
const read = (folder, extra) => processFolder({ folder, moveFiles: false, writeWorkbook: false, ...extra });

test('account spreadsheets: separate Dr/Cr columns and amount + Dr/Cr column', () => {
  const axis = parseAccountSheet(AXIS);
  assert.equal(axis.card, 'Axis Acct 1111');
  assert.deepEqual(amounts(axis), [-100, -300, -50]);
  assert.deepEqual([axis.previousBalance, axis.totalOutstanding, reconcileDiff(axis)], [100000, 55000, 0]);
  const kot = parseAccountSheet(parseDelimited(KOTAK_CSV));
  assert.equal(kot.card, 'Kotak Acct 2222');
  assert.deepEqual(amounts(kot), [300, -200]);
  assert.equal(kot.transactions[1].description, 'UPI/Cafe, "One"/100000000003/UPI');
  assert.equal(reconcileDiff(kot), 0);
});

test('newest-first spreadsheets are put in date order', () => {
  const st = parseAccountSheet([...AXIS.slice(0, 3), ...AXIS.slice(3).reverse()]);
  assert.deepEqual(amounts(st), [-100, -300, -50]);
  assert.equal(reconcileDiff(st), 0);
});

test('legacy .xls files are read, including strings split over records', () => {
  const [rows] = readXls(makeXls(AXIS));
  assert.deepEqual(rows.map((r) => [...r]), AXIS);
});

test('Axis PDF', () => {
  const st = parseAccountPdf(AXIS_PDF);
  assert.equal(st.card, 'Axis Acct 1111');
  assert.deepEqual(amounts(st), [-100, -300, -50]);
  assert.equal(st.transactions[1].description, 'NEFT/MB/AXOMB00000000001/Own Name/KOTAK MAHINDRA BANK /');
  assert.equal(reconcileDiff(st), 0);
});

test('Kotak PDF: direction comes from the balance', () => {
  const st = parseAccountPdf([
    '01 Apr 2026 - 30 Apr 2026', 'Account No. 8000002222', 'MICR 1 IFSC Code KKBK0000001', 'Savings Account Transactions',
    '#  |  Date  |  Description  |  Chq/Ref. No.  |  Withdrawal (Dr.)  |  Deposit (Cr.)  |  Balance',
    '-  |  -  |  Opening Balance  |  -  |  -  |  -  |  1,000.00',
    '1  |  03 Apr 2026 NEFT AXOMB00000000001 OWN  |  NEFTINW-1  |  300.00  |  1,300.00', 'Statement Generated on 1 May 2026  |  Page 1 of 2', '<<PAGE-END>>',
    'Account No. 8000002222', '#  |  Date  |  Description  |  Chq/Ref. No.  |  Withdrawal (Dr.)  |  Deposit (Cr.)  |  Balance', 'NAME',
    '2  |  05 Apr 2026 UPI/Cafe/100000000003/UPI UPI-600000000001  |  200.00  |  1,100.00', 'Account Summary', 'Savings Account (SA):  |  1,000.00  |  1,100.00',
  ]);
  assert.deepEqual(amounts(st), [300, -200]);
  assert.deepEqual(st.transactions.map((t) => t.description), ['NEFT AXOMB00000000001 OWN NAME', 'UPI/Cafe/100000000003/UPI']);
  assert.deepEqual([st.previousBalance, reconcileDiff(st)], [100000, 0]);
});

test('SBI PDF: text above and below the dated line', () => {
  const st = parseAccountPdf([
    'State Bank of India', 'Account Number  |  : 30000003333(Sr.Citize', 'IFSC Code  |  : SBIN0000001', 'Statement From : 01-04-2026 to 30-04-2026', 'Balance',
    'DEP TFR', '02/04/2026  |  02/04/2026  |  NEFT*ABC  |  -  |  -  |  2,000.00  |  3,000.00', 'XYZ LTD', 'POS ATM PURCH',
    '03/04/2026  |  03/04/2026  |  -  |  500.00  |  -  |  2,500.00', 'SHOP', 'Page no. 1', '<<PAGE-END>>',
    'Statement Summary : 01-04-2026 To 30-04-2026', 'Brought Forward ( ) Dr Count Cr Count  |  Closing Balance ( )', '1,000.00CR  |  1  |  1  |  500.00  |  2,000.00  |  2,500.00CR',
  ]);
  assert.equal(st.card, 'SBI Acct 3333');
  assert.deepEqual(st.transactions.map((t) => t.description), ['DEP TFR NEFT*ABC XYZ LTD', 'POS ATM PURCH SHOP']);
  assert.deepEqual([amounts(st), reconcileDiff(st)], [[2000, -500], 0]);
});

test('PDF and spreadsheet of one account are counted once; overlapping periods add only what is new', async (t) => {
  const dir = await tempDir(t);
  await writeFile(join(dir, 'axis.xls'), makeXls(AXIS));
  await writeFile(join(dir, 'axis-copy.csv'), csv(AXIS));
  const later = [AXIS[0], ['Statement of Account No - 900000000001111 for the period (From : 04-04-2026 To : 31-05-2026)'], AXIS[2], AXIS[5],
    [4, '06-05-2026', '-', 'CASH DEPOSIT', ' ', '25.00', '575.00', '1']];
  await writeFile(join(dir, 'axis-may.csv'), csv(later));
  const res = await read(dir);
  assert.equal(res.statements.length, 2);
  assert.equal(res.statements.flatMap((s) => s.transactions).length, 4);
  assert.deepEqual(res.issues.map((i) => i.split(' ')[0]), ['DUPLICATE']);
  assert.ok(toDto(res).statementList.every((s) => s.reconciled));
});

test('versions that disagree, and broken balances, are reported', async (t) => {
  const dir = await tempDir(t);
  await writeFile(join(dir, 'a.csv'), csv(AXIS));
  await writeFile(join(dir, 'b.csv'), csv(AXIS.filter((_, i) => i !== 4))); // one transaction missing
  const { issues } = await read(dir);
  assert.ok(issues.some((i) => /^CHECK .*does not fully match/.test(i)), issues.join('\n'));
  await writeFile(join(dir, 'a.csv'), '');
  assert.ok((await read(dir)).issues.some((i) => /^CHECK b\.csv .*running balance/.test(i)));
});

test('card and account folders are merged into one workbook and account files stay where they are', async (t) => {
  const dir = await tempDir(t);
  const folder = join(dir, 'cards'), accountFolder = join(dir, 'accounts');
  await writePdf(join(folder, 'k.pdf'), kotak('02/01/2025 SHOP 5.00'));
  await mkdir(accountFolder);
  await writeFile(join(accountFolder, 'axis.xls'), makeXls(AXIS));
  await writeFile(join(accountFolder, 'kotak.csv'), KOTAK_CSV);
  for (let run = 0; run < 2; run++) { // the second run must not read its own workbook
    const res = await processFolder({ folder, accountFolder });
    assert.deepEqual(toDto(res).cards.map((c) => c.card), ['Axis Acct 1111', 'Kotak Acct 2222', 'Kotak-1234']);
    assert.ok(!res.issues.some((i) => i.startsWith('SKIPPED')));
    const own = res.statements.flatMap((s) => s.transactions).filter((x) => x.category === 'Own Transfer');
    assert.equal(own.length, 2);
  }
  assert.ok(existsSync(join(accountFolder, 'axis.xls')) && existsSync(join(accountFolder, 'kotak.csv')));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(join(folder, 'CreditCard_Transactions.xlsx'));
  assert.equal(wb.getWorksheet('All Transactions').rowCount, 1 + 6 + 1);
  assert.ok(wb.getWorksheet('Axis Acct 1111'));
});

test('nothing in the account folder is moved, even when it lies inside the card folder', async (t) => {
  const dir = await tempDir(t);
  await writePdf(join(dir, 'acc', 'card.pdf'), kotak('02/01/2025 SHOP 5.00'));
  const res = await processFolder({ folder: dir, accountFolder: join(dir, 'acc'), writeWorkbook: false });
  assert.equal(res.statements.length, 1);
  assert.ok(existsSync(join(dir, 'acc', 'card.pdf')));
});

test('account categories', () => {
  for (const [d, credit, cat] of [
    ['UPI/P2M/1/CRED Club /paymen/AXIS BANK', false, 'Card Bill Payment'], ['UPI/P2M/1/SOME PHARMACY/AIRTEL PAYMENTS BANK', false, 'Medical'],
    ['UPI/Wealthy/1/Pay', false, 'Investment'], ['ATM-CASH-AXIS/X/1', false, 'Cash Withdrawal'], ['UPI/P2A/1/SOMEONE/rent/ICICI Bank', false, 'Transfer to Others'],
    ['CEMTEX DEP ITDTAX REFUND', true, 'Money Received'], ['Int.Pd:1:01-04-2026', true, 'Interest Earned'], ['REV-UPI/SHOP/1', true, 'Refund/Reversal'],
  ]) assert.equal(categorizeAccount(d, credit), cat, d);
});

test('API accepts accountFolder and reports a missing one', async (t) => {
  const dir = await tempDir(t);
  await mkdir(join(dir, 'c')); await mkdir(join(dir, 'a'));
  await writeFile(join(dir, 'a', 'kotak.csv'), KOTAK_CSV);
  const app = buildServer({ logger: false });
  t.after(() => app.close());
  const get = (a) => app.inject(`/api/data?folder=${encodeURIComponent(join(dir, 'c'))}${a ? '&accountFolder=' + encodeURIComponent(join(dir, a)) : ''}`);
  assert.equal((await get('a')).json().transactions, 2);
  assert.equal((await get('')).json().transactions, 0);
  assert.equal((await get('nope')).statusCode, 400);
});

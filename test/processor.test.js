import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { processFolder, toDto } from '../src/processor.js';
import { kotak, tempDir, writePdf } from './helpers.js';

const read = (folder) => processFolder({ folder, moveFiles: false, writeWorkbook: false });
const ofKind = (res, kind) => res.issues.filter((i) => i.startsWith(kind + ' '));

// ---------- duplicates ----------
test('different cards with unreadable numbers and the same date are both counted', async (t) => {
  const dir = await tempDir(t);
  await writePdf(join(dir, 'hdfc.pdf'), ['HDFC Bank', 'Statement Date 15/01/2025', '02/01/2025 SHOP ONE 100.00']);
  await writePdf(join(dir, 'icici.pdf'), ['ICICI Bank', 'Statement Date 15/01/2025', '03/01/2025 SHOP TWO 900.00']);
  const res = await read(dir);
  assert.equal(res.statements.length, 2);
  assert.equal(toDto(res).totalDebits, 1000);
  assert.equal(ofKind(res, 'DUPLICATE').length, 0);
  assert.equal(ofKind(res, 'NOTE').length, 1);
});

test('the same statement twice is counted once, with or without a readable card number', async (t) => {
  for (const lines of [kotak('02/01/2025 SHOP 5.00'), ['HDFC Bank', 'Statement Date 15/01/2025', '02/01/2025 SHOP 5.00']]) {
    const dir = await tempDir(t);
    await writePdf(join(dir, 'a.pdf'), lines);
    await writePdf(join(dir, 'copy', 'b.pdf'), lines);
    const res = await read(dir);
    assert.equal(res.statements.length, 1);
    assert.equal(ofKind(res, 'DUPLICATE').length, 1);
  }
});

// ---------- bank detection ----------
test('a merchant named after another bank does not change the detected bank', async (t) => {
  const dir = await tempDir(t);
  await writePdf(join(dir, 'kotak.pdf'), kotak('02/01/2025 INDUSIND BANK TRANSFER 500.00'));
  await writePdf(join(dir, 'other.pdf'), ['HDFC Bank', 'Card Number 4111 XXXX XXXX 9999', 'Statement Date 15/01/2025', '02/01/2025 KOTAK SECURITIES 70.00']);
  const res = await read(dir);
  assert.deepEqual(res.statements.map((s) => s.card).sort(), ['Card-9999', 'Kotak-1234']);
  assert.equal(ofKind(res, 'SKIPPED').length, 0);
});

test('an SBI statement with an IndusInd merchant is read as SBI', async (t) => {
  const dir = await tempDir(t);
  await writePdf(join(dir, 'sbi.pdf'), [
    'SBI Card', 'Credit Card Number', 'XXXX XXXX XXXX XX93', ['Credit Limit', 'Statement Date'], ['1,00,000.00', '15 Jan 2025'],
    ['Date', 'Transaction Details', 'Amount'], 'INDUSIND BANK', '02 Jan 25 500.00 D',
  ]);
  const [st] = (await read(dir)).statements;
  assert.equal(st?.card, 'SBI-XX93');
  assert.equal(st.transactions.length, 1);
});

test('an IndusInd statement is still read as IndusInd', async (t) => {
  const dir = await tempDir(t);
  await writePdf(join(dir, 'i.pdf'), [
    'favouring IndusInd Bank Credit Card No. 4111XXXXXXXX5678', '01/01/2025 To 31/01/2025', 'Previous Balance', '0.00 DR',
    ['02/01/2025 KOTAK SHOP', '3', '250.00 DR'],
  ]);
  const [st] = (await read(dir)).statements;
  assert.equal(st?.card, 'IndusInd-5678');
  assert.equal(st.transactions.length, 1);
});

// ---------- reconciliation notes ----------
test('statements that cannot be reconciled are reported, once per card', async (t) => {
  const dir = await tempDir(t);
  await writePdf(join(dir, 'jan.pdf'), kotak('02/01/2025 SHOP 5.00'));
  await writePdf(join(dir, 'feb.pdf'), ['Kotak Mahindra Bank', 'Card Number 4111 XXXX XXXX 1234', 'Statement Date 15/02/2025', '02/02/2025 SHOP 6.00']);
  const unchecked = ofKind(await read(dir), 'UNCHECKED');
  assert.equal(unchecked.length, 1);
  assert.match(unchecked[0], /Kotak-1234: 2 of 2 /);
});

test('a statement that reconciles raises no issue', async (t) => {
  const dir = await tempDir(t);
  await writePdf(join(dir, 'k.pdf'), kotak('Rs. 100.00 - Rs. 0.00 + Rs. 5.00 = Rs. 105.00', '02/01/2025 SHOP 5.00'));
  assert.deepEqual((await read(dir)).issues, []);
});

// ---------- empty folders ----------
test('only folders emptied by the move are removed', async (t) => {
  const dir = await tempDir(t);
  await writePdf(join(dir, 'inbox', 'new', 'k.pdf'), kotak('02/01/2025 SHOP 5.00'));
  await writePdf(join(dir, 'mixed', 'k2.pdf'), ['Kotak Mahindra Bank', 'Card Number 4111 XXXX XXXX 1234', 'Statement Date 15/02/2025']);
  await mkdir(join(dir, 'mixed', 'keep'));
  await mkdir(join(dir, 'empty', 'nested'), { recursive: true });
  const res = await processFolder({ folder: dir });
  assert.equal(res.moved, 2);
  assert.ok(existsSync(join(dir, 'Kotak-1234', '2025', 'k.pdf')));
  assert.ok(!existsSync(join(dir, 'inbox')), 'emptied folders are cleaned up');
  assert.ok(existsSync(join(dir, 'mixed', 'keep')), 'empty folder next to a moved PDF stays');
  assert.ok(existsSync(join(dir, 'empty', 'nested')), 'unrelated empty folder stays');
});

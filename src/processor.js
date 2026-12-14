import { readdir, mkdir, rename, copyFile, unlink, rmdir, stat, access } from 'node:fs/promises';
import { join, basename, dirname, resolve, extname, relative } from 'node:path';
import { parseStatement, totalDebits, totalCredits, reconcileDiff, statementTransactions } from './parsers.js';
import { mergeAccounts, markOwnTransfers } from './accounts.js';
import { NON_SPEND } from './categorizer.js';
import { writeExcel } from './excel.js';
import { groupBy, fmtDate as fmt, fmtMonth as monYear } from './util.js';

export const EXCEL_NAME = 'CreditCard_Transactions.xlsx';
const money = (c) => (c / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function yearFolder(d, financialYear) {
  if (!financialYear) return String(d.getUTCFullYear());
  const start = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return `FY${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Statement files under `dir`: PDFs and spreadsheets, except the workbook this service writes and Excel's "~$" lock files. */
async function listFiles(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(p)));
    else if (e.isFile() && /\.(pdf|xlsx?|csv)$/i.test(e.name) && e.name !== EXCEL_NAME && !e.name.startsWith('~$')) out.push(p);
  }
  return out.sort();
}

const exists = (p) => access(p).then(() => true, () => false);

async function uniquePath(p) {
  if (!(await exists(p))) return p;
  const ext = extname(p); const base = p.slice(0, -ext.length);
  for (let n = 2; ; n++) { const c = `${base} (${n})${ext}`; if (!(await exists(c))) return c; }
}

async function moveFile(src, dst) {
  try { await rename(src, dst); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    await copyFile(src, dst); await unlink(src);
  }
}

/** Removes `dir` and then its parents while they are empty, stopping at `root` (which is kept). */
async function removeIfEmpty(dir, root) {
  while (relative(root, dir) && (await readdir(dir).catch(() => null))?.length === 0) {
    try { await rmdir(dir); } catch { return; } // in use: leaving an empty folder behind is harmless
    dir = dirname(dir);
  }
}

/** Identifies a statement by its content, for when the card number is not fully known. */
const fingerprint = (st) => JSON.stringify([
  st.period, st.previousBalance, st.totalOutstanding, st.totalDue, st.minDue, st.creditLimit,
  st.transactions.map((t) => [t.txnDate, t.description, t.amount, t.isCredit]),
]);

const safeName = (s) => s.replace(/[<>:"/\\|?*]/g, '_');

/**
 * Reads every statement under `folder` (and the optional `accountFolder`), optionally moves credit card PDFs of
 * `folder` into <Card>/<Year>/ - bank account files are never moved - and writes CreditCard_Transactions.xlsx into the folder.
 */
export async function processFolder({ folder, accountFolder, password, moveFiles = true, financialYear = false, writeWorkbook = true }, log = () => {}, progress = () => {}) {
  folder = resolve(folder);
  if (!(await stat(folder).catch(() => null))?.isDirectory()) throw Object.assign(new Error(`Folder not found: ${folder}`), { statusCode: 400 });
  if (accountFolder) {
    accountFolder = resolve(accountFolder);
    if (!(await stat(accountFolder).catch(() => null))?.isDirectory()) throw Object.assign(new Error(`Folder not found: ${accountFolder}`), { statusCode: 400 });
  }
  const res = { folder, statements: [], issues: [], moved: 0, excelPath: '' };
  const files = await listFiles(folder);
  const movable = new Set(files);
  // one folder may contain the other: read each file once, and move nothing that is in the account folder
  if (accountFolder) for (const f of await listFiles(accountFolder)) { if (!movable.delete(f)) files.push(f); }
  log(`Found ${files.length} statement file(s).`);

  // 1) read every file
  const parsed = [];
  for (const [i, f] of files.entries()) {
    progress(i, files.length, basename(f));
    try { parsed.push(await parseStatement(f, password)); }
    catch (e) {
      const msg = e?.name === 'PasswordException' ? 'PDF is password protected - supply the password and run again.' : e.message;
      res.issues.push(`SKIPPED ${basename(f)}: ${msg}`);
      log(`  ! ${basename(f)}: ${msg}`);
    }
  }

  // 2) cards printed with only the last 2 digits (e.g. SBI "XX93") -> match a known full number of the same bank
  for (const st of parsed.filter((s) => /^XX\d{2}$/.test(s.cardLast))) {
    const matches = [...new Set(parsed.filter((p) => p.bank === st.bank && !p.cardLast.startsWith('X') && p.cardLast.endsWith(st.cardLast.slice(2))).map((p) => p.cardLast))];
    if (matches.length === 1) st.cardLast = matches[0];
  }

  // 3) credit cards: move + de-duplicate
  const seen = new Map();     // statement key -> first statement with it
  const sameLabel = new Map(); // card + date -> first statement with it
  const emptied = new Set();  // folders PDFs were moved out of
  for (const st of parsed.filter((s) => s.kind === 'card')) {
    const f = st.sourceFile;
    if (moveFiles && movable.has(f)) {
      const destDir = join(folder, safeName(st.card), yearFolder(st.statementDate, financialYear));
      let dest = join(destDir, basename(f));
      if (resolve(dest).toLowerCase() !== resolve(f).toLowerCase()) {
        await mkdir(destDir, { recursive: true });
        dest = await uniquePath(dest);
        await moveFile(f, dest);
        emptied.add(dirname(f));
        res.moved++;
      }
      st.sourceFile = dest;
    }
    const label = `${st.card}|${st.statementDate.toISOString().slice(0, 10)}`;
    // "Card-XXXX" or "SBI-XX93" can stand for several cards, so those must also match on content
    const key = st.cardLast.includes('X') ? `${label}|${fingerprint(st)}` : label;
    if (seen.has(key)) {
      res.issues.push(`DUPLICATE ${basename(f)} is the same statement as ${basename(seen.get(key).sourceFile)} (${st.card}, ${fmt(st.statementDate)}) - counted once.`);
      log(`  = ${basename(f)}: duplicate of ${basename(seen.get(key).sourceFile)}`);
      continue;
    }
    seen.set(key, st);
    if (sameLabel.has(label))
      res.issues.push(`NOTE ${basename(f)} and ${basename(sameLabel.get(label).sourceFile)} are both ${st.card}, ${fmt(st.statementDate)} but have different contents - both counted. The full card number could not be read, so ${st.card} may combine several cards.`);
    else sameLabel.set(label, st);
    res.statements.push(st);
    const diff = reconcileDiff(st);
    if (diff != null && Math.abs(diff) > 100)
      res.issues.push(`CHECK ${basename(f)} (${st.card}, ${fmt(st.statementDate)}): transactions differ from statement totals by ${money(diff)}.`);
    log(`  OK ${basename(f)} -> ${st.card}, ${fmt(st.statementDate)}, ${st.transactions.length} txn`);
  }

  // 4) bank accounts: the same account as PDF and spreadsheet is counted once
  const accounts = mergeAccounts(parsed.filter((s) => s.kind === 'account'), (m) => { res.issues.push(m); log(`  = ${m}`); });
  for (const st of accounts) {
    res.statements.push(st);
    const diff = reconcileDiff(st);
    if (st.balanceBreaks || (diff != null && Math.abs(diff) > 100))
      res.issues.push(`CHECK ${basename(st.sourceFile)} (${st.card}): the running balance does not add up (${st.balanceBreaks} place(s), total difference ${money(diff ?? 0)}) - a transaction may be missing or misread.`);
    log(`  OK ${basename(st.sourceFile)} -> ${st.card}, ${st.period}, ${st.transactions.length} txn`);
  }
  markOwnTransfers(accounts);

  const byCard = groupBy(res.statements, (s) => s.card);
  // statements without readable balances were not verified: say so instead of implying they were
  for (const [card, list] of byCard) {
    const n = list.filter((s) => reconcileDiff(s) == null).length;
    if (n) res.issues.push(`UNCHECKED ${card}: ${n} of ${list.length} statement(s) could not be reconciled because the opening or closing balance was not found.`);
  }

  // gaps in monthly card statements (account statements cover any period)
  for (const [card, list] of byCard) {
    if (list[0].kind === 'account') continue;
    const months = [...new Set(list.map((s) => s.statementDate.getUTCFullYear() * 12 + s.statementDate.getUTCMonth()))].sort((a, b) => a - b);
    for (let k = 1; k < months.length; k++) {
      const gap = months[k] - months[k - 1];
      if (gap > 1) {
        const d = (m) => monYear(new Date(Date.UTC(Math.floor(m / 12), m % 12, 1)));
        res.issues.push(`GAP ${card}: no statement between ${d(months[k - 1])} and ${d(months[k])} (${gap - 1} month(s) missing - may be months with no activity).`);
      }
    }
  }

  progress(files.length, files.length, '');
  for (const dir of emptied) await removeIfEmpty(dir, folder);
  res.excelPath = join(folder, EXCEL_NAME);
  if (writeWorkbook) {
    await writeExcel(res, res.excelPath);
    log(`Excel written: ${res.excelPath}`);
  }
  return res;
}

const iso = (d) => (d ? d.toISOString().slice(0, 10) : null);
const rs = (c) => (c == null ? null : c / 100);

/** Full data for the web UI: summary + every statement and transaction (amounts in rupees, dates ISO). */
export function toDto(res) {
  const statements = [...res.statements].sort((a, b) => a.card.localeCompare(b.card) || a.statementDate - b.statementDate).map((s) => {
    const diff = reconcileDiff(s);
    const all = { transactions: statementTransactions(s) };
    return {
      card: s.card, bank: s.bank, kind: s.kind, statementDate: iso(s.statementDate), period: s.period,
      previousBalance: rs(s.previousBalance), debits: rs(totalDebits(all)), credits: rs(totalCredits(all)),
      closingBalance: rs(s.totalOutstanding), totalDue: rs(s.totalDue), minDue: rs(s.minDue),
      dueDate: iso(s.dueDate), creditLimit: rs(s.creditLimit),
      reconciled: diff == null ? null : Math.abs(diff) <= 100, difference: rs(diff),
      file: relative(res.folder, s.sourceFile), transactions: all.transactions.length,
    };
  });
  const transactions = res.statements
    .flatMap((s) => s.transactions.map((t) => ({
      card: s.card, bank: s.bank, kind: s.kind, txnDate: iso(t.txnDate), statementDate: iso(s.statementDate),
      description: t.description, category: t.category,
      debit: t.isCredit ? 0 : t.amount / 100, credit: t.isCredit ? t.amount / 100 : 0,
      file: relative(res.folder, s.sourceFile),
    })))
    .sort((a, b) => a.card.localeCompare(b.card) || a.txnDate.localeCompare(b.txnDate));
  return { ...summarize(res), statementList: statements, transactionList: transactions, nonSpend: NON_SPEND, generatedAt: new Date().toISOString() };
}

/** JSON-friendly summary of a run (amounts in rupees). */
export function summarize(res) {
  const txns = res.statements.flatMap((s) => s.transactions.map((t) => ({ ...t, card: s.card })));
  return {
    folder: res.folder,
    excelPath: res.excelPath,
    statements: res.statements.length,
    transactions: txns.length,
    moved: res.moved,
    totalDebits: res.statements.reduce((a, s) => a + totalDebits(s), 0) / 100,
    totalCredits: res.statements.reduce((a, s) => a + totalCredits(s), 0) / 100,
    cards: [...groupBy(res.statements, (s) => s.card)].sort().map(([card, list]) => ({
      card,
      bank: list[0].bank,
      kind: list[0].kind,
      statements: list.length,
      first: list.map((s) => s.statementDate).sort((a, b) => a - b)[0].toISOString().slice(0, 10),
      last: list.map((s) => s.statementDate).sort((a, b) => b - a)[0].toISOString().slice(0, 10),
      debits: list.reduce((a, s) => a + totalDebits(s), 0) / 100,
      credits: list.reduce((a, s) => a + totalCredits(s), 0) / 100,
      transactions: list.reduce((a, s) => a + s.transactions.length, 0),
      unreconciled: list.filter((s) => { const d = reconcileDiff(s); return d != null && Math.abs(d) > 100; }).length,
    })),
    issues: res.issues,
  };
}

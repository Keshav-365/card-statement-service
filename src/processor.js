import { readdir, mkdir, rename, copyFile, unlink, rmdir, stat, access } from 'node:fs/promises';
import { join, basename, dirname, resolve, extname, relative } from 'node:path';
import { parseStatement, totalDebits, totalCredits, reconcileDiff } from './parsers.js';
import { writeExcel } from './excel.js';
import { groupBy, fmtDate as fmt, fmtMonth as monYear } from './util.js';

export const EXCEL_NAME = 'CreditCard_Transactions.xlsx';
const money = (c) => (c / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function yearFolder(d, financialYear) {
  if (!financialYear) return String(d.getUTCFullYear());
  const start = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return `FY${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

async function listPdfs(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listPdfs(p)));
    else if (e.isFile() && extname(e.name).toLowerCase() === '.pdf') out.push(p);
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
 * Reads every statement PDF under `folder`, optionally moves each into <Card>/<Year>/,
 * and writes CreditCard_Transactions.xlsx into the folder.
 */
export async function processFolder({ folder, password, moveFiles = true, financialYear = false, writeWorkbook = true }, log = () => {}, progress = () => {}) {
  folder = resolve(folder);
  if (!(await stat(folder).catch(() => null))?.isDirectory()) throw Object.assign(new Error(`Folder not found: ${folder}`), { statusCode: 400 });
  const res = { folder, statements: [], issues: [], moved: 0, excelPath: '' };
  const files = await listPdfs(folder);
  log(`Found ${files.length} PDF file(s).`);

  // 1) read every PDF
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

  // 3) move + de-duplicate
  const seen = new Map();     // statement key -> first statement with it
  const sameLabel = new Map(); // card + date -> first statement with it
  const emptied = new Set();  // folders PDFs were moved out of
  for (const st of parsed) {
    const f = st.sourceFile;
    if (moveFiles) {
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

  const byCard = groupBy(res.statements, (s) => s.card);
  // statements without readable balances were not verified: say so instead of implying they were
  for (const [card, list] of byCard) {
    const n = list.filter((s) => reconcileDiff(s) == null).length;
    if (n) res.issues.push(`UNCHECKED ${card}: ${n} of ${list.length} statement(s) could not be reconciled because the opening or closing balance was not found.`);
  }

  // gaps in monthly statements
  for (const [card, list] of byCard) {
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
    return {
      card: s.card, bank: s.bank, statementDate: iso(s.statementDate), period: s.period,
      previousBalance: rs(s.previousBalance), debits: rs(totalDebits(s)), credits: rs(totalCredits(s)),
      closingBalance: rs(s.totalOutstanding), totalDue: rs(s.totalDue), minDue: rs(s.minDue),
      dueDate: iso(s.dueDate), creditLimit: rs(s.creditLimit),
      reconciled: diff == null ? null : Math.abs(diff) <= 100, difference: rs(diff),
      file: relative(res.folder, s.sourceFile), transactions: s.transactions.length,
    };
  });
  const transactions = res.statements
    .flatMap((s) => s.transactions.map((t) => ({
      card: s.card, bank: s.bank, txnDate: iso(t.txnDate), statementDate: iso(s.statementDate),
      description: t.description, category: t.category,
      debit: t.isCredit ? 0 : t.amount / 100, credit: t.isCredit ? t.amount / 100 : 0,
      file: relative(res.folder, s.sourceFile),
    })))
    .sort((a, b) => a.card.localeCompare(b.card) || a.txnDate.localeCompare(b.txnDate));
  return { ...summarize(res), statementList: statements, transactionList: transactions, generatedAt: new Date().toISOString() };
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

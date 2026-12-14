import { basename } from 'node:path';
import { readLines } from './pdfText.js';
import { categorize } from './categorizer.js';

const SEP = '  |  ';
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

// ---------- helpers (money is kept in paise / integer cents to avoid float errors) ----------
const toCents = (s) => Math.round(parseFloat(s.replace(/,/g, '')) * 100);
export const fromCents = (c) => c / 100;

function num(s) {
  if (s == null) return null;
  const m = s.match(/-?[\d,]+\.\d{2}/);
  return m ? toCents(m[0]) : null;
}
function lastNum(s) {
  if (s == null) return null;
  const ms = s.match(/-?[\d,]+\.\d{2}/g);
  return ms ? toCents(ms[ms.length - 1]) : null;
}
function mkDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m, d));
  return dt.getUTCMonth() === m ? dt : null;
}
/** Parses dd/mm/yyyy, dd-Mon-yyyy, dd Mon yyyy, dd Mon yy. Returns a UTC Date or null. */
export function parseDate(s) {
  if (s == null) return null;
  let m = s.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
  if (m) return mkDate(+m[3], +m[2] - 1, +m[1]);
  m = s.match(/\b(\d{2})[- ]([A-Za-z]{3,4})[- ](\d{4}|\d{2})\b/);
  if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return mkDate(y, MONTHS[m[2].toLowerCase()], +m[1]);
  }
  return null;
}
const find = (L, pred, start = 0) => { for (let i = Math.max(start, 0); i < L.length; i++) if (pred(L[i])) return i; return -1; };
const after = (L, i, off = 1) => (i >= 0 && i + off < L.length ? L[i + off] : null);
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- entry point ----------
export async function parseStatement(path, password) {
  const lines = await readLines(path, password);
  // Detect the bank from everything except the transactions: a merchant can be named after another bank.
  const text = lines.filter((l) => !/^\d{2}\/\d{2}\/\d{4}\s.*\d\.\d{2}\b/.test(l)).join('\n');
  let st;
  // SBI first: its table header is specific, and its descriptions can wrap onto lines of their own
  if (/SBI Card/i.test(text) && lines.some((l) => l.startsWith('Date  |  Transaction Details  |  Amount'))) st = parseSbi(lines, path);
  else if (/INDUSIND/i.test(text)) st = parseIndusInd(lines);
  else if (/kotak/i.test(text)) st = parseGeneric(lines, 'Kotak');
  else st = parseGeneric(lines, 'Card');

  if (!st.statementDate) throw new Error('Could not find the statement date (unsupported statement format).');
  st.sourceFile = path;
  for (const t of st.transactions) {
    t.txnDate ??= st.statementDate;
    t.description = t.description.split(SEP).join(' ').replace(/^\|\s*/, '').replace(/\s{2,}/g, ' ').trim();
    t.category = categorize(t.description, t.isCredit);
  }
  return st;
}

function newStatement(bank) {
  return {
    bank, cardLast: 'XXXX', get card() { return `${this.bank}-${this.cardLast}`; },
    statementDate: null, period: '', previousBalance: null, totalOutstanding: null,
    totalDue: null, minDue: null, dueDate: null, creditLimit: null, sourceFile: '', transactions: [],
  };
}

// ---------- IndusInd ----------
function parseIndusInd(L) {
  const st = newStatement('IndusInd');
  const all = L.join('\n');
  const cm = all.match(/favouring IndusInd Bank Credit Card No\.\s*\d{4}X+(\d{4})/) || all.match(/Credit Card No\.\s*\d{4}X+(\d{4})/);
  if (cm) st.cardLast = cm[1];

  // statement date = end of the statement period (the "Statement Date" label floats around in the layout)
  const pm = all.match(/(\d{2}\/\d{2}\/\d{4}) To (\d{2}\/\d{2}\/\d{4})/);
  if (pm) { st.period = `${pm[1]} to ${pm[2]}`; st.statementDate = parseDate(pm[2]); }

  let i = find(L, (l) => l === 'Previous Balance');
  if (i >= 0) { const v = after(L, i); st.previousBalance = num(v) * (v.includes('CR') ? -1 : 1); }
  i = find(L, (l) => l.includes('Credit Limit  |  Available Credit Limit'));
  if (i >= 0) { const parts = after(L, i).split(SEP); if (parts.length > 1) st.creditLimit = num(parts[1]); }
  i = find(L, (l) => l === 'Total Amount Due');
  if (i >= 0) { const v = after(L, i); st.totalDue = lastNum(v) * (v.trimEnd().endsWith('CR') ? -1 : 1); }
  i = find(L, (l) => l === 'Minimum Amount Due');
  if (i >= 0) st.minDue = lastNum(after(L, i));
  i = find(L, (l) => l === 'Payment Due Date');
  if (i >= 0) st.dueDate = parseDate(after(L, i));
  i = find(L, (l) => l.startsWith('(Including Loans)'));
  if (i >= 0) {
    for (let k = i + 1; k < Math.min(i + 4, L.length); k++) {
      if (/^\d{2}\/\d{2}\/\d{4}/.test(L[k])) continue; // a transaction line
      const m = L[k].match(/^([\d,]+\.\d{2})\s*(DR|CR)?$/) || L[k].match(/\|\s*([\d,]+\.\d{2})\s*(DR|CR)$/);
      if (m) { st.totalOutstanding = toCents(m[1]) * (m[2] === 'CR' ? -1 : 1); break; }
    }
  }

  const rx = /^(\d{2}\/\d{2}\/\d{4})\s+(.+?)\s+\|\s+-?\d+\s+\|\s+([\d,]+\.\d{2})\s+(DR|CR)\b/;
  for (const l of L) {
    const m = l.match(rx);
    if (!m) continue;
    st.transactions.push({ txnDate: parseDate(m[1]), description: m[2], amount: toCents(m[3]), isCredit: m[4] === 'CR' });
  }
  return st;
}

// ---------- SBI Card ----------
function parseSbi(L, path) {
  const st = newStatement('SBI');
  let i = find(L, (l) => l.endsWith('Credit Card Number'));
  const masked = (after(L, i) || '').match(/XX(\d{2})\s*$/);
  const last2 = masked ? masked[1] : '';
  // SBI prints only the last 2 digits; use a 4-digit number in the file name that ends with them, if any
  const fromName = [...basename(path).replace(/\.pdf$/i, '').matchAll(/(?<!\d)(\d{4})(?!\d)/g)]
    .map((m) => m[1]).find((v) => last2 && v.endsWith(last2) && !v.startsWith('20'));
  st.cardLast = fromName || (last2 ? 'XX' + last2 : 'XXXX');

  i = find(L, (l) => l.endsWith('Statement Date') && l.includes('Credit Limit'));
  if (i >= 0) {
    const parts = after(L, i).split(SEP);
    st.creditLimit = num(parts[0]);
    st.statementDate = parseDate(parts[parts.length - 1]);
  }
  i = find(L, (l) => l.endsWith('Payment Due Date') && l.includes('Available Credit Limit'));
  if (i >= 0) { const parts = after(L, i).split(SEP); st.dueDate = parseDate(parts[parts.length - 1]); }
  i = find(L, (l) => l.startsWith('*Total Amount Due'));
  if (i >= 0) { const v = after(L, i); st.totalDue = num(v) * (v.includes('CR') ? -1 : 1); }
  i = find(L, (l) => l.startsWith('**Minimum Amount Due'));
  if (i >= 0) for (let k = i + 1; k < i + 4 && k < L.length; k++) { const n = lastNum(L[k]); if (n != null && !L[k].includes('Limit')) { st.minDue = n; break; } }

  i = find(L, (l) => l === 'ACCOUNT SUMMARY');
  if (i >= 0) {
    for (let k = i + 1; k < i + 12 && k < L.length; k++) {
      const parts = L[k].split(SEP).map((p) => p.trim());
      if (parts.length === 5 && parts.every((p) => /^-?[\d,]+\.\d{2}( ?(CR|Cr|DR))?$/.test(p))) {
        const sgn = (p) => num(p) * (/CR/i.test(p) ? -1 : 1);
        st.previousBalance = sgn(parts[0]);
        st.totalOutstanding = sgn(parts[4]);
        break;
      }
    }
  }

  // transaction section (descriptions may wrap above/below the dated amount line)
  const s = find(L, (l) => l.startsWith('Date  |  Transaction Details  |  Amount'));
  if (s < 0) return st;
  let e = find(L, (l) => l.startsWith('Transactions highlighted'), s);
  if (e < 0) e = L.length;
  const amtRx = /^(.*?)\s*(?:\|\s*)?([\d,]+\.\d{2})\s+([CD])$/;
  const dateRx = /^(\d{2} [A-Za-z]{3} \d{2})\b\s*(?:\|\s*)?(.*)$/;
  const open = (d) => (d.match(/\(/g) || []).length > (d.match(/\)/g) || []).length;
  let pending = [];
  let last = null;
  let lastOpen = false;
  for (let k = s + 1; k < e; k++) {
    const l = L[k].trim();
    if (l.startsWith('for Statement Period')) {
      const pm = l.match(/(\d{2} [A-Za-z]{3} \d{2}) to (\d{2} [A-Za-z]{3} \d{2})/);
      if (pm) st.period = pm[0];
      continue;
    }
    if (l.startsWith('TRANSACTIONS FOR') || l === '<<PAGE-END>>' || !l) continue;
    const m = l.match(amtRx);
    if (m) {
      let body = m[1].trim();
      let d = null;
      const dm = body.match(dateRx);
      if (dm) { d = parseDate(dm[1]); body = dm[2].trim(); }
      if (!body) body = pending.join(' ');
      pending = [];
      last = { txnDate: d, description: body, amount: toCents(m[2]), isCredit: m[3] === 'C' };
      st.transactions.push(last);
      lastOpen = open(body);
    } else if (last && lastOpen) {
      last.description += ' ' + l;
      lastOpen = open(last.description);
    } else pending.push(l);
  }
  return st;
}

// ---------- Kotak / generic (one transaction per line: date ... amount [Cr]) ----------
function parseGeneric(L, bank) {
  const st = newStatement(bank);
  const all = L.join('\n');
  const cm = all.match(/Card Number\s*(?:\|\s*)?(?:[\dX]{4}[ -]?){3}(\d{4})\b/) || all.match(/\b\d{4,6}X{4,}(\d{4})\b/);
  if (cm) st.cardLast = cm[1];

  // text after a label on the same visual line (tolerates lost spaces in the label)
  const afterLabel = (label) => {
    const rx = new RegExp(label.replace(/ /g, '').split('').map(escapeRx).join('\\s*') + '\\s*(?:\\([^)]*\\))?\\s*:?\\s*(?:\\|\\s*)?(.*)$', 'i');
    for (const l of L) { const m = l.match(rx); if (m) return m[1]; }
    return null;
  };
  st.statementDate = parseDate(afterLabel('Statement Date'));
  st.minDue = num(afterLabel('Minimum Amount Due'));
  st.totalDue = num(afterLabel('Total Amount Due'));
  st.dueDate = parseDate(afterLabel('Remember to Pay By')) || parseDate(afterLabel('Payment Due Date'));
  st.creditLimit = num(afterLabel('Total Credit Limit'));
  const pm = all.match(/from (\d{2}-[A-Za-z]{3}-\d{4}) to (\d{2}-[A-Za-z]{3}-\d{4})/);
  if (pm) st.period = `${pm[1]} to ${pm[2]}`;
  // Kotak summary row: Rs.prev - Rs.pay + Rs.purch = Rs.total
  const sumRx = /Rs\.?\s*([\d,]+\.\d{2})\s*\|?\s*-\s*\|?\s*Rs\.?\s*([\d,]+\.\d{2})\s*\|?\s*\+\s*\|?\s*Rs\.?\s*([\d,]+\.\d{2})\s*\|?\s*=\s*\|?\s*Rs\.?\s*([\d,]+\.\d{2})/;
  for (const l of L) { const m = l.match(sumRx); if (m) { st.previousBalance = toCents(m[1]); st.totalOutstanding = toCents(m[4]); break; } }

  const rx = /^(\d{2}\/\d{2}\/\d{4})\s+(.+?)\s*(?:\|\s*)?([\d,]+\.\d{2})(\s*Cr)?\s*$/i;
  let last = null;
  for (const l of L) {
    const m = l.match(rx);
    if (m) {
      last = { txnDate: parseDate(m[1]), description: m[2].trim().replace(/\|$/, '').trim(), amount: toCents(m[3]), isCredit: !!m[4] };
      st.transactions.push(last);
    } else if (last && /^\([\d,.]+ [A-Z]{3}\)$/.test(l.trim())) last.description += ' ' + l.trim(); // foreign amount line
    else last = null;
  }
  return st;
}

// ---------- derived values ----------
export const totalDebits = (st) => st.transactions.filter((t) => !t.isCredit).reduce((a, t) => a + t.amount, 0);
export const totalCredits = (st) => st.transactions.filter((t) => t.isCredit).reduce((a, t) => a + t.amount, 0);
/** previous + debits - credits - closing balance, in cents (null when not checkable) */
export const reconcileDiff = (st) =>
  st.previousBalance == null || st.totalOutstanding == null ? null
    : st.previousBalance + totalDebits(st) - totalCredits(st) - st.totalOutstanding;

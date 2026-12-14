// Bank account (savings / current, including debit card) statements: spreadsheets of any bank with
// date / description / amount / balance columns, and PDFs of Axis, Kotak and SBI.
import { SEP, newStatement, parseDate, toCents, fmtDate } from './util.js';

const BANKS = {
  UTIB: 'Axis', SBIN: 'SBI', KKBK: 'Kotak', HDFC: 'HDFC', ICIC: 'ICICI', INDB: 'IndusInd', BARB: 'BoB', PUNB: 'PNB',
  YESB: 'Yes', IDFB: 'IDFC', UBIN: 'Union', CNRB: 'Canara', BKID: 'BoI', FDRL: 'Federal', RATN: 'RBL', IBKL: 'IDBI', AUBL: 'AU',
};
const AMT = '-?[\\d,]+\\.\\d{2}';
const IS_AMT = new RegExp(`^${AMT}$`);
const DATE = '\\d{2}(?:[/-]\\d{2}[/-]| [A-Za-z]{3} )\\d{4}';

/** Cell -> paise, or null when empty. "1,234.00DR" is negative. */
function money(v) {
  if (typeof v === 'number') return Math.round(v * 100);
  const m = String(v ?? '').replace(/[₹\s]/g, '').match(/^(-?[\d,]*\d(?:\.\d+)?)(CR|DR)?$/i);
  return m ? toCents(m[1]) * (/dr/i.test(m[2] ?? '') ? -1 : 1) : null;
}
function cellDate(v) {
  if (v instanceof Date) return v;
  if (typeof v === 'number') return v > 20000 && v < 80000 ? new Date(Math.floor(v - 25569) * 864e5) : null; // Excel day number
  return /^\s*\d{2}[/ -]/.test(v ?? '') ? parseDate(v) : null;
}

/** Fills in bank, account number, period and balances. `head`: text above the table, `text`: everything except the transactions. */
function finish(st, head, text) {
  st.bank = BANKS[head.match(/IFSC[^\n]{0,20}?\b([A-Z]{4})0[A-Z0-9]{6}\b/)?.[1]] ?? 'Bank';
  const acc = head.match(/(?:Account|A\/c)\s*(?:No|Number)\b[\s.:|-]*([\dX*]*\d{4})(?!\d)/i);
  if (acc) st.cardLast = acc[1].slice(-4);

  const T = st.transactions;
  const signed = (t) => (t.isCredit ? t.amount : -t.amount);
  const breaks = (list) => list.filter((t, i) => i && list[i - 1].balance + signed(t) !== t.balance).length;
  if (breaks(T)) { const r = [...T].reverse(); if (breaks(r) < breaks(T)) st.transactions = r; } // newest first
  const first = st.transactions[0], last = st.transactions.at(-1);

  const pm = head.match(new RegExp(`(${DATE})\\s*(?:to\\s*:?|-)\\s*(${DATE})`, 'i'));
  st.periodStart = parseDate(pm?.[1]) ?? first?.txnDate ?? null;
  st.statementDate = parseDate(pm?.[2]) ?? last?.txnDate ?? null;
  if (!st.statementDate) throw new Error('Could not find the statement period.');
  st.period = `${fmtDate(st.periodStart)} to ${fmtDate(st.statementDate)}`;

  // Balances printed by the bank; otherwise taken from the running balance of the first / last transaction.
  const summary = text.match(new RegExp(`(?:Statement Summary[^\\n]*\\n[^\\n]*\\n|\\(SA\\):)[ |]*(${AMT})(CR|DR)?[^\\n]*?(${AMT})(CR|DR)?\\s*(?:\\n|$)`));
  const printed = (label) => money(text.match(new RegExp(`${label} Balance(?: as on [\\d/-]+)?[^\\d\\n-]*(?:-\\s[^\\d\\n-]*)*(${AMT})`, 'i'))?.[1]);
  st.previousBalance = summary ? money(summary[1] + (summary[2] ?? '')) : printed('Opening') ?? (first ? first.balance - signed(first) : null);
  st.totalOutstanding = summary ? money(summary[3] + (summary[4] ?? '')) : printed('Closing') ?? last?.balance ?? null;
  st.balanceBreaks = breaks(st.transactions);
  for (const t of st.transactions) t.description = t.description.split(SEP).join(' ').replace(/\s+/g, ' ').trim();
  return st;
}

// ---------- spreadsheets ----------
function findColumns(row) {
  const names = Array.from(row, (c) => (typeof c === 'string' ? c.toLowerCase().replace(/[^a-z]/g, '') : ''));
  const col = (rx, from = 0) => names.findIndex((n, i) => i >= from && rx.test(n));
  const c = {
    date: col(/^(tran|transaction|txn|posting|post)?date$/), desc: col(/^(transaction)?(particulars|description|narration|details|remarks)$/),
    debit: col(/^(dr$|debit|withdraw)/), credit: col(/^(cr$|credit|deposit)/), amount: col(/^(transaction)?amount(inr|rs)?$/),
    balance: col(/^(closing|running|available)?bal(ance)?(inr|rs|amt)?$/),
  };
  if (c.date < 0) c.date = col(/^valuedate$/);
  c.type = c.amount < 0 ? -1 : col(/^(drcr|crdr|type)$/);
  c.balanceType = c.balance < 0 ? -1 : col(/^(drcr|crdr)$/, c.balance);
  const amounts = (c.debit >= 0 && c.credit >= 0) || (c.amount >= 0 && c.type >= 0 && c.type !== c.balanceType);
  return c.date >= 0 && c.desc >= 0 && c.balance >= 0 && amounts ? c : null;
}

/** Returns a statement, or null when the sheet is not an account statement. */
export function parseAccountSheet(rows) {
  let c = null;
  const h = rows.findIndex((r) => r && (c = findColumns(r)));
  if (h < 0) return null;
  const line = (r) => Array.from(r ?? [], (v) => String(v ?? '').trim()).filter(Boolean).join(SEP);
  const st = newStatement('Bank', 'account');
  const other = [];
  for (const r of rows.slice(h + 1)) {
    const txnDate = r && cellDate(r[c.date]);
    const balance = r && money(r[c.balance]);
    let amount = null, isCredit = false;
    if (txnDate && balance != null) {
      if (c.debit >= 0 && c.credit >= 0) {
        const dr = money(r[c.debit]), cr = money(r[c.credit]);
        isCredit = !dr && !!cr;
        amount = isCredit ? cr : dr;
      } else { amount = money(r[c.amount]); isCredit = /^\s*cr/i.test(r[c.type] ?? ''); }
    }
    if (amount == null) { other.push(line(r)); continue; }
    st.transactions.push({
      // SBI wraps long text with "\n " in the middle of words
      txnDate, description: String(r[c.desc] ?? '').replace(/\n /g, ''), amount: Math.abs(amount), isCredit,
      balance: c.balanceType >= 0 && /^\s*dr/i.test(r[c.balanceType] ?? '') ? -Math.abs(balance) : balance,
    });
  }
  const head = rows.slice(0, h).map(line).join('\n');
  return finish(st, head, `${head}\n${other.join('\n')}`);
}

// ---------- PDFs ----------
const AXIS_ROW = new RegExp(`^(\\d{2}-\\d{2}-\\d{4})\\s+\\|\\s+\\d{2}-\\d{2}-\\d{4}\\s*(.*?)\\s*\\|\\s+(${AMT})\\s+\\|\\s+(DR|CR)\\s+\\|\\s+(${AMT})`);
function axisRows(L, st, other) {
  let above = []; // a description starts above its dated line
  for (const l of L) {
    const m = l.match(AXIS_ROW);
    if (m) {
      st.transactions.push({ txnDate: parseDate(m[1]), description: [...above, m[2]].join(' '), amount: toCents(m[3]), isCredit: m[4] === 'CR', balance: toCents(m[5]) });
      above = [];
    } else if (/^(OPENING|CLOSING) BALANCE|^TRANSACTION TOTAL|^Tran Date/.test(l)) { other.push(l); above = []; }
    else if (l !== '<<PAGE-END>>') above.push(l);
  }
}

const KOTAK_ROW = new RegExp(`^\\d+\\s+\\|\\s+(\\d{2} [A-Za-z]{3} \\d{4})\\s+(.*?)\\s*\\|\\s+(${AMT})\\s+\\|\\s+(${AMT})$`);
function kotakRows(L, st, other) {
  let last = null, inTable = false, balance = null;
  for (const l of L) {
    const m = l.match(KOTAK_ROW);
    if (m) {
      const next = toCents(m[4]);
      // withdrawal and deposit columns look the same in text, so the balance tells which one it is
      last = { txnDate: parseDate(m[1]), description: m[2].replace(/\s+\|\s+\S+$|\s+UPI-\d+$/, ''), amount: toCents(m[3]), isCredit: balance != null && next > balance, balance: next };
      balance = next;
      st.transactions.push(last);
    } else if (l.startsWith('#  |  Date')) inTable = true;
    else if (/Opening Balance.*\d$/.test(l)) { balance = toCents(l.match(/[\d,.-]+$/)[0]); other.push(l); }
    else if (/^(Statement Generated|Account Summary|End of Statement|<<PAGE-END>>)/.test(l)) inTable = false;
    else if (inTable && last) last.description += ' ' + l.split(SEP)[0];
    else other.push(l);
  }
}

const SBI_START = /^(DEP|WDL|CEMTEX|POS|ATM|INTEREST|CHQ|CHEQUE|CASH|CSH|CLG|CLEARING|DEBIT|CREDIT|TO|BY|TFR|INB|CHARGES?|REV)\b/;
function sbiRows(L, st, other) {
  let between = [], last = null;
  // text is centred on the dated line, so lines between two rows belong partly to each
  const flush = () => {
    const i = between.findIndex((l) => SBI_START.test(l));
    const cut = i < 0 ? between.length : i;
    if (last) last.description += ' ' + between.slice(0, cut).join(' ');
    const rest = between.slice(cut); between = [];
    return rest;
  };
  let ended = false;
  for (const l of L) {
    const p = l.split(SEP);
    if (!ended && p.length >= 6 && /^\d{2}\/\d{2}\/\d{4}$/.test(p[0]) && IS_AMT.test(p.at(-1)) && p.slice(-3, -1).some((v) => IS_AMT.test(v))) {
      const lead = flush();
      const isCredit = IS_AMT.test(p.at(-2));
      last = { txnDate: parseDate(p[0]), description: [...lead, ...p.slice(2, -4)].join(' '), amount: toCents(isCredit ? p.at(-2) : p.at(-3)), isCredit, balance: toCents(p.at(-1)) };
      st.transactions.push(last);
    } else if (/^Statement Summary/.test(l)) { flush(); last = null; ended = true; other.push(l); }
    else if (ended) other.push(l);
    else if (last && !/^(Balance|Page no\..*|<<PAGE-END>>)$/.test(l)) between.push(l);
    else if (!last && SBI_START.test(l)) between = [l];
    else if (!last && between.length) between.push(l);
  }
}

/** Returns a statement, or null when the PDF is not a known bank account statement. */
export function parseAccountPdf(L) {
  const start = (rx) => L.findIndex((l) => rx.test(l));
  let h, rows;
  if ((h = start(/^Statement of Axis Account No/)) >= 0) rows = axisRows;
  else if ((h = start(/^(Savings|Current) Account Transactions$/)) >= 0) rows = kotakRows;
  else if ((h = start(/^Statement From\s*:/)) >= 0 && L.some((l) => /State Bank of India/i.test(l))) rows = sbiRows;
  else return null;
  const head = L.slice(0, h + 1).join('\n');
  const st = newStatement('Bank', 'account');
  const other = [];
  rows(L.slice(h + 1), st, other);
  return finish(st, head, other.join('\n'));
}

// ---------- merging ----------
const DAY = 864e5;
const inPeriod = (t, st) => t.txnDate >= st.periodStart && t.txnDate <= st.statementDate;

/**
 * The same account often comes as PDF and as spreadsheet, or with overlapping periods. Transactions are matched on
 * amount, direction and the balance after them (dates can differ by a day between formats) and kept once.
 * Returns the statements that add something; each keeps its complete list in `allTransactions`.
 */
export function mergeAccounts(list, issue) {
  const isPdf = (s) => /\.pdf$/i.test(s.sourceFile);
  const name = (s) => s.sourceFile.split(/[\\/]/).at(-1);
  const sorted = [...list].sort((a, b) => isPdf(a) - isPdf(b) || a.statementDate - b.statementDate);
  const kept = [];
  for (const st of sorted) {
    const others = kept.filter((k) => k.card === st.card);
    const pool = new Map();
    for (const k of others) for (const t of k.transactions) {
      const key = `${t.amount}|${t.isCredit}|${t.balance}`;
      if (!pool.has(key)) pool.set(key, []);
      pool.get(key).push(t);
    }
    st.allTransactions = st.transactions;
    st.transactions = st.allTransactions.filter((t) => {
      const same = pool.get(`${t.amount}|${t.isCredit}|${t.balance}`) ?? [];
      const i = same.findIndex((o) => Math.abs(o.txnDate - t.txnDate) <= 3 * DAY);
      if (i >= 0) same.splice(i, 1);
      return i < 0;
    });
    const overlap = others.filter((o) => o.periodStart <= st.statementDate && o.statementDate >= st.periodStart);
    const extra = st.transactions.filter((t) => overlap.some((o) => inPeriod(t, o))).length;
    const missing = [...pool.values()].flat().filter((t) => inPeriod(t, st)).length;
    if (extra || missing)
      issue(`CHECK ${name(st)} (${st.card}) does not fully match ${overlap.map(name).join(', ')} for the same dates: ${extra} transaction(s) only in the first, ${missing} only in the other - all were counted.`);
    if (others.length && !st.transactions.length) {
      issue(`DUPLICATE ${name(st)} has the same ${st.allTransactions.length} transactions as ${(overlap.length ? overlap : others).map(name).join(', ')} (${st.card}) - counted once.`);
      continue;
    }
    kept.push(st);
  }
  return kept;
}

const REFS = /\b(?:[A-Z]{4,6}\d{9,}|\d{12})\b/g;
/** Money moved between two of the loaded accounts (same bank reference and amount on both sides) is not spending. */
export function markOwnTransfers(statements) {
  const credits = new Map();
  const each = (fn) => { for (const s of statements) for (const t of s.transactions) for (const ref of new Set(t.description.match(REFS))) fn(s, t, `${ref}|${t.amount}`); };
  each((s, t, key) => { if (t.isCredit) credits.set(key, { s, t }); });
  each((s, t, key) => {
    const other = credits.get(key);
    if (!t.isCredit && other && other.s.card !== s.card) t.category = other.t.category = 'Own Transfer';
  });
}

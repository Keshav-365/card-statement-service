const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 05-Jan-2025 */
export const fmtDate = (d) => `${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
/** Jan-2025 */
export const fmtMonth = (d) => `${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`;

export function groupBy(arr, keyFn) {
  const m = new Map();
  for (const x of arr) { const k = keyFn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}

/** Column separator produced by pdfText.js. */
export const SEP = '  |  ';

// Money is kept in paise (integer cents) to avoid float errors.
export const toCents = (s) => Math.round(parseFloat(s.replace(/,/g, '')) * 100);

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
function mkDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m, d));
  return dt.getUTCMonth() === m ? dt : null;
}
/** Parses dd/mm/yyyy, dd-mm-yyyy, dd-Mon-yyyy, dd Mon yyyy, dd Mon yy. Returns a UTC Date or null. */
export function parseDate(s) {
  if (s == null) return null;
  let m = s.match(/\b(\d{2})[/-](\d{2})[/-](\d{4})\b/);
  if (m) return mkDate(+m[3], +m[2] - 1, +m[1]);
  m = s.match(/\b(\d{2})[- ]([A-Za-z]{3,4})[- ](\d{4}|\d{2})\b/);
  if (m && MONTHS[m[2].toLowerCase()] !== undefined) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return mkDate(y, MONTHS[m[2].toLowerCase()], +m[1]);
  }
  return null;
}

/** kind: 'card' (balance = money owed) or 'account' (bank account; balance = money held). */
export function newStatement(bank, kind = 'card') {
  return {
    bank, kind, cardLast: 'XXXX', get card() { return `${this.bank}${this.kind === 'account' ? ' Acct ' : '-'}${this.cardLast}`; },
    statementDate: null, period: '', previousBalance: null, totalOutstanding: null,
    totalDue: null, minDue: null, dueDate: null, creditLimit: null, sourceFile: '', transactions: [],
  };
}

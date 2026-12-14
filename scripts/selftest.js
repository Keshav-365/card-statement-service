// Dev check: node scripts/selftest.js <folder> <referenceCsv>
// Runs the processor on <folder> and compares every transaction with a reference CSV
// (card,statement_date,txn_date,description,amount,dr_cr,category).
import { readFile } from 'node:fs/promises';
import { processFolder, summarize } from '../src/processor.js';
import { reconcileDiff } from '../src/parsers.js';

const [, , folder, refCsv] = process.argv;
const res = await processFolder({ folder, moveFiles: true });
const s = summarize(res);
console.log(`statements=${s.statements} transactions=${s.transactions} moved=${s.moved} debits=${s.totalDebits.toFixed(2)} credits=${s.totalCredits.toFixed(2)}`);
console.log('issues:\n  ' + s.issues.join('\n  '));
const bad = res.statements.filter((st) => { const d = reconcileDiff(st); return d == null || Math.abs(d) > 100; });
console.log(`unreconciled / not checkable: ${bad.length}`, bad.map((b) => `${b.card} ${b.statementDate.toISOString().slice(0, 10)} diff=${reconcileDiff(b)}`));

if (refCsv) {
  const key = (card, sd, td, amt, dc) => `${card}|${sd}|${td}|${Number(String(amt).replace(/,/g, '')).toFixed(2)}|${dc}`;
  const ref = (await readFile(refCsv, 'utf8')).replace(/^﻿/, '').trim().split(/\r?\n/).slice(1).map((l) => {
    const c = [...l.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)].map((m) => m[1].replace(/^"|"$/g, '').replace(/""/g, '"'));
    return key(c[0], c[1], c[2], c[4], c[5]);
  });
  const mine = res.statements.flatMap((st) => st.transactions.map((t) =>
    key(st.card, st.statementDate.toISOString().slice(0, 10), t.txnDate.toISOString().slice(0, 10), t.amount / 100, t.isCredit ? 'Cr' : 'Dr')));
  const count = (arr) => arr.reduce((m, k) => m.set(k, (m.get(k) || 0) + 1), new Map());
  const a = count(ref), b = count(mine);
  const onlyRef = [...a].filter(([k, n]) => (b.get(k) || 0) < n).map(([k]) => k);
  const onlyMine = [...b].filter(([k, n]) => (a.get(k) || 0) < n).map(([k]) => k);
  console.log(`compare: reference=${ref.length} mine=${mine.length} missing=${onlyRef.length} extra=${onlyMine.length}`);
  onlyRef.forEach((k) => console.log('  missing', k));
  onlyMine.forEach((k) => console.log('  extra  ', k));
}

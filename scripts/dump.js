// Dev helper: node scripts/dump.js <pdfFolder> <outFolder>
import { readdir, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readLines } from '../src/pdfText.js';

const [, , src, dst] = process.argv;
await mkdir(dst, { recursive: true });
for (const f of (await readdir(src)).filter((f) => f.toLowerCase().endsWith('.pdf'))) {
  try { await writeFile(join(dst, f + '.txt'), (await readLines(join(src, f))).join('\n')); }
  catch (e) { console.log(f, e.message); }
}

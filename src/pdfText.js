import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * Extract text from a PDF as visual lines: text runs grouped by baseline and ordered left to right.
 * Large horizontal gaps become "  |  " (column separator), as the parsers expect.
 */
export async function readLines(path, password) {
  const data = new Uint8Array(await readFile(path));
  const doc = await getDocument({ data, password: password || undefined, verbosity: 0, isEvalSupported: false, useSystemFonts: false }).promise;
  const out = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const items = tc.items
        .filter((it) => it.str && it.str.trim().length)
        .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width }));
      // group into rows by baseline (2.5pt tolerance)
      items.sort((a, b) => b.y - a.y);
      const rows = [];
      for (const it of items) {
        const row = rows.find((r) => Math.abs(r.y - it.y) < 2.5);
        if (row) row.items.push(it); else rows.push({ y: it.y, items: [it] });
      }
      rows.sort((a, b) => b.y - a.y);
      for (const r of rows) {
        r.items.sort((a, b) => a.x - b.x);
        let s = '';
        let prevEnd = null;
        for (const it of r.items) {
          const text = it.str.replace(/\s+/g, ' ');
          if (prevEnd !== null) {
            const gap = it.x - prevEnd;
            if (gap > 12) s = s.trimEnd() + '  |  ';
            else if (gap > 1 && !s.endsWith(' ') && !text.startsWith(' ')) s += ' ';
          }
          s += prevEnd !== null && s.endsWith('  |  ') ? text.trimStart() : text;
          prevEnd = it.x + it.w;
        }
        s = s.trim();
        if (s) out.push(s);
      }
      out.push('<<PAGE-END>>');
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return out;
}

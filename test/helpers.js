import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** Temp folder that is deleted when the test ends. */
export async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'card-statements-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes a one-page PDF. Each entry is a line; an array entry is a line split into widely spaced columns. */
export async function writePdf(file, lines) {
  const esc = (s) => s.replace(/[()\\]/g, '\\$&');
  const ops = lines.flatMap((line, i) => [line].flat().map((text, col) => `1 0 0 1 ${30 + col * 180} ${780 - i * 14} Tm (${esc(text)}) Tj`));
  const content = `BT /F1 8 Tf\n${ops.join('\n')}\nET`;
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 700 800]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${content.length}>>stream\n${content}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`
    + `trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, pdf, 'latin1');
}

export const kotak = (...lines) => ['Kotak Mahindra Bank', 'Card Number 4111 XXXX XXXX 1234', 'Statement Date 15/01/2025', ...lines];

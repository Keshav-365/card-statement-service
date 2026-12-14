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

/** Minimal legacy .xls: one sheet of strings/numbers, with the shared strings split mid-string over a CONTINUE record. */
export function makeXls(rows) {
  const rec = (type, ...data) => { const d = Buffer.concat(data); const h = Buffer.alloc(4); h.writeUInt16LE(type, 0); h.writeUInt16LE(d.length, 2); return Buffer.concat([h, d]); };
  const u16 = (...v) => { const b = Buffer.alloc(v.length * 2); v.forEach((x, i) => b.writeUInt16LE(x, i * 2)); return b; };
  const u32 = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b; };
  const strings = [...new Set(rows.flat().filter((v) => typeof v === 'string'))];
  const sst = Buffer.concat([u32(strings.length, strings.length), ...strings.map((s) => Buffer.concat([u16(s.length), Buffer.from([0]), Buffer.from(s, 'latin1')]))]);
  const cut = sst.length - 2; // inside the last string
  const cells = rows.flatMap((row, r) => row.flatMap((v, c) => {
    if (v == null) return [];
    if (typeof v === 'string') return [rec(0xfd, u16(r, c, 0), u32(strings.indexOf(v)))];
    const d = Buffer.alloc(8); d.writeDoubleLE(v);
    return [rec(0x203, u16(r, c, 0), d)];
  }));
  let wb = Buffer.concat([rec(0x809, u16(0x600, 5)), rec(0xfc, sst.subarray(0, cut)), rec(0x3c, Buffer.from([0]), sst.subarray(cut)), rec(0x0a),
    rec(0x809, u16(0x600, 0x10)), ...cells, rec(0x0a)]);
  wb = Buffer.concat([wb, Buffer.alloc(Math.max(4096, Math.ceil(wb.length / 512) * 512) - wb.length)]);
  const n = wb.length / 512;
  const header = Buffer.alloc(512, 0xff);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header); header.fill(0, 8, 76);
  header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32); header.writeUInt32LE(1, 44); header.writeUInt32LE(1, 48);
  header.writeUInt32LE(4096, 56); header.writeUInt32LE(0xfffffffe, 60); header.writeUInt32LE(0xfffffffe, 68); header.writeUInt32LE(0, 76);
  const fat = Buffer.alloc(512, 0xff);
  [0xfffffffd, 0xfffffffe, ...Array.from({ length: n }, (_, i) => (i === n - 1 ? 0xfffffffe : i + 3))].forEach((v, i) => fat.writeUInt32LE(v, i * 4));
  const dir = Buffer.alloc(512);
  [['Root Entry', 5, 0xfffffffe, 0], ['Workbook', 2, 2, wb.length]].forEach(([name, type, start, size], i) => {
    dir.write(name, i * 128, 'utf16le'); dir.writeUInt16LE(name.length * 2 + 2, i * 128 + 64); dir[i * 128 + 66] = type;
    dir.writeUInt32LE(start, i * 128 + 116); dir.writeUInt32LE(size, i * 128 + 120);
  });
  return Buffer.concat([header, fat, dir, wb]);
}

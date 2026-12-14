// Minimal reader for legacy Excel files (.xls, BIFF8 inside an OLE2 container): cell values only, no formatting.

const END = 0xfffffffa; // sector numbers from here up are markers (free, end of chain, ...)
export const isOle = (buf) => buf.length > 512 && buf.readUInt32BE(0) === 0xd0cf11e0;

/** Returns the "Workbook" stream of an OLE2 container. */
function workbookStream(buf) {
  const size = 1 << buf.readUInt16LE(30);
  const miniSize = 1 << buf.readUInt16LE(32);
  const sector = (n) => buf.subarray((n + 1) * size, (n + 2) * size);
  const perSector = size / 4;

  const difat = [];
  for (let i = 0; i < 109; i++) difat.push(buf.readUInt32LE(76 + i * 4));
  for (let n = buf.readUInt32LE(68), left = buf.readUInt32LE(72); n < END && left > 0; left--) {
    const s = sector(n);
    for (let i = 0; i < perSector - 1; i++) difat.push(s.readUInt32LE(i * 4));
    n = s.readUInt32LE(size - 4);
  }
  const table = (sectors) => sectors.flatMap((s) => Array.from({ length: s.length >> 2 }, (_, i) => s.readUInt32LE(i * 4)));
  const fat = table(difat.filter((n) => n < END).map(sector));
  const chain = (start, next) => {
    const out = [];
    for (let n = start; n < END; n = next[n]) {
      if (n === undefined || out.length > next.length) throw new Error('The .xls file is damaged.');
      out.push(n);
    }
    return out;
  };
  const read = (start) => Buffer.concat(chain(start, fat).map(sector));

  const dir = read(buf.readUInt32LE(48));
  const entries = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const len = dir.readUInt16LE(o + 64);
    entries.push({ name: dir.toString('utf16le', o, o + Math.max(0, len - 2)), type: dir[o + 66], start: dir.readUInt32LE(o + 116), size: dir.readUInt32LE(o + 120) });
  }
  const wb = entries.find((e) => e.type === 2 && e.name === 'Workbook');
  if (!wb) throw new Error('Unsupported .xls file (Excel 97 or newer is needed).');
  if (wb.size >= buf.readUInt32LE(56)) return read(wb.start).subarray(0, wb.size);
  const mini = read(entries.find((e) => e.type === 5).start);
  const miniFat = table([read(buf.readUInt32LE(60))]);
  return Buffer.concat(chain(wb.start, miniFat).map((n) => mini.subarray(n * miniSize, (n + 1) * miniSize))).subarray(0, wb.size);
}

/** Shared strings. The table is split over CONTINUE records; a string cut in the middle restarts with a new flag byte. */
function sharedStrings(parts) {
  let p = 0, o = 0;
  const next = () => { if (o >= parts[p].length) { p++; o = 0; if (p >= parts.length) throw new Error('The .xls file is damaged.'); } };
  const bytes = (n) => {
    const out = [];
    while (n > 0) { next(); const take = Math.min(n, parts[p].length - o); out.push(parts[p].subarray(o, o + take)); o += take; n -= take; }
    return Buffer.concat(out);
  };
  bytes(4);
  const unique = bytes(4).readUInt32LE(0);
  const strings = [];
  for (let i = 0; i < unique; i++) {
    let left = bytes(2).readUInt16LE(0);
    const flags = bytes(1)[0];
    const runs = flags & 8 ? bytes(2).readUInt16LE(0) : 0;
    const ext = flags & 4 ? bytes(4).readUInt32LE(0) : 0;
    let wide = flags & 1;
    let s = '';
    while (left > 0) {
      if (o >= parts[p].length) { next(); wide = parts[p][o++] & 1; }
      const n = Math.min(left, (parts[p].length - o) >> wide);
      s += parts[p].toString(wide ? 'utf16le' : 'latin1', o, o + (n << wide));
      o += n << wide; left -= n;
      if (!n && left) throw new Error('The .xls file is damaged.');
    }
    bytes(runs * 4 + ext);
    strings.push(s);
  }
  return strings;
}

function rk(v) {
  let n;
  if (v & 2) n = v >> 2;
  else { const b = Buffer.alloc(8); b.writeUInt32LE((v & 0xfffffffc) >>> 0, 4); n = b.readDoubleLE(0); }
  return v & 1 ? n / 100 : n;
}

/** Returns every sheet as an array of rows; a row is a sparse array of strings and numbers. */
export function readXls(buf) {
  const data = workbookStream(buf);
  const sheets = [];
  let strings = [];
  let rows = null;
  let pendingFormula = null;
  const set = (r, c, v) => { (rows[r] ??= [])[c] = v; };
  for (let o = 0; o + 4 <= data.length;) {
    const type = data.readUInt16LE(o);
    let len = data.readUInt16LE(o + 2);
    let d = data.subarray(o + 4, o + 4 + len);
    o += 4 + len;
    if (type === 0x2f) throw new Error('The .xls file is password protected.');
    if (type === 0x809) { rows = d.readUInt16LE(2) === 0x10 ? [] : null; if (rows) sheets.push(rows); } // BOF
    else if (type === 0xfc) { // SST
      const parts = [d];
      while (o + 4 <= data.length && data.readUInt16LE(o) === 0x3c) { len = data.readUInt16LE(o + 2); parts.push(data.subarray(o + 4, o + 4 + len)); o += 4 + len; }
      strings = sharedStrings(parts);
    } else if (rows) {
      const r = d.length >= 4 ? d.readUInt16LE(0) : 0, c = d.length >= 4 ? d.readUInt16LE(2) : 0;
      if (type === 0xfd) set(r, c, strings[d.readUInt32LE(6)]);                  // LABELSST
      else if (type === 0x204) set(r, c, d.toString(d[8] & 1 ? 'utf16le' : 'latin1', 9)); // LABEL
      else if (type === 0x203) set(r, c, d.readDoubleLE(6));                      // NUMBER
      else if (type === 0x27e) set(r, c, rk(d.readInt32LE(6)));                   // RK
      else if (type === 0xbd) for (let i = 0; 4 + i * 6 + 6 <= d.length - 2; i++) set(r, c + i, rk(d.readInt32LE(6 + i * 6))); // MULRK
      else if (type === 0x06) { // FORMULA: cached result
        if (d.readUInt16LE(12) !== 0xffff) set(r, c, d.readDoubleLE(6));
        else if (d[6] === 0) pendingFormula = [r, c];
      } else if (type === 0x207 && pendingFormula) { set(...pendingFormula, d.toString(d[2] & 1 ? 'utf16le' : 'latin1', 3)); pendingFormula = null; } // STRING
    }
  }
  return sheets;
}

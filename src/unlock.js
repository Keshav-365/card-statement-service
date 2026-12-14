import * as mupdf from 'mupdf';

const isJsAction = (a) => a && !a.isNull() && a.isDictionary() && a.get('S').isName() && a.get('S').asName() === 'JavaScript';

/**
 * Removes every JavaScript action from the PDF (e.g. the bank's "DO NOT SHARE your OTP…" pop-up on open).
 * Returns how many scripts were removed.
 */
function stripJavaScript(pdf) {
  let n = 0;
  const root = pdf.getTrailer().get('Root');
  if (isJsAction(root.get('OpenAction'))) { root.delete('OpenAction'); n++; }
  if (!root.get('AA').isNull()) { root.delete('AA'); n++; }
  const names = root.get('Names');
  if (!names.isNull() && !names.get('JavaScript').isNull()) { names.delete('JavaScript'); n++; }
  for (let i = 0, pages = pdf.countPages(); i < pages; i++) {
    const page = pdf.findPage(i);
    if (!page.get('AA').isNull()) { page.delete('AA'); n++; }
    const annots = page.get('Annots');
    if (annots.isNull() || !annots.isArray()) continue;
    for (let k = 0; k < annots.length; k++) {
      const an = annots.get(k);
      if (!an.isDictionary()) continue;
      if (isJsAction(an.get('A'))) { an.delete('A'); n++; }
      if (!an.get('AA').isNull()) { an.delete('AA'); n++; }
    }
  }
  return n;
}

/**
 * Removes the password protection from a PDF (and, by default, its JavaScript pop-ups).
 * Returns the cleaned PDF bytes; throws (statusCode 400/401) for a bad file or a wrong password.
 */
export function unlockPdf(bytes, password = '', { removeScripts = true } = {}) {
  let doc;
  try {
    doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  } catch {
    throw Object.assign(new Error('This is not a readable PDF file.'), { statusCode: 400 });
  }
  try {
    const pdf = doc.asPDF();
    if (!pdf) throw Object.assign(new Error('This is not a PDF file.'), { statusCode: 400 });
    if (doc.needsPassword()) {
      if (!password) throw Object.assign(new Error('This PDF needs a password to open. Enter it and try again.'), { statusCode: 401 });
      if (!doc.authenticatePassword(password)) throw Object.assign(new Error('Wrong password.'), { statusCode: 401 });
    }
    const wasEncrypted = pdf.getTrailer().get('Encrypt').isNull() === false;
    const scriptsRemoved = removeScripts ? stripJavaScript(pdf) : 0;
    const out = pdf.saveToBuffer('encrypt=none,garbage=compact').asUint8Array();
    return { bytes: Buffer.from(out), wasEncrypted, scriptsRemoved };
  } finally {
    doc.destroy?.();
  }
}

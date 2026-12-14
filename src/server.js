import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { createReadStream, existsSync } from 'node:fs';
import { readdir, stat, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve, dirname, parse, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processFolder, toDto, EXCEL_NAME } from './processor.js';
import { unlockPdf } from './unlock.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
// Bound to localhost by default: this service reads and moves files on this machine.
const HOST = process.env.HOST || '127.0.0.1';
// Optional: restrict every folder the API touches to this root (e.g. ALLOWED_ROOT=D:\Accounting)
const ALLOWED_ROOT = process.env.ALLOWED_ROOT ? resolve(process.env.ALLOWED_ROOT) : null;

function checkAllowed(p) {
  const full = resolve(p);
  if (ALLOWED_ROOT) {
    const rel = full.toLowerCase();
    const root = ALLOWED_ROOT.toLowerCase();
    if (rel !== root && !rel.startsWith(root.endsWith(sep) ? root : root + sep))
      throw Object.assign(new Error(`Folder must be inside ${ALLOWED_ROOT}`), { statusCode: 403 });
  }
  return full;
}

const cleanPath = (p) => checkAllowed(p.trim().replace(/^"|"$/g, ''));
const cacheKey = (folder, accountFolder) => `${folder}|${accountFolder ?? ''}`.toLowerCase();

export function buildServer(opts = {}) {
  const app = Fastify({ logger: opts.logger ?? { level: 'info' } });
  const running = new Set(); // folders currently being processed
  const cache = new Map();   // folder -> last result DTO

  app.register(fastifyStatic, { root: join(__dirname, '..', 'public') });
  // Chart.js served locally so the UI works offline
  app.register(fastifyStatic, { root: join(__dirname, '..', 'node_modules', 'chart.js', 'dist'), prefix: '/vendor/chartjs/', decorateReply: false });

  app.get('/api/health', async () => ({ status: 'ok' }));

  // Folder browser for the web UI. No path -> drives (Windows) or "/".
  app.get('/api/browse', {
    schema: { querystring: { type: 'object', properties: { path: { type: 'string' } } } },
  }, async (req) => {
    const p = req.query.path;
    if (!p) {
      if (ALLOWED_ROOT) return listDir(ALLOWED_ROOT);
      if (process.platform === 'win32') {
        const drives = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => `${d}:\\`).filter((d) => existsSync(d));
        return { path: '', parent: null, dirs: drives.map((d) => ({ name: d, path: d })), pdfCount: 0 };
      }
      return listDir('/');
    }
    return listDir(checkAllowed(p));
  });

  async function listDir(dir) {
    const st = await stat(dir).catch(() => null);
    if (!st?.isDirectory()) throw Object.assign(new Error(`Folder not found: ${dir}`), { statusCode: 404 });
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('$') && !e.name.startsWith('.'))
      .map((e) => ({ name: e.name, path: join(dir, e.name) })).sort((a, b) => a.name.localeCompare(b.name));
    const pdfCount = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf')).length;
    const root = parse(dir).root;
    let parent = resolve(dir) === resolve(root) ? '' : dirname(dir);
    if (ALLOWED_ROOT && resolve(dir).toLowerCase() === ALLOWED_ROOT.toLowerCase()) parent = null;
    return { path: dir, parent, dirs, pdfCount };
  }

  // Organize the PDFs into <Card>/<Year>/ and build the Excel workbook.
  app.post('/api/process', {
    schema: {
      body: {
        type: 'object',
        required: ['folder'],
        properties: {
          folder: { type: 'string', minLength: 1 },
          accountFolder: { type: 'string' },
          password: { type: 'string' },
          moveFiles: { type: 'boolean', default: true },
          financialYear: { type: 'boolean', default: false },
        },
      },
    },
    // ?stream=1 -> NDJSON stream of {type:'progress'|'log'|'result'|'error'} lines for live progress in the UI
  }, async (req, reply) => {
    const folder = cleanPath(req.body.folder);
    const accountFolder = req.body.accountFolder?.trim() ? cleanPath(req.body.accountFolder) : undefined;
    const key = folder.toLowerCase();
    if (running.has(key)) return reply.code(409).send({ error: 'This folder is already being processed.' });
    const stream = req.query?.stream === '1';
    running.add(key);
    const log = [];
    const send = (obj) => { if (stream && !reply.raw.destroyed) reply.raw.write(JSON.stringify(obj) + '\n'); };
    if (stream) {
      reply.hijack();
      reply.raw.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' });
    }
    try {
      const res = await processFolder({ ...req.body, folder, accountFolder },
        (m) => { log.push(m); req.log.debug(m); send({ type: 'log', message: m }); },
        (done, total, file) => send({ type: 'progress', done, total, file }));
      const dto = { ...toDto(res), log };
      cache.set(cacheKey(folder, accountFolder), dto);
      if (!stream) return dto;
      send({ type: 'result', data: dto });
    } catch (e) {
      if (e.code === 'EBUSY' || e.code === 'EPERM') e.message = `A file is open in another program (close ${EXCEL_NAME} in Excel and try again). ${e.message}`;
      if (!stream) throw e;
      send({ type: 'error', error: e.message });
    } finally {
      running.delete(key);
      if (stream) reply.raw.end();
    }
  });

  // Data for the dashboard: last processed result for this folder, or a read-only scan (nothing moved, no Excel written).
  app.get('/api/data', {
    schema: { querystring: { type: 'object', required: ['folder'], properties: { folder: { type: 'string' }, accountFolder: { type: 'string' }, refresh: { type: 'string' } } } },
  }, async (req) => {
    const folder = cleanPath(req.query.folder);
    const accountFolder = req.query.accountFolder?.trim() ? cleanPath(req.query.accountFolder) : undefined;
    const key = cacheKey(folder, accountFolder);
    if (req.query.refresh !== '1' && cache.has(key)) return cache.get(key);
    const res = await processFolder({ folder, accountFolder, moveFiles: false, writeWorkbook: false });
    const dto = { ...toDto(res), log: [] };
    cache.set(key, dto);
    return dto;
  });

  // Download the workbook created for a folder.
  app.get('/api/excel', {
    schema: { querystring: { type: 'object', required: ['folder'], properties: { folder: { type: 'string' } } } },
  }, async (req, reply) => {
    const file = join(checkAllowed(req.query.folder), EXCEL_NAME);
    if (!existsSync(file)) return reply.code(404).send({ error: 'Excel not created yet for this folder - run /api/process first.' });
    return reply
      .header('Content-Disposition', `attachment; filename="${EXCEL_NAME}"`)
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(createReadStream(file));
  });

  // Remove the password from an uploaded PDF. Body: the raw PDF bytes; password in the X-Pdf-Password header (URI-encoded).
  app.addContentTypeParser('application/pdf', { parseAs: 'buffer', bodyLimit: 100 * 1024 * 1024 }, (req, body, done) => done(null, body));
  app.post('/api/unlock', async (req, reply) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return reply.code(400).send({ error: 'Send the PDF file as the request body (Content-Type: application/pdf).' });
    let password = '';
    try { password = decodeURIComponent(req.headers['x-pdf-password'] || ''); } catch { password = req.headers['x-pdf-password'] || ''; }
    // ?scripts=keep leaves the PDF's JavaScript (pop-ups) in place; default removes it
    const q = req.query || {};
    // with ?saveTo=<dir>&name=<file.pdf> the result is written to that folder (same file name) instead of returned
    let target = null;
    if (q.saveTo) {
      const name = basename(String(q.name || '').replace(/\\/g, '/')).trim();
      if (!name || !/\.pdf$/i.test(name) || /[<>:"|?*\x00-\x1f]/.test(name)) return reply.code(400).send({ error: 'A valid PDF file name is required.' });
      const dir = checkAllowed(String(q.saveTo).trim().replace(/^"|"$/g, ''));
      target = join(dir, name);
      if (q.overwrite !== '1' && existsSync(target)) return reply.code(409).send({ error: `${name} already exists in ${dir}. Tick "Replace files with the same name" to overwrite it.` });
      await mkdir(dir, { recursive: true });
    }
    const { bytes, wasEncrypted, scriptsRemoved } = unlockPdf(new Uint8Array(req.body), password, { removeScripts: q.scripts !== 'keep' });
    if (target) {
      try { await writeFile(target, bytes); } catch (e) {
        if (e.code === 'EBUSY' || e.code === 'EPERM') e.message = `${basename(target)} is open in another program; close it and try again.`;
        throw e;
      }
      return { path: target, wasEncrypted, scriptsRemoved };
    }
    return reply
      .header('X-Was-Encrypted', wasEncrypted ? '1' : '0')
      .header('X-Scripts-Removed', String(scriptsRemoved))
      .header('Access-Control-Expose-Headers', 'X-Was-Encrypted, X-Scripts-Removed')
      .type('application/pdf')
      .send(bytes);
  });

  app.setErrorHandler((err, req, reply) => {
    const code = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    if (code >= 500) req.log.error(err);
    reply.code(code).send({ error: err.message });
  });

  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = buildServer();
  app.listen({ port: PORT, host: HOST }).catch((e) => { app.log.error(e); process.exit(1); });
}

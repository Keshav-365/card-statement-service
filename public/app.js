'use strict';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => (n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inr0 = (n) => '₹' + Math.round(n ?? 0).toLocaleString('en-IN');
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtD = (iso) => (iso ? `${iso.slice(8, 10)}-${MON[+iso.slice(5, 7) - 1]}-${iso.slice(0, 4)}` : '');
const fmtM = (ym) => `${MON[+ym.slice(5, 7) - 1]} ${ym.slice(2, 4)}`;
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

const state = { data: null, folder: '', cardFilter: 'all', sort: { k: 'txnDate', dir: 1 }, charts: {} };

/* ---------------- theme ---------------- */
const savedTheme = store.get('theme');
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
$('themeBtn').onclick = () => {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === 'dark'
    : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'light' : 'dark';
  store.set('theme', document.documentElement.dataset.theme);
  if (state.data) renderDashboard();
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => state.data && renderDashboard());

/* ---------------- motion ---------------- */
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const shownValues = new Map(); // tile -> number on screen, so a filter change counts from the old value to the new one
/** Renders tiles as [label, number, sub, format]; numbers run to their new value. The final text is in the HTML from the start. */
function renderTiles(box, tiles) {
  box.dataset.n = tiles.length; // the dashboard layout depends on it
  box.innerHTML = tiles.map(([label, n, sub, fmt = String]) =>
    `<div class="tile"><div class="label">${esc(label)}</div><div class="value">${esc(fmt(n))}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>`).join('');
  box.querySelectorAll('.value').forEach((el, i) => {
    const [label, to, , fmt = String] = tiles[i];
    const key = box.id + label, from = shownValues.get(key) ?? 0;
    shownValues.set(key, to);
    if (calm.matches || from === to) return;
    const t0 = performance.now();
    let done = false;
    // browsers pause frames in covered windows: the timer guarantees the exact amount is what stays on screen
    setTimeout(() => { done = true; el.textContent = fmt(to); }, 750);
    const step = (t) => {
      if (done) return;
      const p = Math.min(1, Math.max(0, t - t0) / 700);
      el.textContent = fmt(p === 1 ? to : Math.round(from + (to - from) * (1 - (1 - p) ** 4)));
      if (p < 1 && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/* ---------------- tabs ---------------- */
function moveTabMark() {
  const b = document.querySelector('.tabs button.active'), m = document.querySelector('.tab-mark');
  m.style.width = b.offsetWidth + 'px'; m.style.height = b.offsetHeight + 'px';
  m.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
}
new ResizeObserver(moveTabMark).observe(document.querySelector('.tabs'));
function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => {
    const on = b.dataset.tab === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on);
    if (on) { $('pageTitle').textContent = b.textContent.trim(); b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  });
  moveTabMark();
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  store.set('tab', name);
  if (name === 'dashboard' && state.data) renderDashboard(); // charts need a visible canvas to size
}
document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) { e.preventDefault(); showTab(g.dataset.goto); } });

/* ---------------- folder picker ---------------- */
let cur = null;
async function browse(path) {
  const r = await fetch('/api/browse' + (path ? '?path=' + encodeURIComponent(path) : ''));
  const d = await r.json();
  if (!r.ok) { if (path) return browse(''); alert(d.error); return; }
  cur = d;
  $('cur').textContent = d.path ? `${d.path}  ·  ${d.pdfCount} PDF file${d.pdfCount === 1 ? '' : 's'} here` : 'This computer';
  $('dirs').innerHTML = d.dirs.length
    ? d.dirs.map((x) => `<div data-p="${esc(x.path)}">📁 ${esc(x.name)}</div>`).join('')
    : '<div class="muted" style="cursor:default">No sub-folders</div>';
  $('up').disabled = d.parent == null;
  $('choose').disabled = !d.path;
}
$('dirs').onclick = (e) => { const p = e.target.closest('[data-p]')?.dataset.p; if (p) browse(p); };
let pickInto = 'folder'; // which input the folder dialog fills
async function openPicker(inputId) { pickInto = inputId; await browse($(inputId).value.trim()); $('dlg').showModal(); }
$('browse').onclick = () => openPicker('folder');
$('acBrowse').onclick = () => openPicker('accountFolder');
$('up').onclick = () => browse(cur.parent || '');
$('cancel').onclick = () => $('dlg').close();
$('choose').onclick = () => { $(pickInto).value = cur.path; $(pickInto).dispatchEvent(new Event('change')); $('dlg').close(); };

/* ---------------- run / load ---------------- */
function msg(text, kind) {
  $('msg').innerHTML = text ? `<div class="msg ${kind}"><span>${kind === 'err' ? '⚠' : '✓'}</span><span>${esc(text)}</span></div>` : '';
}
function busy(on, label) {
  $('run').disabled = $('loadBtn').disabled = $('browse').disabled = $('acBrowse').disabled = on;
  $('run').innerHTML = on && label === 'run' ? '<span class="spin"></span> Processing…' : 'Organize &amp; Create Excel';
  $('loadBtn').innerHTML = on && label === 'load' ? '<span class="spin"></span> Loading…' : 'Load data';
}

$('run').onclick = async () => {
  const folder = $('folder').value.trim();
  if (!folder) { msg('Please choose a folder first.', 'err'); return; }
  busy(true, 'run'); msg('', '');
  $('progressBox').classList.remove('hidden'); $('bar').style.width = '0'; $('progressText').textContent = 'Starting…';
  $('download').classList.add('hidden'); $('toDash').classList.add('hidden');
  const logLines = [];
  try {
    const body = { folder, moveFiles: $('move').checked, financialYear: $('fy').value === '1' };
    if ($('accountFolder').value.trim()) body.accountFolder = $('accountFolder').value.trim();
    if ($('password').value) body.password = $('password').value;
    const r = await fetch('/api/process?stream=1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '', result = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const ev = JSON.parse(line);
        if (ev.type === 'progress') {
          $('bar').style.width = `${ev.total ? (100 * ev.done) / ev.total : 100}%`;
          $('progressText').textContent = ev.file ? `Reading ${ev.done + 1} of ${ev.total}: ${ev.file}` : 'Moving files and writing Excel…';
        } else if (ev.type === 'log') { logLines.push(ev.message); $('log').textContent = logLines.join('\n'); }
        else if (ev.type === 'error') throw new Error(ev.error);
        else if (ev.type === 'result') result = ev.data;
      }
    }
    if (!result) throw new Error('The server ended without a result.');
    setData(result, folder);
    $('progressText').textContent = 'Finished.';
    msg(`Done. Excel saved to ${result.excelPath}`, 'ok');
    $('download').href = '/api/excel?folder=' + encodeURIComponent(folder);
    $('download').classList.remove('hidden'); $('toDash').classList.remove('hidden');
    renderRunResult(result);
  } catch (e) {
    msg(e.message, 'err');
  } finally { busy(false); }
};
$('toDash').onclick = () => showTab('dashboard');

async function loadData(folder, refresh) {
  const accountFolder = $('accountFolder').value.trim();
  busy(true, 'load'); msg('', '');
  try {
    const r = await fetch(`/api/data?folder=${encodeURIComponent(folder)}${accountFolder ? '&accountFolder=' + encodeURIComponent(accountFolder) : ''}${refresh ? '&refresh=1' : ''}`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    setData(d, folder);
    msg(`Loaded ${d.statements} statements and ${d.transactions} transactions (nothing was moved).`, 'ok');
    return true;
  } catch (e) { msg(e.message, 'err'); return false; }
  finally { busy(false); }
}
$('loadBtn').onclick = async () => {
  const folder = $('folder').value.trim();
  if (!folder) { msg('Please choose a folder first.', 'err'); return; }
  if (await loadData(folder, true)) showTab('dashboard');
};

function setData(d, folder) {
  state.data = d; state.folder = folder;
  store.set('folder', folder);
  store.set('accountFolder', $('accountFolder').value.trim());
  $('folderChip').textContent = folder;
  if (!d.cards.some((c) => c.card === state.cardFilter)) state.cardFilter = 'all';
  document.querySelectorAll('[data-empty]').forEach((e) => e.classList.add('hidden'));
  document.querySelectorAll('[data-has-data]').forEach((e) => e.classList.remove('hidden'));
  fillFilters();
  renderTransactions();
  renderStatements();
  if ($('tab-dashboard').classList.contains('active')) renderDashboard();
}
function noData() {
  document.querySelectorAll('[data-empty]').forEach((e) => e.classList.remove('hidden'));
  document.querySelectorAll('[data-has-data]').forEach((e) => e.classList.add('hidden'));
}

function renderRunResult(d) {
  $('runResult').classList.remove('hidden');
  renderTiles($('runTiles'), [
    ['Statements', d.statements], ['Transactions', d.transactions], ['Files moved', d.moved],
    ['Total debits', d.totalDebits, '', inr0], ['Total credits', d.totalCredits, '', inr0],
  ]);
  $('runIssues').innerHTML = issuesHtml(d.issues);
}

/* ---------------- shared helpers ---------------- */
const cardColor = (card) => {
  const i = state.data.cards.findIndex((c) => c.card === card); // color follows the entity, not the filter
  return css(`--series-${(i % 8) + 1}`);
};
function issuesHtml(issues) {
  if (!issues.length) return '<p><span class="badge good">✓ All good</span> Every statement was read and reconciled.</p>';
  const kind = { DUPLICATE: ['warning', '⧉ Duplicate'], GAP: ['none', '… Gap'], CHECK: ['critical', '✕ Check'], UNCHECKED: ['warning', '? Not checked'], SKIPPED: ['critical', '✕ Skipped'] };
  return '<ul class="issues">' + issues.map((t) => {
    const k = t.split(' ')[0];
    const [cls, label] = kind[k] || ['none', 'Note'];
    return `<li><span class="badge ${cls}">${label}</span><span>${esc(t.slice(k.length + 1))}</span></li>`;
  }).join('') + '</ul>';
}

/* ---------------- dashboard ---------------- */
function renderDashboard() {
  const d = state.data;
  const sel = state.cardFilter;
  const tx = d.transactionList.filter((t) => sel === 'all' || t.card === sel);
  const st = d.statementList.filter((s) => sel === 'all' || s.card === sel);

  // card filter chips
  $('dashCards').innerHTML = [`<button class="chip" data-card="all" aria-pressed="${sel === 'all'}">All</button>`]
    .concat(d.cards.map((c) => `<button class="chip" data-card="${esc(c.card)}" aria-pressed="${sel === c.card}"><span class="dot" style="background:${cardColor(c.card)}"></span>${esc(c.card)}</button>`)).join('');
  $('dashCards').onclick = (e) => { const b = e.target.closest('[data-card]'); if (b) { state.cardFilter = b.dataset.card; renderDashboard(); } };

  const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);
  // card bills, own transfers, investments and loans leave an account but are not spending
  const spend = tx.filter((t) => !d.nonSpend.includes(t.category));
  const debits = sum(spend, (t) => t.debit);
  const moved = sum(tx, (t) => t.debit) - debits;
  const account = tx.filter((t) => t.kind === 'account');
  const received = sum(account.filter((t) => t.category === 'Money Received' || t.category === 'Interest Earned'), (t) => t.credit);
  const refunds = sum(tx.filter((t) => t.category === 'Refund/Reversal'), (t) => t.credit);
  const payments = sum(tx.filter((t) => t.category === 'Payment'), (t) => t.credit);
  const fees = sum(tx.filter((t) => t.category === 'Fees/GST' || t.category === 'Interest'), (t) => t.debit)
    - sum(tx.filter((t) => t.category === 'Refund/Reversal' && /FEE|GST/i.test(t.description)), (t) => t.credit);
  const reconciled = st.filter((s) => s.reconciled === true).length;
  renderTiles($('dashTiles'), [
    ['Net spend', debits - refunds, `${inr0(debits)} charged − ${inr0(refunds)} refunds`, inr0],
    ...(account.length ? [['Money received', received, 'into bank accounts, without own transfers', inr0],
      ['Not spending', moved, 'card bills, own transfers, investments, loans', inr0]] : []),
    ...(st.length && st.every((s) => s.kind === 'account') ? [] : [['Card payments', payments, `${tx.filter((t) => t.category === 'Payment').length} payments`, inr0]]),
    ['Fees & interest', fees, 'markup, GST, annual & late fees', inr0],
    ['Statements', st.length, `${reconciled} of ${st.length} reconciled`],
  ]);

  drawMonthChart(spend, sel);
  drawCategoryChart(spend);

  // cards table
  const cards = d.cards.filter((c) => sel === 'all' || c.card === sel);
  $('cardTable').innerHTML = `<thead><tr><th>Card / account</th><th>Statements</th><th class="n">Debits (₹)</th><th class="n">Credits (₹)</th></tr></thead><tbody>` +
    cards.map((c) => {
      const last = d.statementList.filter((s) => s.card === c.card).at(-1);
      return `<tr><td><span class="sw" style="background:${cardColor(c.card)}"></span>${esc(c.card)}<div class="hint">${c.kind === 'account' ? 'Balance ' + inr0(last?.closingBalance) : 'Limit ' + (last?.creditLimit != null ? inr0(last.creditLimit) : '–')}</div></td><td>${c.statements}<div class="hint">${c.first === c.last ? fmtD(c.first) : `${fmtD(c.first)} – ${fmtD(c.last)}`}</div></td><td class="n">${inr(c.debits)}</td><td class="n">${inr(c.credits)}</td></tr>`;
    }).join('') + '</tbody>';

  // top merchants (debits, excluding fees/interest)
  const ALIASES = [[/AMAZON ?WEB|AMAZONAWS|\bAWS\b/, 'Amazon Web Services'], [/GOOGLE ?PLAY/, 'Google Play'], [/ATLASSIAN/, 'Atlassian'],
    [/OPENAI|CHATGPT/, 'OpenAI'], [/NAME-?CHEAP/, 'Namecheap'], [/AMAZON PAY/, 'Amazon Pay'], [/IMMIGRATION CANADA/, 'Immigration Canada']];
  const NOISE = /\b(WWW|COM|CO|IN|WA|MUMBAI|BANGALORE|SURAT|PAY IN EMIS|CONVERT TO EMI|COMPUTERS|TELECOMMUNICATIONS|MISCELLANEOUS|SERVICES|PRIVA|UNIT OF|LTD|PVT)\b/g;
  const mKey = (s) => {
    const u = s.toUpperCase();
    const hit = ALIASES.find(([rx]) => rx.test(u));
    if (hit) return hit[1];
    const w = u.replace(/[^A-Z ]+/g, ' ').replace(NOISE, ' ').trim().split(/\s+/).slice(0, 2).join(' ');
    return w.replace(/\b\w/g, (c) => c).replace(/\B\w+/g, (x) => x.toLowerCase());
  };
  // the payee inside bank narrations: UPI/P2M/<ref>/NAME/..., UPI/NAME/..., POS/NAME/..., OTHPOS<ref>NAME
  const payee = (s) => {
    const u = s.replace(/\bM\/S\.?\s*/i, '');
    return (u.match(/\b(?:UPI\/(?:P2[AM]\/\d+\/)?|POS\/|OTHPOS\d+)([^/]+)/i) || u.match(/^NEFT\/(?:MB\/)?\w+\/([^/]+)/i))?.[1].trim() || s;
  };
  const merch = new Map();
  for (const t of spend) if (t.debit && !['Fees/GST', 'Interest'].includes(t.category)) {
    const k = (t.kind === 'account' ? mKey(payee(t.description)) : mKey(t.description)) || t.description;
    const m = merch.get(k) || { name: k, total: 0, n: 0, cat: t.category };
    m.total += t.debit; m.n++; merch.set(k, m);
  }
  const top = [...merch.values()].sort((a, b) => b.total - a.total).slice(0, 8);
  $('merchTable').innerHTML = `<thead><tr><th>Merchant</th><th class="n">Txns</th><th class="n">Total (₹)</th></tr></thead><tbody>` +
    top.map((m) => `<tr><td>${esc(m.name)}<div class="hint">${esc(m.cat)}</div></td><td class="n">${m.n}</td><td class="n">${inr(m.total)}</td></tr>`).join('') + '</tbody>';

  $('dashIssues').innerHTML = issuesHtml(d.issues.filter((i) => sel === 'all' || i.includes(sel)));
}

function baseChartOptions() {
  const text = css('--text-secondary'), grid = css('--grid');
  return {
    responsive: true, maintainAspectRatio: false, 
    // bars grow one after another, left to right / top to bottom
    animation: calm.matches ? false : { duration: 600, easing: 'easeOutQuart', delay: (c) => (c.type === 'data' && c.mode === 'default' ? Math.min(c.dataIndex * 35, 500) : 0) },
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { labels: { color: text, boxWidth: 10, boxHeight: 10, useBorderRadius: true, borderRadius: 3, padding: 14 } },
      tooltip: {
        backgroundColor: css('--surface-1'), titleColor: css('--text-primary'), bodyColor: css('--text-primary'),
        borderColor: css('--line'), borderWidth: 1, padding: 10, boxPadding: 4, usePointStyle: true,
        callbacks: { label: (c) => ` ${c.dataset.label ? c.dataset.label + ': ' : ''}₹${inr(c.parsed.y ?? c.parsed.x)}` },
      },
    },
    scales: {
      x: { ticks: { color: text }, grid: { display: false }, border: { color: grid } },
      y: { ticks: { color: text, callback: (v) => compact(v) }, grid: { color: grid }, border: { display: false } },
    },
  };
}
const compact = (v) => (Math.abs(v) >= 1e5 ? `₹${(v / 1e5).toFixed(v % 1e5 ? 1 : 0)}L` : Math.abs(v) >= 1e3 ? `₹${Math.round(v / 1e3)}k` : `₹${v}`);

function drawMonthChart(tx, sel) {
  const deb = tx.filter((t) => t.debit);
  const months = [...new Set(deb.map((t) => t.txnDate.slice(0, 7)))].sort();
  // fill gaps so time reads correctly
  const all = [];
  if (months.length) {
    let [y, m] = months[0].split('-').map(Number);
    const [ey, em] = months.at(-1).split('-').map(Number);
    while (y < ey || (y === ey && m <= em)) { all.push(`${y}-${String(m).padStart(2, '0')}`); if (++m > 12) { m = 1; y++; } }
  }
  const cards = state.data.cards.map((c) => c.card).filter((c) => sel === 'all' || c === sel);
  const surface = css('--surface-1');
  const datasets = cards.map((card) => ({
    label: card,
    data: all.map((ym) => deb.filter((t) => t.card === card && t.txnDate.startsWith(ym)).reduce((a, t) => a + t.debit, 0)),
    backgroundColor: cardColor(card), borderColor: surface, borderWidth: { top: 2 }, borderSkipped: 'bottom',
    borderRadius: 4, maxBarThickness: 34,
  }));
  const opts = baseChartOptions();
  opts.scales.x.stacked = opts.scales.y.stacked = true;
  opts.plugins.legend.display = cards.length > 1;
  opts.plugins.tooltip.callbacks.footer = (items) => (items.length > 1 ? `Total: ₹${inr(items.reduce((a, i) => a + i.parsed.y, 0))}` : '');
  opts.plugins.tooltip.filter = (i) => i.parsed.y > 0;
  replaceChart('monthChart', { type: 'bar', data: { labels: all.map(fmtM), datasets }, options: opts });
}

function drawCategoryChart(tx) {
  const m = new Map();
  for (const t of tx) if (t.debit) m.set(t.category, (m.get(t.category) || 0) + t.debit);
  const rows = [...m].sort((a, b) => b[1] - a[1]);
  const opts = baseChartOptions();
  opts.indexAxis = 'y';
  opts.plugins.legend.display = false;
  opts.interaction = { mode: 'nearest', axis: 'y', intersect: false };
  opts.scales = {
    x: { ticks: { color: css('--text-secondary'), callback: (v) => compact(v) }, grid: { color: css('--grid') }, border: { display: false } },
    y: { ticks: { color: css('--text-primary') }, grid: { display: false }, border: { color: css('--grid') } },
  };
  replaceChart('catChart', {
    type: 'bar',
    data: { labels: rows.map((r) => r[0]), datasets: [{ data: rows.map((r) => r[1]), backgroundColor: css('--series-1'), borderRadius: 4, borderSkipped: 'start', maxBarThickness: 22 }] },
    options: opts,
  });
}

function replaceChart(id, cfg) {
  state.charts[id]?.destroy();
  state.charts[id] = new Chart($(id), cfg);
}

/* ---------------- transactions ---------------- */
function fillFilters() {
  const d = state.data;
  const keep = (el) => el.value;
  const opts = (el, first, values) => { const v = keep(el); el.innerHTML = `<option value="">${first}</option>` + values.map((x) => `<option>${esc(x)}</option>`).join(''); el.value = values.includes(v) ? v : ''; };
  opts($('fCard'), 'All cards & accounts', d.cards.map((c) => c.card));
  opts($('sCard'), 'All cards & accounts', d.cards.map((c) => c.card));
  opts($('fCat'), 'All categories', [...new Set(d.transactionList.map((t) => t.category))].sort());
}
function filteredTxns() {
  const q = $('fSearch').value.trim().toLowerCase();
  const card = $('fCard').value, cat = $('fCat').value, type = $('fType').value, from = $('fFrom').value, to = $('fTo').value;
  const { k, dir } = state.sort;
  return state.data.transactionList.filter((t) =>
    (!q || t.description.toLowerCase().includes(q)) && (!card || t.card === card) && (!cat || t.category === cat) &&
    (!type || (type === 'dr' ? t.debit > 0 : t.credit > 0)) && (!from || t.txnDate >= from) && (!to || t.txnDate <= to))
    .sort((a, b) => {
      const va = a[k], vb = b[k];
      const c = typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb));
      return (c || a.txnDate.localeCompare(b.txnDate)) * dir;
    });
}
const TX_COLS = [['txnDate', 'Date'], ['card', 'Card'], ['description', 'Description'], ['category', 'Category'], ['debit', 'Debit (₹)', 'n'], ['credit', 'Credit (₹)', 'n'], ['statementDate', 'Statement']];
function renderTransactions() {
  const rows = filteredTxns();
  const { k, dir } = state.sort;
  const head = TX_COLS.map(([key, label, cls]) => `<th data-k="${key}" class="${cls || ''}">${label}${key === k ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('');
  const shown = rows.slice(0, 2000);
  const body = shown.map((t) => `<tr><td>${fmtD(t.txnDate)}</td><td><span class="sw" style="background:${cardColor(t.card)}"></span>${esc(t.card)}</td><td class="desc">${esc(t.description)}</td><td class="muted">${esc(t.category)}</td><td class="n">${t.debit ? inr(t.debit) : ''}</td><td class="n cr">${t.credit ? inr(t.credit) : ''}</td><td class="muted">${fmtD(t.statementDate)}</td></tr>`).join('');
  const dr = rows.reduce((a, t) => a + t.debit, 0), cr = rows.reduce((a, t) => a + t.credit, 0);
  $('txnTable').innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body || '<tr><td colspan="7" class="muted">No transactions match these filters.</td></tr>'}</tbody>` +
    `<tfoot><tr><td colspan="4">Total (${rows.length} transactions)</td><td class="n">${inr(dr)}</td><td class="n">${inr(cr)}</td><td></td></tr></tfoot>`;
  $('txnCount').textContent = `${rows.length} of ${state.data.transactionList.length} transactions · Net (debits − credits): ₹${inr(dr - cr)}` + (rows.length > shown.length ? ` · showing first ${shown.length}` : '');
}
$('txnTable').onclick = (e) => {
  const th = e.target.closest('th[data-k]');
  if (!th) return;
  state.sort = { k: th.dataset.k, dir: state.sort.k === th.dataset.k ? -state.sort.dir : 1 };
  renderTransactions();
};
['fSearch', 'fCard', 'fCat', 'fType', 'fFrom', 'fTo'].forEach((id) => $(id).addEventListener('input', () => state.data && renderTransactions()));
$('fReset').onclick = () => { ['fSearch', 'fCard', 'fCat', 'fType', 'fFrom', 'fTo'].forEach((id) => ($(id).value = '')); renderTransactions(); };
$('fExport').onclick = () => {
  const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
  const lines = [['Date', 'Card', 'Bank', 'Description', 'Category', 'Debit', 'Credit', 'Statement Date', 'File'].join(',')]
    .concat(filteredTxns().map((t) => [t.txnDate, t.card, t.bank, q(t.description), t.category, t.debit || '', t.credit || '', t.statementDate, q(t.file)].join(',')));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv' }));
  a.download = 'transactions.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

/* ---------------- statements ---------------- */
function renderStatements() {
  const card = $('sCard').value;
  const rows = state.data.statementList.filter((s) => !card || s.card === card);
  const v = (x) => (x == null ? '<span class="muted">–</span>' : inr(x));
  const badge = (s) => s.reconciled == null ? '<span class="badge none">– n/a</span>'
    : s.reconciled ? '<span class="badge good">✓ Yes</span>' : `<span class="badge critical">✕ Off by ₹${inr(s.difference)}</span>`;
  $('stmtTable').innerHTML = `<thead><tr><th>Card</th><th>Statement</th><th>Period</th><th class="n">Previous (₹)</th><th class="n">Debits (₹)</th><th class="n">Credits (₹)</th><th class="n">Closing (₹)</th><th class="n">Total due (₹)</th><th class="n">Min due (₹)</th><th>Due date</th><th class="n">Txns</th><th>Reconciled</th><th>File</th></tr></thead><tbody>` +
    rows.map((s) => `<tr><td><span class="sw" style="background:${cardColor(s.card)}"></span>${esc(s.card)}</td><td>${fmtD(s.statementDate)}</td><td class="muted">${esc(s.period)}</td><td class="n">${v(s.previousBalance)}</td><td class="n">${v(s.debits)}</td><td class="n">${v(s.credits)}</td><td class="n">${v(s.closingBalance)}</td><td class="n">${v(s.totalDue)}</td><td class="n">${v(s.minDue)}</td><td>${s.dueDate ? fmtD(s.dueDate) : `<span class="muted">${s.kind === 'account' ? '–' : 'No payment'}</span>`}</td><td class="n">${s.transactions}</td><td>${badge(s)}</td><td class="muted">${esc(s.file)}</td></tr>`).join('') + '</tbody>';
}
$('sCard').addEventListener('input', () => state.data && renderStatements());

/* ---------------- unlock PDF ---------------- */
$('ulOut').value = store.get('unlockFolder') || '';
$('ulBrowse').onclick = () => openPicker('ulOut');
$('ulShow').onchange =() => { $('ulPassword').type = $('ulShow').checked ? 'text' : 'password'; };
$('ulPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('ulRun').click(); });
$('ulRun').onclick = async () => {
  const files = [...$('ulFiles').files];
  const ulMsg = (text, kind) => { $('ulMsg').innerHTML = text ? `<div class="msg ${kind}"><span>${kind === 'err' ? '⚠' : '✓'}</span><span>${esc(text)}</span></div>` : ''; };
  if (!files.length) { ulMsg('Please choose at least one PDF file.', 'err'); return; }
  $('ulRun').disabled = true; $('ulRun').innerHTML = '<span class="spin"></span> Working…'; ulMsg('', '');
  const outDir = $('ulOut').value.trim().replace(/^"|"$/g, '');
  if (outDir) store.set('unlockFolder', outDir);
  const rows = [];
  let downloaded = 0;
  for (const [i, f] of files.entries()) {
    if (files.length > 1) $('ulRun').innerHTML = `<span class="spin"></span> ${i + 1} of ${files.length}…`;
    try {
      const qs = new URLSearchParams();
      if (!$('ulScripts').checked) qs.set('scripts', 'keep');
      if (outDir) { qs.set('saveTo', outDir); qs.set('name', f.name); if ($('ulOverwrite').checked) qs.set('overwrite', '1'); }
      // browsers drop downloads that fire too quickly in a row, so wait 1 second between them
      if (!outDir && downloaded) await new Promise((res) => setTimeout(res, 1000));
      const r = await fetch('/api/unlock' + (qs.size ? '?' + qs : ''), {
        method: 'POST',
        headers: { 'Content-Type': 'application/pdf', 'X-Pdf-Password': encodeURIComponent($('ulPassword').value) },
        body: f,
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
      let where, wasEncrypted, popups;
      if (outDir) {
        const d = await r.json();
        where = d.path; wasEncrypted = d.wasEncrypted; popups = d.scriptsRemoved;
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await r.blob()); a.download = f.name;
        document.body.appendChild(a); a.click(); a.remove();
        downloaded++;
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        where = f.name + ' (Downloads)';
        wasEncrypted = r.headers.get('X-Was-Encrypted') === '1';
        popups = +(r.headers.get('X-Scripts-Removed') || 0);
      }
      const note = (wasEncrypted ? `Saved to ${where}` : `Was not locked; saved a copy to ${where}`)
        + (popups ? ` · ${popups} pop-up script${popups === 1 ? '' : 's'} removed` : '');
      rows.push({ file: f.name, ok: true, note });
    } catch (e) {
      rows.push({ file: f.name, ok: false, note: e.message });
    }
  }
  const good = rows.filter((r) => r.ok).length;
  ulMsg(good === rows.length ? `Password removed from ${good} file${good === 1 ? '' : 's'}; saved to ${outDir || 'your Downloads folder'}.` : `${good} of ${rows.length} files unlocked.`, good === rows.length ? 'ok' : 'err');
  $('ulResult').innerHTML = '<thead><tr><th>File</th><th>Result</th><th>Details</th></tr></thead><tbody>' +
    rows.map((r) => `<tr><td>${esc(r.file)}</td><td>${r.ok ? '<span class="badge good">✓ Unlocked</span>' : '<span class="badge critical">✕ Failed</span>'}</td><td class="muted">${esc(r.note)}</td></tr>`).join('') + '</tbody>';
  $('ulResultWrap').classList.remove('hidden');
  $('ulRun').disabled = false; $('ulRun').textContent = 'Remove password';
};

/* ---------------- start ---------------- */
(async function init() {
  noData();
  const qs = new URLSearchParams(location.search); // ?folder=...&tab=... for bookmarks
  const folder = qs.get('folder') || store.get('folder');
  if (folder) { $('folder').value = folder; $('folderChip').textContent = folder; }
  $('accountFolder').value = qs.get('folder') ? qs.get('accountFolder') || '' : store.get('accountFolder') || '';
  const tab = qs.get('tab') || store.get('tab');
  if (tab && $('tab-' + tab)) showTab(tab);
  if (folder) await loadData(folder, false);
})();

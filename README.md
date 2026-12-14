# Card Statement Service

Fastify microservice that takes a folder of credit-card statement PDFs, sorts them into
`<Card>\<Year>\` folders and builds `CreditCard_Transactions.xlsx` (every transaction, card-wise and date-wise).

Supported statements: **SBI Card, IndusInd, Kotak** (other banks: best effort, one-line `dd/mm/yyyy … amount [Cr]` layouts).

Bank account (savings / current, debit card) statements are merged into the same workbook:

- **Spreadsheets** (`.xls`, `.xlsx`, `.csv`) of any bank with date, description, debit/credit (or amount + Dr/Cr) and balance columns
- **PDFs** of **Axis, Kotak and SBI** accounts

The same account as PDF *and* spreadsheet, or with overlapping periods, is counted once. Account files are never moved.
Transfers between loaded accounts, card bill payments, investments and loans get their own categories and are left out of
the dashboard's net spend, so card purchases are not counted twice.

## Run

```bash
npm install
npm start            # http://127.0.0.1:3000
npm test             # parser and processing tests (synthetic PDFs)
```

Open http://127.0.0.1:3000, click **Browse…**, pick the folder, click **Organize & Create Excel**.

## Web UI

| Tab | What it shows |
|-----|---------------|
| **Organize** | Folder picker, options (move files, calendar / financial-year folders, PDF password), live progress bar while PDFs are read, result summary, Excel download. **Load data** reads a folder without moving anything. |
| **Dashboard** | Card filter, tiles (net spend, payments, fees & interest, statements reconciled), spend by month stacked by card, spend by category, cards table, top merchants, notes. |
| **Transactions** | Every transaction with search, card / category / debit-credit / date-range filters, sortable columns, totals, CSV export. |
| **Statements** | One row per statement with balances, due dates and a reconciled ✓ / ✕ badge. |
| **Unlock PDF** | Pick one or more locked PDFs, enter the password and an output folder; unlocked copies are saved there under their original names (or downloaded, if no folder is given) with the password removed and, by default, pop-up scripts such as SBI's "DO NOT SHARE your OTP…" alert stripped (originals are not changed). |

Light and dark mode follow the system setting; the ◐ button switches them by hand.
The last folder and tab are remembered, and `/?folder=<path>&tab=dashboard` opens a folder directly.
Chart.js is served from `node_modules`, so the UI works without internet.

| Env var        | Default     | Meaning |
|----------------|-------------|---------|
| `PORT`         | `3000`      | HTTP port |
| `HOST`         | `127.0.0.1` | Bind address. The service reads and moves files on this machine, so keep it on localhost unless you put auth in front of it. |
| `ALLOWED_ROOT` | (none)      | If set, every folder the API touches must be inside this path (e.g. `D:\Accounting`). |

## API

| Method | Path | Description |
|--------|------|-------------|
| GET  | `/api/health` | `{ "status": "ok" }` |
| GET  | `/api/browse?path=<dir>` | Sub-folders and PDF count of `<dir>`; no `path` → drives (Windows). |
| POST | `/api/process` | Organize + build Excel (body below). Returns JSON; with `?stream=1` returns NDJSON lines `{type: progress|log|result|error}`. |
| GET  | `/api/data?folder=<dir>[&accountFolder=<dir>][&refresh=1]` | Statements + transactions for the UI. Uses the last result, or reads the folder without moving anything. |
| GET  | `/api/excel?folder=<dir>` | Download the workbook created for `<dir>`. |
| POST | `/api/unlock` | Body: raw PDF (`Content-Type: application/pdf`), password in the `X-Pdf-Password` header (URI-encoded). Returns the PDF without its password or JavaScript (`?scripts=keep` keeps the scripts); headers `X-Was-Encrypted`, `X-Scripts-Removed`. With `?saveTo=<dir>&name=<file.pdf>[&overwrite=1]` it writes the file there and returns `{path, wasEncrypted, scriptsRemoved}` (409 if the file exists). 401 for a missing or wrong password. |

`POST /api/process` body:

```json
{
  "folder": "D:\\Accounting\\CrediteCard2024_20",
  "accountFolder": "D:\\Account 2026-2027", // optional: bank account statements, merged into the same Excel
  "moveFiles": true,          // false = only build the Excel, don't move PDFs
  "financialYear": false,     // true = FY2024-25 folders (Apr–Mar) instead of 2024, 2025
  "password": "optional PDF password"
}
```

Response: `statements`, `transactions`, `moved`, `totalDebits`, `totalCredits`, per-card `cards[]`,
`issues[]` (duplicates, missing months, statements that don't or can't be reconciled), `excelPath`, `log[]`.

Re-running on the same folder is safe: PDFs already in place are not moved again, new PDFs are filed, and the Excel is rebuilt.

## Excel workbook

- **Summary** – totals per card, debits by category and by month
- **All Transactions** – every entry, sorted by card then date (Debit / Credit columns, source file)
- **One sheet per card** – that card's entries by date with a cumulative Dr − Cr column
- **Statements** – one row per statement: balances, due dates, credit limit, and a *Reconciled* check
- **Notes** – duplicates skipped, gaps between statements, anything that didn't reconcile or couldn't be checked

## Layout

```
src/server.js      Fastify app + routes
src/processor.js   scan → parse → move → de-duplicate → Excel
src/parsers.js     bank-specific statement parsers (IndusInd, SBI, Kotak/generic)
src/accounts.js    bank account statements: parsing, PDF/spreadsheet merging, own transfers
src/tables.js      .xls / .xlsx / .csv -> rows (xls.js reads the legacy .xls format)
src/pdfText.js     PDF → visual text lines (pdfjs-dist)
src/categorizer.js keyword-based spend categories
src/excel.js       workbook writer (exceljs)
src/unlock.js      removes PDF passwords and JavaScript pop-ups (mupdf)
public/            web UI (index.html, app.css, app.js)
test/              automated tests (node --test)
scripts/           dev helpers (dump PDF text, self-test against a reference CSV)
```

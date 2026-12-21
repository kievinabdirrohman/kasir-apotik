import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import express from 'express';
import Database from 'better-sqlite3';
import { toSQL, toTS } from '../mapper.js';
import { legacyMultiplier, legacyPurchasePricePerBase, validateUnitDefinitions } from '../utils/unitConversion.js';


// ---------------------------------------------------------------------------
// Migration page (served at GET /migrate)
// ---------------------------------------------------------------------------
const MIGRATE_HTML = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <title>Migrasi Data localStorage → SQLite</title>
  <style>
    body { font-family: sans-serif; max-width: 700px; margin: 40px auto; padding: 0 20px; }
    h1 { color: #1d4ed8; }
    button { background: #1d4ed8; color: white; padding: 10px 24px; border: none; border-radius: 6px; cursor: pointer; font-size: 16px; }
    button:disabled { background: #94a3b8; cursor: not-allowed; }
    #log { white-space: pre-wrap; background: #f1f5f9; padding: 12px; border-radius: 6px; font-family: monospace; font-size: 13px; margin-top: 16px; min-height: 60px; }
    table { border-collapse: collapse; width: 100%; margin-top: 16px; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 12px; text-align: left; }
    th { background: #e2e8f0; }
    .success { color: #16a34a; font-weight: bold; }
    .error { color: #dc2626; font-weight: bold; }
  </style>
</head>
<body>
  <h1>Migrasi Data: localStorage → SQLite</h1>
  <p>Masuk sebagai admin. Impor hanya dapat dilakukan ketika database belum berisi data operasional.</p>
  <label>Username admin <input id="username" autocomplete="username"></label>
  <label>Password <input id="password" type="password" autocomplete="current-password"></label>
  <button id="btnMigrate" onclick="runMigration()">Mulai Migrasi</button>
  <div id="log">Siap untuk migrasi...</div>
  <div id="report"></div>

  <script>
    const API = location.origin;

    function safeParseLS(key, fallback) {
      try {
        const val = JSON.parse(localStorage.getItem(key));
        return val ?? fallback;
      } catch { return fallback; }
    }

    function log(msg) {
      document.getElementById('log').textContent += '\\n' + msg;
    }

    async function runMigration() {
      const btn = document.getElementById('btnMigrate');
      btn.disabled = true;
      document.getElementById('log').textContent = 'Memulai migrasi...';
      document.getElementById('report').innerHTML = '';

      try {
        const loginRes = await fetch(API + '/api/auth/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: document.getElementById('username').value, password: document.getElementById('password').value }),
        });
        const loginData = await loginRes.json();
        if (!loginRes.ok || !loginData.data?.token) throw new Error(loginData.error || 'Login admin gagal');
        const token = loginData.data.token;
        const headers = { Authorization: 'Bearer ' + token };

        // 1. Read all 8 localStorage keys
        const medicines    = safeParseLS('apotek_medicines', []);
        const users        = safeParseLS('apotek_users', []);
        const transactions = safeParseLS('apotek_transactions', []);
        const customers    = safeParseLS('apotek_customers', []);
        const doctors      = safeParseLS('apotek_doctors', []);
        const stockHistory = safeParseLS('apotek_stock_history', []);
        const cashFlows    = safeParseLS('apotek_cash_flows', []);
        const settings     = safeParseLS('apotek_settings', null);

        log('Data dibaca dari localStorage: medicines=' + medicines.length + ', transactions=' + transactions.length);

        // 2. Check if DB already has data
        const checkRes = await fetch(API + '/api/medicines', { headers });
        const checkData = await checkRes.json();
        if (checkData.data && checkData.data.length > 0) {
          throw new Error('Database sudah berisi barang. Impor ditolak agar transaksi baru tidak tertimpa.');
        }

        // 3. Validate transaction_items — filter orphaned items (Requirement 7.5)
        const medicineIds = new Set(medicines.map(m => m.id));
        let totalItemsSkipped = 0;
        const validatedTransactions = transactions.map(tx => {
          const items = tx.items || [];
          const validItems = items.filter(item => {
            if (!medicineIds.has(item.medicineId)) {
              console.warn('WARN: skipped transaction_item — referenced medicine ' + item.medicineId + ' not found');
              log('WARN: skipped transaction_item — referenced medicine ' + item.medicineId + ' not found');
              totalItemsSkipped++;
              return false;
            }
            return true;
          });
          return { ...tx, items: validItems };
        });

        // 4. Call POST /api/reset with full validated payload
        log('Mengirim data ke server...');
        const operationId = sessionStorage.getItem('apotek_migration_operation') || crypto.randomUUID();
        sessionStorage.setItem('apotek_migration_operation', operationId);
        const resetRes = await fetch(API + '/api/reset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({
            operationId,
            settings: settings || {},
            users,
            medicines,
            customers,
            doctors,
            transactions: validatedTransactions,
            stockHistory,
            cashFlows,
          }),
        });

        if (!resetRes.ok) {
          const err = await resetRes.json().catch(() => ({}));
          if (resetRes.status < 500) sessionStorage.removeItem('apotek_migration_operation');
          throw new Error(err.error || 'HTTP ' + resetRes.status);
        }
        sessionStorage.removeItem('apotek_migration_operation');

        // 5. Set migration flag
        localStorage.setItem('apotek_migrated_to_sqlite', 'true');

        log('\\n✅ Migrasi berhasil!');

        // 6. Show report table
        const reportData = [
          { table: 'settings',          migrated: settings ? 1 : 0,      skipped: 0 },
          { table: 'users',             migrated: users.length,           skipped: 0 },
          { table: 'medicines',         migrated: medicines.length,       skipped: 0 },
          { table: 'customers',         migrated: customers.length,       skipped: 0 },
          { table: 'doctors',           migrated: doctors.length,         skipped: 0 },
          { table: 'transactions',      migrated: validatedTransactions.length, skipped: 0 },
          { table: 'transaction_items', migrated: validatedTransactions.reduce((s,t) => s + (t.items||[]).length, 0), skipped: totalItemsSkipped },
          { table: 'stock_history',     migrated: stockHistory.length,    skipped: 0 },
          { table: 'cash_flows',        migrated: cashFlows.length,       skipped: 0 },
        ];

        let tableHtml = '<h2>Laporan Migrasi</h2><table><tr><th>Tabel</th><th>Dimigrasikan</th><th>Dilewati</th></tr>';
        reportData.forEach(r => {
          tableHtml += '<tr><td>' + r.table + '</td><td>' + r.migrated + '</td><td>' + r.skipped + '</td></tr>';
        });
        tableHtml += '</table><p class="success">Migrasi selesai. Anda dapat menutup halaman ini dan membuka aplikasi.</p>';
        document.getElementById('report').innerHTML = tableHtml;

      } catch (err) {
        log('\\n❌ Error: ' + err.message);
        document.getElementById('report').innerHTML = '<p class="error">Migrasi gagal: ' + err.message + '</p>';
        btn.disabled = false;
      }
    }
  </script>
</body>
</html>`;

// ---------------------------------------------------------------------------
// Schema location & migrations (upgrade-safe DB)
// ---------------------------------------------------------------------------

export interface ServerOptions {
  dbPath: string;
  /** CORS origin for the frontend. Defaults to the Vite dev server origin. */
  corsOrigin?: string;
}

/**
 * Locate sqlite/schema.sql. Works in three contexts:
 *  - dev CLI  : `tsx server.ts` from the repo root (cwd)
 *  - dev shell: `tsx electron/main.ts` from the repo root (cwd)
 *  - packaged : electron-builder `extraResources` → resources/sqlite/schema.sql
 * Optionally overridable with SCHEMA_PATH.
 */
function resolveSchemaSql(): string {
  // process.resourcesPath only exists inside an Electron (packaged) runtime
  const resourcesDir = typeof process !== 'undefined' ? (process as any).resourcesPath : '';
  const candidates = [
    process.env.SCHEMA_PATH,
    resourcesDir ? path.join(resourcesDir, 'sqlite', 'schema.sql') : '',
    path.resolve('sqlite', 'schema.sql'),
  ];
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }
  throw new Error('sqlite/schema.sql tidak ditemukan. Jalankan dari root proyek atau set env SCHEMA_PATH.');
}

/**
 * Additive migrations — the heart of "upgradable without breaking the DB".
 *
 * Fresh databases get the full schema from schema.sql (including every column
 * below). Existing databases skip the CREATE TABLE (IF NOT EXISTS) and then
 * receive only the missing pieces here — no DROP, no destructive rewrite — so
 * data is preserved across app upgrades.
 *
 * Migration array order defines the schema version; PRAGMA user_version records
 * the last applied entry so each migration runs exactly once per database.
 */
const MIGRATIONS: { sql: string }[] = [
  // v1: thermal printer settings for the desktop (Electron) auto-print feature
  { sql: `ALTER TABLE settings ADD COLUMN printer_name TEXT DEFAULT ''` },
  { sql: `ALTER TABLE settings ADD COLUMN paper_width TEXT DEFAULT '58mm'` },
  // v2: optional batch number (no_batch) on medicine master data & sale items
  { sql: `ALTER TABLE medicines ADD COLUMN no_batch TEXT` },
  { sql: `ALTER TABLE transaction_items ADD COLUMN no_batch TEXT` },
  // v3: batch number on stock history rows so every stock movement records its batch
  { sql: `ALTER TABLE stock_history ADD COLUMN no_batch TEXT` },
  // v4: customer-specific pricing table
  { sql: `CREATE TABLE IF NOT EXISTS medicine_customer_prices (id TEXT PRIMARY KEY, medicine_id TEXT NOT NULL, customer_id TEXT NOT NULL, price REAL NOT NULL DEFAULT 0, UNIQUE(medicine_id, customer_id), FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE CASCADE, FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE)` },
  // v5: customer tracking on transaction items
  { sql: `ALTER TABLE transaction_items ADD COLUMN customer_id TEXT` },
  { sql: `ALTER TABLE transaction_items ADD COLUMN customer_name TEXT` },
  // v9: explicit price source snapshot on sale items
  { sql: `ALTER TABLE transaction_items ADD COLUMN price_source TEXT DEFAULT 'normal'` },
  // v10: configurable thermal receipt layout
  { sql: `ALTER TABLE settings ADD COLUMN margin_top_mm REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE settings ADD COLUMN margin_right_mm REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE settings ADD COLUMN margin_bottom_mm REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE settings ADD COLUMN margin_left_mm REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE settings ADD COLUMN printer_font_size REAL NOT NULL DEFAULT 7` },
  { sql: `ALTER TABLE settings ADD COLUMN printer_line_height REAL NOT NULL DEFAULT 1.2` },
  { sql: `ALTER TABLE settings ADD COLUMN printer_label_width_pct REAL NOT NULL DEFAULT 56` },
  { sql: `ALTER TABLE settings ADD COLUMN printer_column_gap_mm REAL NOT NULL DEFAULT 2` },
  { sql: `ALTER TABLE settings ADD COLUMN printer_amount_alignment TEXT NOT NULL DEFAULT 'right'` },
  // v11: use zero software margins by default; hardware safe-area remains in the renderer
  { sql: `UPDATE settings SET margin_top_mm = 0, margin_right_mm = 0, margin_bottom_mm = 0, margin_left_mm = 0` },
  // v12: change the legacy printer default from 10pt to 7pt
  { sql: `UPDATE settings SET printer_font_size = 7 WHERE printer_font_size = 10` },
  // v13: unit-aware sale and stock snapshots
  { sql: `ALTER TABLE transaction_items ADD COLUMN unit_id TEXT` },
  { sql: `ALTER TABLE stock_history ADD COLUMN input_unit_id TEXT` },
  { sql: `ALTER TABLE stock_history ADD COLUMN input_unit TEXT` },
  { sql: `ALTER TABLE stock_history ADD COLUMN input_qty INTEGER` },
  { sql: `ALTER TABLE stock_history ADD COLUMN input_multiplier INTEGER` },
  // v14: additive multi-unit master and customer pricing
  { sql: `CREATE TABLE IF NOT EXISTS medicine_units (id TEXT PRIMARY KEY, medicine_id TEXT NOT NULL, unit TEXT NOT NULL, multiplier_to_base INTEGER NOT NULL DEFAULT 1 CHECK (multiplier_to_base >= 1), sort_order INTEGER NOT NULL DEFAULT 0, price_per_base REAL NOT NULL DEFAULT 0, purchase_price_per_base REAL DEFAULT 0, is_primary INTEGER NOT NULL DEFAULT 0, UNIQUE(medicine_id, unit), UNIQUE(medicine_id, sort_order), FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE CASCADE)` },
  { sql: `CREATE TABLE IF NOT EXISTS medicine_unit_customer_prices (id TEXT PRIMARY KEY, medicine_id TEXT NOT NULL, medicine_unit_id TEXT NOT NULL, customer_id TEXT NOT NULL, price_per_base REAL NOT NULL DEFAULT 0, UNIQUE(medicine_unit_id, customer_id), FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE CASCADE, FOREIGN KEY (medicine_unit_id) REFERENCES medicine_units(id) ON DELETE CASCADE, FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_medicine_units_medicine ON medicine_units(medicine_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_medicine_unit_customer_prices_unit ON medicine_unit_customer_prices(medicine_unit_id)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_medicine_unit_customer_prices_customer ON medicine_unit_customer_prices(customer_id)` },
  // v31-v33: custom package prices; unit multipliers remain stock-only
  { sql: `CREATE TABLE IF NOT EXISTS medicine_custom_prices (id TEXT PRIMARY KEY, medicine_id TEXT NOT NULL, unit_id TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0), total_price REAL NOT NULL CHECK (total_price >= 0), sort_order INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, UNIQUE(medicine_id, unit_id, quantity), FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE CASCADE, FOREIGN KEY (unit_id) REFERENCES medicine_units(id) ON DELETE CASCADE)` },
  { sql: `CREATE TABLE IF NOT EXISTS medicine_custom_price_customers (id TEXT PRIMARY KEY, custom_price_id TEXT NOT NULL, customer_id TEXT NOT NULL, total_price REAL NOT NULL CHECK (total_price >= 0), UNIQUE(custom_price_id, customer_id), FOREIGN KEY (custom_price_id) REFERENCES medicine_custom_prices(id) ON DELETE CASCADE, FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_medicine_custom_prices_medicine ON medicine_custom_prices(medicine_id); CREATE INDEX IF NOT EXISTS idx_medicine_custom_price_customers_price ON medicine_custom_price_customers(custom_price_id); CREATE INDEX IF NOT EXISTS idx_medicine_custom_price_customers_customer ON medicine_custom_price_customers(customer_id)` },
  // v34-v38: immutable pricing snapshot metadata on transaction items
  { sql: `ALTER TABLE transaction_items ADD COLUMN pricing_mode TEXT NOT NULL DEFAULT 'legacy'` },
  { sql: `ALTER TABLE transaction_items ADD COLUMN custom_price_id TEXT` },
  { sql: `ALTER TABLE transaction_items ADD COLUMN custom_quantity INTEGER DEFAULT 1` },
  { sql: `ALTER TABLE transaction_items ADD COLUMN custom_unit TEXT` },
  { sql: `ALTER TABLE transaction_items ADD COLUMN custom_total_price REAL` },
  // v39: reserve a migration version for primary-unit row normalization
  { sql: `SELECT 1` },
  // v40-v41: track the latest product update for deterministic catalogue ordering
  { sql: `ALTER TABLE medicines ADD COLUMN updated_at TEXT` },
  { sql: `UPDATE medicines SET updated_at = CURRENT_TIMESTAMP WHERE updated_at IS NULL` },
  // v42-v43: track stock-history insertion/update ordering
  { sql: `ALTER TABLE stock_history ADD COLUMN updated_at TEXT` },
  { sql: `UPDATE stock_history SET updated_at = COALESCE(date, CURRENT_TIMESTAMP) WHERE updated_at IS NULL` },
  // v44: margin and immutable cost/profit snapshots for every selling profile
  { sql: `ALTER TABLE medicine_customer_prices ADD COLUMN margin_pct REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_units ADD COLUMN selling_price REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_units ADD COLUMN margin_pct REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_unit_customer_prices ADD COLUMN selling_price REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_unit_customer_prices ADD COLUMN margin_pct REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_custom_prices ADD COLUMN margin_pct REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_custom_price_customers ADD COLUMN margin_pct REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE transaction_items ADD COLUMN margin_pct REAL DEFAULT 0` },
  { sql: `ALTER TABLE transaction_items ADD COLUMN bhp_amount REAL DEFAULT 0` },
  { sql: `ALTER TABLE transaction_items ADD COLUMN profit_amount REAL DEFAULT 0` },
  // v45: reserve a version for the one-time legacy profile backfill below
  { sql: `SELECT 1` },
  // v46-v50: isolated BHP snapshots for every selling profile. Existing rows
  // deliberately default to zero; historical transactions are untouched.
  { sql: `ALTER TABLE medicine_customer_prices ADD COLUMN bhp_amount REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_units ADD COLUMN bhp_amount REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_unit_customer_prices ADD COLUMN bhp_amount REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_custom_prices ADD COLUMN bhp_amount REAL NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_custom_price_customers ADD COLUMN bhp_amount REAL NOT NULL DEFAULT 0` },
  // v51-v53: new customer prices follow their matching parent by default.
  // Existing rows are explicitly isolated so an upgrade never changes prices.
  { sql: `ALTER TABLE medicine_customer_prices ADD COLUMN inherit_parent INTEGER NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_unit_customer_prices ADD COLUMN inherit_parent INTEGER NOT NULL DEFAULT 0` },
  { sql: `ALTER TABLE medicine_custom_price_customers ADD COLUMN inherit_parent INTEGER NOT NULL DEFAULT 0` },
  // v54: normal customer prices are standalone snapshots, including legacy
  // rows that were previously linked to the medicine's main selling profile.
  { sql: `UPDATE medicine_customer_prices
    SET price = COALESCE((SELECT price FROM medicines m WHERE m.id = medicine_customer_prices.medicine_id), price),
        margin_pct = COALESCE((SELECT margin_pct FROM medicines m WHERE m.id = medicine_customer_prices.medicine_id), margin_pct),
        bhp_amount = COALESCE((SELECT bhp_amount FROM medicines m WHERE m.id = medicine_customer_prices.medicine_id), bhp_amount),
        inherit_parent = 0
    WHERE inherit_parent = 1` },
  // v55: inventory operation journal, revisions, server sessions and counters.
  { sql: `ALTER TABLE medicines ADD COLUMN revision INTEGER NOT NULL DEFAULT 1` },
  { sql: `ALTER TABLE transactions ADD COLUMN operation_id TEXT` },
  { sql: `ALTER TABLE stock_history ADD COLUMN operation_id TEXT` },
  { sql: `ALTER TABLE stock_history ADD COLUMN transaction_id TEXT` },
  { sql: `ALTER TABLE stock_history ADD COLUMN actor_user_id TEXT` },
  { sql: `ALTER TABLE stock_history ADD COLUMN reversal_of TEXT` },
  { sql: `CREATE TABLE IF NOT EXISTS inventory_operations (id TEXT PRIMARY KEY, kind TEXT NOT NULL, actor_user_id TEXT NOT NULL, payload_hash TEXT NOT NULL, reference TEXT, committed_at TEXT NOT NULL, result_json TEXT NOT NULL, FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT)` },
  { sql: `CREATE TABLE IF NOT EXISTS auth_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)` },
  { sql: `CREATE TABLE IF NOT EXISTS transaction_counters (day TEXT PRIMARY KEY, last_number INTEGER NOT NULL CHECK (last_number >= 0))` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_stock_history_updated ON stock_history(updated_at DESC, date DESC, id DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_stock_history_medicine ON stock_history(medicine_id, updated_at DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date DESC, id DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at)` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_medicine_units_revision_insert AFTER INSERT ON medicine_units BEGIN UPDATE medicines SET revision=revision+1 WHERE id=NEW.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_medicine_units_revision_update AFTER UPDATE ON medicine_units BEGIN UPDATE medicines SET revision=revision+1 WHERE id=NEW.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_medicine_units_revision_delete AFTER DELETE ON medicine_units BEGIN UPDATE medicines SET revision=revision+1 WHERE id=OLD.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_medicine_customer_prices_revision_insert AFTER INSERT ON medicine_customer_prices BEGIN UPDATE medicines SET revision=revision+1 WHERE id=NEW.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_medicine_customer_prices_revision_update AFTER UPDATE ON medicine_customer_prices BEGIN UPDATE medicines SET revision=revision+1 WHERE id=NEW.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_medicine_customer_prices_revision_delete AFTER DELETE ON medicine_customer_prices BEGIN UPDATE medicines SET revision=revision+1 WHERE id=OLD.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_unit_customer_prices_revision_insert AFTER INSERT ON medicine_unit_customer_prices BEGIN UPDATE medicines SET revision=revision+1 WHERE id=NEW.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_unit_customer_prices_revision_update AFTER UPDATE ON medicine_unit_customer_prices BEGIN UPDATE medicines SET revision=revision+1 WHERE id=NEW.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_unit_customer_prices_revision_delete AFTER DELETE ON medicine_unit_customer_prices BEGIN UPDATE medicines SET revision=revision+1 WHERE id=OLD.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_custom_prices_revision_insert AFTER INSERT ON medicine_custom_prices BEGIN UPDATE medicines SET revision=revision+1 WHERE id=NEW.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_custom_prices_revision_update AFTER UPDATE ON medicine_custom_prices BEGIN UPDATE medicines SET revision=revision+1 WHERE id=NEW.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_custom_prices_revision_delete AFTER DELETE ON medicine_custom_prices BEGIN UPDATE medicines SET revision=revision+1 WHERE id=OLD.medicine_id; END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_custom_customer_prices_revision_insert AFTER INSERT ON medicine_custom_price_customers BEGIN UPDATE medicines SET revision=revision+1 WHERE id=(SELECT medicine_id FROM medicine_custom_prices WHERE id=NEW.custom_price_id); END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_custom_customer_prices_revision_update AFTER UPDATE ON medicine_custom_price_customers BEGIN UPDATE medicines SET revision=revision+1 WHERE id=(SELECT medicine_id FROM medicine_custom_prices WHERE id=NEW.custom_price_id); END` },
  { sql: `CREATE TRIGGER IF NOT EXISTS trg_custom_customer_prices_revision_delete AFTER DELETE ON medicine_custom_price_customers BEGIN UPDATE medicines SET revision=revision+1 WHERE id=(SELECT medicine_id FROM medicine_custom_prices WHERE id=OLD.custom_price_id); END` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_transactions_status_wib_date ON transactions(status,date(date,'+7 hours'),date DESC,id DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_stock_history_type_updated ON stock_history(type,updated_at DESC,date DESC,id DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_stock_history_wib_date ON stock_history(date(date,'+7 hours'),updated_at DESC,id DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_cash_flows_wib_date ON cash_flows(date(date,'+7 hours'),date DESC,id DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_transactions_customer_date ON transactions(customer_id,date DESC,id DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_transactions_doctor_date ON transactions(doctor_id,date DESC,id DESC)` },
  { sql: `CREATE INDEX IF NOT EXISTS idx_transaction_items_medicine ON transaction_items(medicine_id,transaction_id)` },
];

export const LATEST_MIGRATION_VERSION = MIGRATIONS.length;

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function migrateLegacyUnits(db: Database.Database): void {
  if (!tableExists(db, 'medicines') || !tableExists(db, 'medicine_units')) return;
  const hasLegacyPrices = tableExists(db, 'medicine_customer_prices');
  const hasNewPrices = tableExists(db, 'medicine_unit_customer_prices');
  const medicineColumns = (db.prepare('PRAGMA table_info(medicines)').all() as { name: string }[]).map(column => column.name);
  const selectColumn = (name: string, fallback: string) => medicineColumns.includes(name) ? name : `${fallback} AS ${name}`;
  const medicines = db.prepare(`SELECT id, ${selectColumn('unit', "'Pcs'")}, ${selectColumn('unit_multiplier', '1')}, ${selectColumn('price', '0')}, ${selectColumn('purchase_price', '0')} FROM medicines`).all() as Record<string, unknown>[];
  const run = db.transaction(() => {
    for (const medicine of medicines) {
      const existing = db.prepare('SELECT id FROM medicine_units WHERE medicine_id = ? LIMIT 1').get(medicine.id);
      if (!existing) {
        const multiplier = legacyMultiplier({ unit: String(medicine.unit ?? 'Pcs'), unitMultiplier: Number(medicine.unit_multiplier ?? 1) });
        const price = Number(medicine.price ?? 0);
        const purchase = Number(medicine.purchase_price ?? 0) / multiplier;
        const baseId = `${medicine.id}-base`;
        db.prepare(`INSERT OR IGNORE INTO medicine_units
          (id, medicine_id, unit, multiplier_to_base, sort_order, price_per_base, purchase_price_per_base, is_primary)
          VALUES (?, ?, ?, 1, 0, ?, ?, ?)`)
          .run(baseId, medicine.id, multiplier > 1 && medicine.unit !== 'Pcs' ? 'Pcs' : String(medicine.unit ?? 'Pcs'), price, multiplier > 1 ? purchase : Number(medicine.purchase_price ?? 0), multiplier === 1 ? 1 : 0);
        if (multiplier > 1 && medicine.unit !== 'Pcs') {
          db.prepare(`INSERT OR IGNORE INTO medicine_units
            (id, medicine_id, unit, multiplier_to_base, sort_order, price_per_base, purchase_price_per_base, is_primary)
            VALUES (?, ?, ?, ?, 1, ?, ?, 1)`)
            .run(`${medicine.id}-legacy`, medicine.id, String(medicine.unit), multiplier, price, purchase);
        }
      }
      if (hasLegacyPrices && hasNewPrices) {
        const primary = db.prepare('SELECT id FROM medicine_units WHERE medicine_id = ? ORDER BY is_primary DESC, sort_order DESC LIMIT 1').get(medicine.id) as { id?: string } | undefined;
        if (primary?.id) {
          const prices = db.prepare('SELECT id, customer_id, price FROM medicine_customer_prices WHERE medicine_id = ?').all(medicine.id) as Record<string, unknown>[];
          for (const price of prices) {
            db.prepare(`INSERT OR IGNORE INTO medicine_unit_customer_prices
              (id, medicine_id, medicine_unit_id, customer_id, price_per_base)
              VALUES (?, ?, ?, ?, ?)`)
              .run(`legacy-${price.id}`, medicine.id, primary.id, price.customer_id, price.price);
          }
        }
      }
    }
  });
  run();
}

/** Promote primary-unit customer rows to the isolated normal-price profile. */
function migratePrimaryUnitCustomerPrices(db: Database.Database): void {
  if (!tableExists(db, 'customers') || !tableExists(db, 'medicine_customer_prices') || !tableExists(db, 'medicine_unit_customer_prices')) return;
  db.prepare(`
    INSERT OR IGNORE INTO medicine_customer_prices
      (id, medicine_id, customer_id, price, margin_pct, bhp_amount, inherit_parent)
    SELECT 'legacy-primary-customer-' || p.id,
      p.medicine_id,
      p.customer_id,
      COALESCE(NULLIF(p.selling_price, 0), p.price_per_base * MAX(1, u.multiplier_to_base)),
      COALESCE(p.margin_pct, 0),
      COALESCE(p.bhp_amount, 0),
      0
    FROM medicine_unit_customer_prices p
    JOIN medicine_units u ON u.id = p.medicine_unit_id AND u.medicine_id = p.medicine_id
    WHERE u.is_primary = 1
      AND NOT EXISTS (
        SELECT 1 FROM medicine_customer_prices n
        WHERE n.medicine_id = p.medicine_id AND n.customer_id = p.customer_id
      )
  `).run();
}

function migrateLegacyCustomPrices(db: Database.Database): void {
  if (!tableExists(db, 'medicine_custom_prices') || !tableExists(db, 'medicine_custom_price_customers')) return;
  const medicines = db.prepare('SELECT id, price FROM medicines').all() as { id: string; price: number }[];
  db.transaction(() => {
    for (const medicine of medicines) {
      const units = db.prepare('SELECT * FROM medicine_units WHERE medicine_id = ? ORDER BY sort_order').all(medicine.id) as Record<string, unknown>[];
      if (!units.length) continue;
      const primary = units.find(unit => Number(unit.is_primary) === 1) || units[units.length - 1];
      const primaryBasePrice = Number(primary.price_per_base || 0);
      const primaryMultiplier = Math.max(1, Number(primary.multiplier_to_base) || 1);

      // The multi-unit release stored prices per base item. Convert only once
      // into the new normal price, whose value is the total primary package.
      if (primaryBasePrice > 0) {
        db.prepare('UPDATE medicines SET price = ? WHERE id = ?').run(primaryBasePrice * primaryMultiplier, medicine.id);
      }

      const oldCustomerPrices = db.prepare(`
        SELECT p.customer_id, p.price_per_base, p.medicine_unit_id, u.multiplier_to_base, u.is_primary
        FROM medicine_unit_customer_prices p
        JOIN medicine_units u ON u.id = p.medicine_unit_id
        WHERE p.medicine_id = ?
      `).all(medicine.id) as Record<string, unknown>[];
      for (const price of oldCustomerPrices) {
        const totalPrice = Number(price.price_per_base || 0) * Math.max(1, Number(price.multiplier_to_base) || 1);
        if (totalPrice <= 0) continue;
        if (Number(price.is_primary) === 1) {
          db.prepare(`UPDATE medicine_customer_prices SET price = ? WHERE medicine_id = ? AND customer_id = ?`)
            .run(totalPrice, medicine.id, price.customer_id);
          continue;
        }
        const customId = `legacy-custom-${price.medicine_unit_id}`;
        db.prepare(`INSERT OR IGNORE INTO medicine_custom_prices
          (id, medicine_id, unit_id, quantity, total_price, sort_order, is_active)
          VALUES (?, ?, ?, 1, ?, ?, 1)`)
          .run(customId, medicine.id, price.medicine_unit_id, totalPrice, Number(price.multiplier_to_base) || 1);
          db.prepare(`INSERT OR IGNORE INTO medicine_custom_price_customers
           (id, custom_price_id, customer_id, total_price, inherit_parent) VALUES (?, ?, ?, ?, 0)`)
          .run(`legacy-custom-customer-${price.medicine_unit_id}-${price.customer_id}`, customId, price.customer_id, totalPrice);
      }

      for (const unit of units) {
        if (unit.id === primary.id || Number(unit.price_per_base || 0) <= 0) continue;
        const customId = `legacy-unit-custom-${unit.id}`;
        const totalPrice = Number(unit.price_per_base) * Math.max(1, Number(unit.multiplier_to_base) || 1);
        db.prepare(`INSERT OR IGNORE INTO medicine_custom_prices
          (id, medicine_id, unit_id, quantity, total_price, sort_order, is_active)
          VALUES (?, ?, ?, 1, ?, ?, 1)`)
          .run(customId, medicine.id, unit.id, totalPrice, Number(unit.sort_order) || 0);
      }
    }
  })();
}

/** Keep the old primary unit and move its row to position 1. */
function normalizePrimaryUnitRows(db: Database.Database): void {
  if (!tableExists(db, 'medicines') || !tableExists(db, 'medicine_units')) return;
  const medicineColumns = (db.prepare('PRAGMA table_info(medicines)').all() as Array<{ name: string }>).map(column => column.name);
  const selectColumn = (name: string, fallback: string) => medicineColumns.includes(name) ? name : `${fallback} AS ${name}`;
  const medicines = db.prepare(`SELECT id, ${selectColumn('unit', "'Pcs'")}, ${selectColumn('unit_multiplier', '1')} FROM medicines`).all() as Array<{ id: string; unit?: string; unit_multiplier?: number }>;
  db.transaction(() => {
    for (const medicine of medicines) {
      const rows = db.prepare('SELECT id, unit, multiplier_to_base, sort_order, is_primary FROM medicine_units WHERE medicine_id = ? ORDER BY sort_order, id').all(medicine.id) as Array<Record<string, unknown>>;
      if (!rows.length) continue;
      const flagged = rows.find(row => Number(row.is_primary) === 1);
      const matched = rows.find(row => String(row.unit) === String(medicine.unit ?? '') && Number(row.multiplier_to_base) === Number(medicine.unit_multiplier ?? 0));
      const primary = flagged || matched || rows[0];
      const ordered = [primary, ...rows.filter(row => row.id !== primary.id)];

      db.prepare('UPDATE medicine_units SET sort_order = ?, is_primary = 0 WHERE id = ? AND medicine_id = ?')
        .run(-1000000, primary.id, medicine.id);
      ordered.slice(1).forEach((row, index) => {
        db.prepare('UPDATE medicine_units SET sort_order = ?, is_primary = 0 WHERE id = ? AND medicine_id = ?')
          .run(index + 1000000, row.id, medicine.id);
      });
      ordered.forEach((row, index) => {
        db.prepare('UPDATE medicine_units SET sort_order = ?, is_primary = ? WHERE id = ? AND medicine_id = ?')
          .run(index, index === 0 ? 1 : 0, row.id, medicine.id);
      });
      if (medicineColumns.includes('unit_multiplier')) {
        db.prepare('UPDATE medicines SET unit = ?, unit_multiplier = ? WHERE id = ?')
          .run(primary.unit, primary.multiplier_to_base, medicine.id);
      } else {
        db.prepare('UPDATE medicines SET unit = ? WHERE id = ?').run(primary.unit, medicine.id);
      }
    }
  })();
}

/** Keep master HPP in the shared base-unit field; transaction snapshots stay untouched. */
function normalizeMedicinePurchasePrices(db: Database.Database, medicineId: string, packageHpp: number): void {
  const primary = db.prepare(`
    SELECT multiplier_to_base
    FROM medicine_units
    WHERE medicine_id = ?
    ORDER BY is_primary DESC, sort_order ASC, id ASC
    LIMIT 1
  `).get(medicineId) as { multiplier_to_base?: number } | undefined;
  if (!primary) return;
  const multiplier = Math.max(1, Number(primary.multiplier_to_base) || 1);
  const purchasePricePerBase = Math.max(0, Number(packageHpp) || 0) / multiplier;
  db.prepare('UPDATE medicine_units SET purchase_price_per_base = ? WHERE medicine_id = ?')
    .run(purchasePricePerBase, medicineId);
}

function normalizeUnitPurchasePrices(db: Database.Database): void {
  if (!tableExists(db, 'medicines') || !tableExists(db, 'medicine_units')) return;
  const medicineColumns = (db.prepare('PRAGMA table_info(medicines)').all() as Array<{ name: string }>).map(column => column.name);
  const unitColumns = (db.prepare('PRAGMA table_info(medicine_units)').all() as Array<{ name: string }>).map(column => column.name);
  if (!medicineColumns.includes('purchase_price') || !unitColumns.includes('purchase_price_per_base')) return;

  const medicines = db.prepare('SELECT id, purchase_price FROM medicines').all() as Array<{ id: string; purchase_price?: number }>;
  db.transaction(() => {
    for (const medicine of medicines) normalizeMedicinePurchasePrices(db, medicine.id, Number(medicine.purchase_price) || 0);
  })();
}

/** Backfill only newly-added columns; never change historical sale prices. */
function backfillMarginPricing(db: Database.Database): void {
  const medicineColumns = (db.prepare('PRAGMA table_info(medicines)').all() as Array<{ name: string }>).map(column => column.name);
  const medicineBhp = medicineColumns.includes('bhp_amount') ? 'COALESCE(m.bhp_amount, 0)' : '0';
  const transactionColumns = (db.prepare('PRAGMA table_info(transaction_items)').all() as Array<{ name: string }>).map(column => column.name);
  const canBackfillTransactionCost = ['pricing_mode', 'purchase_price', 'unit_multiplier', 'custom_quantity', 'bhp_amount', 'profit_amount', 'margin_pct'].every(column => transactionColumns.includes(column));
  db.transaction(() => {
    db.exec(`
      UPDATE medicine_units
      SET selling_price = CASE
        WHEN sort_order = 0 THEN COALESCE((SELECT price FROM medicines m WHERE m.id = medicine_units.medicine_id), 0)
        ELSE 0
      END
      WHERE selling_price IS NULL OR selling_price = 0;

      UPDATE medicine_unit_customer_prices
      SET selling_price = COALESCE(price_per_base, 0) * MAX(1, COALESCE((SELECT multiplier_to_base FROM medicine_units u WHERE u.id = medicine_unit_customer_prices.medicine_unit_id), 1))
      WHERE selling_price IS NULL OR selling_price = 0;

      UPDATE medicine_customer_prices
      SET margin_pct = COALESCE((
        SELECT CASE
          WHEN (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp}) > 0
          THEN ((medicine_customer_prices.price - (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp})) /
            (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp})) * 100
          ELSE 0
        END
        FROM medicines m JOIN medicine_units u ON u.medicine_id = m.id AND u.is_primary = 1
        WHERE m.id = medicine_customer_prices.medicine_id
      ), 0)
      WHERE margin_pct IS NULL OR margin_pct = 0;

      UPDATE medicine_units
      SET margin_pct = COALESCE((
        SELECT CASE
          WHEN (COALESCE(medicine_units.purchase_price_per_base, 0) * MAX(1, COALESCE(medicine_units.multiplier_to_base, 1)) + ${medicineColumns.includes('bhp_amount') ? 'COALESCE(medicine_units.bhp_amount, 0)' : '0'}) > 0
          THEN ((medicine_units.selling_price - (COALESCE(medicine_units.purchase_price_per_base, 0) * MAX(1, COALESCE(medicine_units.multiplier_to_base, 1)) + ${medicineColumns.includes('bhp_amount') ? 'COALESCE(medicine_units.bhp_amount, 0)' : '0'})) /
            (COALESCE(medicine_units.purchase_price_per_base, 0) * MAX(1, COALESCE(medicine_units.multiplier_to_base, 1)) + ${medicineColumns.includes('bhp_amount') ? 'COALESCE(medicine_units.bhp_amount, 0)' : '0'})) * 100
          ELSE 0
        END FROM medicines m WHERE m.id = medicine_units.medicine_id
      ), 0)
      WHERE (margin_pct IS NULL OR margin_pct = 0) AND sort_order = 0;

      UPDATE medicine_unit_customer_prices
      SET margin_pct = COALESCE((
        SELECT CASE
          WHEN (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp}) > 0
          THEN ((medicine_unit_customer_prices.selling_price - (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp})) /
            (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp})) * 100
          ELSE 0
        END FROM medicines m JOIN medicine_units u ON u.medicine_id = m.id
        WHERE u.id = medicine_unit_customer_prices.medicine_unit_id
      ), 0)
      WHERE margin_pct IS NULL OR margin_pct = 0;

      UPDATE medicine_custom_prices
      SET margin_pct = COALESCE((
        SELECT CASE
          WHEN (COALESCE(p.quantity, 1) * (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp})) > 0
          THEN ((p.total_price - (p.quantity * (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp}))) /
            (p.quantity * (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp}))) * 100
          ELSE 0
        END FROM medicine_custom_prices p JOIN medicine_units u ON u.id = p.unit_id JOIN medicines m ON m.id = p.medicine_id
        WHERE p.id = medicine_custom_prices.id
      ), 0)
      WHERE margin_pct IS NULL OR margin_pct = 0;

      UPDATE medicine_custom_price_customers
      SET margin_pct = COALESCE((
        SELECT CASE
          WHEN (COALESCE(p.quantity, 1) * (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp})) > 0
          THEN ((medicine_custom_price_customers.total_price - (p.quantity * (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp}))) /
            (p.quantity * (COALESCE(u.purchase_price_per_base, 0) * MAX(1, COALESCE(u.multiplier_to_base, 1)) + ${medicineBhp}))) * 100
          ELSE 0
        END FROM medicine_custom_price_customers cp JOIN medicine_custom_prices p ON p.id = cp.custom_price_id
          JOIN medicine_units u ON u.id = p.unit_id JOIN medicines m ON m.id = p.medicine_id
        WHERE cp.id = medicine_custom_price_customers.id
      ), 0)
      WHERE margin_pct IS NULL OR margin_pct = 0;

    `);
    if (canBackfillTransactionCost) {
      db.exec(`
        UPDATE transaction_items
        SET profit_amount = subtotal - CASE
          WHEN pricing_mode = 'legacy' THEN qty * COALESCE(purchase_price, 0)
          ELSE qty * MAX(1, COALESCE(custom_quantity, 1)) *
            (MAX(1, COALESCE(unit_multiplier, 1)) * COALESCE(purchase_price, 0) + COALESCE(bhp_amount, 0))
        END,
        margin_pct = CASE
          WHEN (CASE
            WHEN pricing_mode = 'legacy' THEN qty * COALESCE(purchase_price, 0)
            ELSE qty * MAX(1, COALESCE(custom_quantity, 1)) *
              (MAX(1, COALESCE(unit_multiplier, 1)) * COALESCE(purchase_price, 0) + COALESCE(bhp_amount, 0))
          END) > 0
          THEN ((subtotal - CASE
            WHEN pricing_mode = 'legacy' THEN qty * COALESCE(purchase_price, 0)
            ELSE qty * MAX(1, COALESCE(custom_quantity, 1)) *
              (MAX(1, COALESCE(unit_multiplier, 1)) * COALESCE(purchase_price, 0) + COALESCE(bhp_amount, 0))
          END) /
          (CASE
            WHEN pricing_mode = 'legacy' THEN qty * COALESCE(purchase_price, 0)
            ELSE qty * MAX(1, COALESCE(custom_quantity, 1)) *
              (MAX(1, COALESCE(unit_multiplier, 1)) * COALESCE(purchase_price, 0) + COALESCE(bhp_amount, 0))
          END)) * 100
          ELSE 0
        END
        WHERE profit_amount IS NULL OR profit_amount = 0;
      `);
    }
  })();
}

export function applyMigrations(db: Database.Database): void {
  const tableColumns = (table: string): string[] =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name);
  let version = db.pragma('user_version', { simple: true }) as number;
  const initialVersion = version;
  const migrate = db.transaction(() => {
    for (let i = version; i < MIGRATIONS.length; i++) {
      const stmt = MIGRATIONS[i].sql;
      const addCol = stmt.match(/ADD COLUMN\s+(\w+)/i)?.[1];
      const targetTable = stmt.match(/ALTER TABLE\s+(\w+)/i)?.[1];
      const dependency = targetTable ?? stmt.match(/CREATE\s+(?:UNIQUE\s+)?INDEX\b[\s\S]*?\bON\s+(\w+)/i)?.[1] ?? stmt.match(/CREATE\s+TRIGGER\b[\s\S]*?\bON\s+(\w+)/i)?.[1];
      if (dependency && !tableExists(db, dependency)) { version = i + 1; continue; }
      const indexName = stmt.match(/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+(\w+)/i)?.[1];
      const requiredIndexColumns: Record<string, string[]> = {
        idx_transactions_customer_date: ['customer_id', 'date', 'id'],
        idx_transactions_doctor_date: ['doctor_id', 'date', 'id'],
        idx_transaction_items_medicine: ['medicine_id', 'transaction_id'],
      };
      if (indexName && requiredIndexColumns[indexName]?.some(column => !tableColumns(String(dependency)).includes(column))) {
        version = i + 1;
        continue;
      }
      if (!addCol || !targetTable || !tableColumns(targetTable).includes(addCol)) {
        db.exec(stmt);
        console.log(`[migrate] applied migration ${i + 1}`);
      }
      version = i + 1;
    }
    db.pragma(`user_version = ${Math.max(version, MIGRATIONS.length)}`);
  });
  migrate.immediate();
  migrateLegacyUnits(db);
  migratePrimaryUnitCustomerPrices(db);
  if (initialVersion < 38) migrateLegacyCustomPrices(db);
  normalizePrimaryUnitRows(db);
  normalizeUnitPurchasePrices(db);
  if (initialVersion < MIGRATIONS.length) backfillMarginPricing(db);
}

type UnitInput = {
  id?: string;
  unit?: string;
  multiplierToBase?: number;
  multiplier_to_base?: number;
  sortOrder?: number;
  sort_order?: number;
  pricePerBase?: number;
  price_per_base?: number;
  purchasePricePerBase?: number;
  purchase_price_per_base?: number;
  sellingPrice?: number;
  selling_price?: number;
  marginPct?: number;
  margin_pct?: number;
  bhpAmount?: number;
  bhp_amount?: number;
  inheritParent?: boolean;
  inherit_parent?: boolean | number;
  isPrimary?: boolean;
  is_primary?: boolean;
  customerPrices?: Array<{ customerId?: string; customer_id?: string; price?: number; pricePerBase?: number; sellingPrice?: number; selling_price?: number; marginPct?: number; margin_pct?: number; bhpAmount?: number; bhp_amount?: number; inheritParent?: boolean; inherit_parent?: boolean | number }>;
};

type CustomPriceCustomerInput = {
  id?: string;
  customerId?: string;
  customer_id?: string;
  price?: number;
  totalPrice?: number;
  total_price?: number;
  marginPct?: number;
  margin_pct?: number;
  bhpAmount?: number;
  bhp_amount?: number;
  inheritParent?: boolean;
  inherit_parent?: boolean | number;
};

type CustomPriceInput = {
  id?: string;
  unitId?: string;
  unit_id?: string;
  unitName?: string;
  unit_name?: string;
  quantity?: number;
  totalPrice?: number;
  total_price?: number;
  sortOrder?: number;
  sort_order?: number;
  isActive?: boolean;
  is_active?: boolean;
  marginPct?: number;
  margin_pct?: number;
  bhpAmount?: number;
  bhp_amount?: number;
  customerPrices?: CustomPriceCustomerInput[];
};

type SellingProfile = { price: number; marginPct: number; bhpAmount: number };
type MedicineDetailCache = {
  medicines: Map<string, Record<string, unknown>>;
  units: Map<string, Record<string, unknown>[]>;
  unitPrices: Map<string, Record<string, unknown>[]>;
  customPrices: Map<string, Record<string, unknown>[]>;
  customCustomers: Map<string, Record<string, unknown>[]>;
  normalPrices: Map<string, Record<string, unknown>[]>;
};

function groupByMedicine(rows: Record<string, unknown>[], key = 'medicine_id'): Map<string, Record<string, unknown>[]> {
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    const id = String(row[key] ?? '');
    const group = groups.get(id) ?? [];
    group.push(row);
    groups.set(id, group);
  }
  return groups;
}

function loadMedicineDetails(db: Database.Database, rows: Record<string, unknown>[], onlyRows = false): MedicineDetailCache {
  const ids = rows.map(row => String(row.id));
  const medicineFilter = (column = 'medicine_id') => onlyRows
    ? `WHERE ${column} IN (${ids.map(() => '?').join(',') || 'NULL'})`
    : '';
  return {
    medicines: new Map(rows.map(row => [String(row.id), row])),
    units: groupByMedicine(db.prepare(`SELECT * FROM medicine_units ${medicineFilter()} ORDER BY medicine_id,sort_order`).all(...(onlyRows ? ids : [])) as Record<string, unknown>[]),
    unitPrices: groupByMedicine(db.prepare(`SELECT p.id,p.medicine_id,p.medicine_unit_id,p.customer_id,p.selling_price,p.price_per_base,
      u.multiplier_to_base AS unit_multiplier,p.margin_pct,p.bhp_amount,p.inherit_parent,c.name AS customer_name,c.member_no AS customer_member_no
      FROM medicine_unit_customer_prices p JOIN medicine_units u ON u.id=p.medicine_unit_id AND u.medicine_id=p.medicine_id
      JOIN customers c ON c.id=p.customer_id AND c.status='Aktif' ${medicineFilter('p.medicine_id')} ORDER BY c.name`).all(...(onlyRows ? ids : [])) as Record<string, unknown>[]),
    customPrices: groupByMedicine(db.prepare(`SELECT p.*,u.unit AS unit_name FROM medicine_custom_prices p JOIN medicine_units u ON u.id=p.unit_id
      WHERE p.is_active=1 ${onlyRows ? `AND p.medicine_id IN (${ids.map(() => '?').join(',') || 'NULL'})` : ''} ORDER BY p.medicine_id,p.sort_order,p.quantity,p.id`).all(...(onlyRows ? ids : [])) as Record<string, unknown>[]),
    customCustomers: groupByMedicine(db.prepare(`SELECT c.id AS customer_id,c.name,c.member_no,p.id,p.custom_price_id,p.total_price,p.margin_pct,p.bhp_amount,p.inherit_parent,
      cp.medicine_id FROM medicine_custom_price_customers p JOIN medicine_custom_prices cp ON cp.id=p.custom_price_id
      JOIN customers c ON c.id=p.customer_id AND c.status='Aktif' ${medicineFilter('cp.medicine_id')} ORDER BY c.name`).all(...(onlyRows ? ids : [])) as Record<string, unknown>[]),
    normalPrices: groupByMedicine(db.prepare(`SELECT p.id,p.medicine_id,p.customer_id,p.price,p.margin_pct,p.bhp_amount,u.id AS unit_id,u.unit AS unit_name
      FROM medicine_customer_prices p JOIN medicine_units u ON u.medicine_id=p.medicine_id AND u.is_primary=1 ${medicineFilter('p.medicine_id')} ORDER BY p.id`).all(...(onlyRows ? ids : [])) as Record<string, unknown>[]),
  };
}

const numberValue = (row: Record<string, unknown>, key: string): number => Number(row[key] ?? 0) || 0;

function booleanValue(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 1 || value === '1' || value === 'true';
}

function medicineSellingProfile(row: Record<string, unknown>): SellingProfile {
  return {
    price: numberValue(row, 'price'),
    marginPct: numberValue(row, 'margin_pct'),
    bhpAmount: numberValue(row, 'bhp_amount'),
  };
}

function unitSellingProfile(row: Record<string, unknown>): SellingProfile {
  return {
    price: numberValue(row, 'selling_price'),
    marginPct: numberValue(row, 'margin_pct'),
    bhpAmount: numberValue(row, 'bhp_amount'),
  };
}

function normalCustomerProfile(row: Record<string, unknown>): SellingProfile {
  return {
    price: numberValue(row, 'price'),
    marginPct: numberValue(row, 'margin_pct'),
    bhpAmount: numberValue(row, 'bhp_amount'),
  };
}

function customSellingProfile(row: Record<string, unknown>): SellingProfile {
  return {
    price: numberValue(row, 'total_price'),
    marginPct: numberValue(row, 'margin_pct'),
    bhpAmount: numberValue(row, 'bhp_amount'),
  };
}

function effectiveCustomerProfile(row: Record<string, unknown>, parent: SellingProfile, local: SellingProfile): SellingProfile {
  return Number(row.inherit_parent) === 1 ? parent : local;
}

function medicineUnits(db: Database.Database, medicineId: string, cache?: MedicineDetailCache): Record<string, unknown>[] {
  const rows = cache ? cache.units.get(medicineId) ?? [] : db.prepare('SELECT * FROM medicine_units WHERE medicine_id = ? ORDER BY sort_order').all(medicineId) as Record<string, unknown>[];
  const medicine = cache ? cache.medicines.get(medicineId) : db.prepare('SELECT price, margin_pct, bhp_amount FROM medicines WHERE id = ?').get(medicineId) as Record<string, unknown> | undefined;
  const medicineProfile = medicineSellingProfile(medicine || {});
  const unitProfiles = new Map(rows.map(row => [String(row.id), unitSellingProfile(row)]));
  const primary = rows.find(row => Number(row.is_primary) === 1) || rows[0];
  const prices = cache ? cache.unitPrices.get(medicineId) ?? [] : db.prepare(`
    SELECT p.id, p.medicine_id, p.medicine_unit_id, p.customer_id,
      p.selling_price,
      p.price_per_base, u.multiplier_to_base AS unit_multiplier,
      p.margin_pct, p.bhp_amount, p.inherit_parent,
      c.name AS customer_name, c.member_no AS customer_member_no
    FROM medicine_unit_customer_prices p
    JOIN medicine_units u ON u.id = p.medicine_unit_id AND u.medicine_id = p.medicine_id
    JOIN customers c ON c.id = p.customer_id AND c.status = 'Aktif'
    WHERE p.medicine_id = ?
    ORDER BY c.name
  `).all(medicineId) as Record<string, unknown>[];
  return rows.map(row => ({
    ...toTS(row),
    customerPrices: prices
      .filter(price => price.medicine_unit_id === row.id)
      .map(price => {
        const parent = primary && String(row.id) === String(primary.id)
          ? medicineProfile
          : unitProfiles.get(String(row.id)) || unitSellingProfile(row);
        const effective = primary && String(row.id) === String(primary.id)
          ? unitSellingProfile({ ...price, multiplier_to_base: price.unit_multiplier })
          : effectiveCustomerProfile(price, parent, {
              ...unitSellingProfile({ ...price, multiplier_to_base: price.unit_multiplier }),
            });
        return toTS({
          id: price.id,
          medicine_id: price.medicine_id,
          unit_id: price.medicine_unit_id,
          customer_id: price.customer_id,
          price: effective.price,
          selling_price: effective.price,
          margin_pct: effective.marginPct,
          bhp_amount: effective.bhpAmount,
          inherit_parent: primary && String(row.id) === String(primary.id) ? 0 : price.inherit_parent,
          customer_name: price.customer_name,
          customer_member_no: price.customer_member_no,
        });
      }),
  }));
}

function medicineCustomPrices(db: Database.Database, medicineId: string, cache?: MedicineDetailCache): Record<string, unknown>[] {
  const rows = cache ? cache.customPrices.get(medicineId) ?? [] : db.prepare(`
    SELECT p.*, u.unit AS unit_name
    FROM medicine_custom_prices p
    JOIN medicine_units u ON u.id = p.unit_id
    WHERE p.medicine_id = ? AND p.is_active = 1
    ORDER BY p.sort_order, p.quantity, p.id
  `).all(medicineId) as Record<string, unknown>[];
  const customers = cache ? cache.customCustomers.get(medicineId) ?? [] : db.prepare(`
    SELECT c.id AS customer_id, c.name, c.member_no, p.id, p.custom_price_id, p.total_price, p.margin_pct, p.bhp_amount, p.inherit_parent
    FROM medicine_custom_price_customers p
    JOIN customers c ON c.id = p.customer_id
    WHERE p.custom_price_id IN (SELECT id FROM medicine_custom_prices WHERE medicine_id = ?)
      AND c.status = 'Aktif'
    ORDER BY c.name
  `).all(medicineId) as Record<string, unknown>[];
  return rows.map(row => ({
    ...toTS(row),
    customerPrices: customers
      .filter(price => price.custom_price_id === row.id)
      .map(price => {
        const effective = effectiveCustomerProfile(price, customSellingProfile(row), customSellingProfile(price));
        return toTS({
          id: price.id,
          custom_price_id: price.custom_price_id,
          customer_id: price.customer_id,
          price: effective.price,
          margin_pct: effective.marginPct,
          bhp_amount: effective.bhpAmount,
          inherit_parent: price.inherit_parent,
          customer_name: price.name,
          customer_member_no: price.member_no,
        });
      }),
  }));
}

function medicineNormalCustomerPrices(db: Database.Database, medicineId: string, cache?: MedicineDetailCache): Record<string, unknown>[] {
  return (cache ? cache.normalPrices.get(medicineId) ?? [] : db.prepare(`
    SELECT p.id, p.medicine_id, p.customer_id, p.price, p.margin_pct, p.bhp_amount,
      u.id AS unit_id, u.unit AS unit_name
    FROM medicine_customer_prices p
    JOIN medicine_units u ON u.medicine_id = p.medicine_id AND u.is_primary = 1
    WHERE p.medicine_id = ?
    ORDER BY p.id
  `).all(medicineId) as Record<string, unknown>[]).map(row => {
    const effective = normalCustomerProfile(row);
    return toTS({
      id: row.id,
      medicine_id: row.medicine_id,
      customer_id: row.customer_id,
      price: effective.price,
      margin_pct: effective.marginPct,
      bhp_amount: effective.bhpAmount,
      inherit_parent: 0,
      unit_id: row.unit_id,
      unit_name: row.unit_name,
    });
  });
}

function medicineResponse(db: Database.Database, row: Record<string, unknown>, cache?: MedicineDetailCache): Record<string, unknown> {
  const id = String(row.id);
  return { ...toTS(row), units: medicineUnits(db, id, cache), normalCustomerPrices: medicineNormalCustomerPrices(db, id, cache), customPrices: medicineCustomPrices(db, id, cache) };
}

function normaliseUnits(rawUnits: unknown, medicine: Record<string, unknown>): UnitInput[] {
  const normalizeOrder = (rows: UnitInput[]): UnitInput[] => {
    if (!rows.length) return rows;
    const primaryIndex = Math.max(0, rows.findIndex(unit => Boolean(unit.isPrimary ?? unit.is_primary)));
    const ordered = [rows[primaryIndex], ...rows.filter((_, index) => index !== primaryIndex)];
    return ordered.map((unit, index) => ({ ...unit, sortOrder: index, isPrimary: index === 0 }));
  };

  if (!Array.isArray(rawUnits) || rawUnits.length === 0) {
    const multiplier = legacyMultiplier({ unit: String(medicine.unit ?? 'Pcs'), unitMultiplier: Number(medicine.unitMultiplier ?? 1) });
    const base = {
      unit: String(medicine.unit ?? 'Pcs'), multiplierToBase: multiplier, sortOrder: 0,
      pricePerBase: Number(medicine.price ?? 0),
      purchasePricePerBase: Number(medicine.purchasePrice ?? 0) / multiplier,
      sellingPrice: Number(medicine.price ?? 0),
      marginPct: Number(medicine.marginPct ?? 0),
      isPrimary: multiplier === 1,
    };
    if (multiplier > 1 && base.unit !== 'Pcs') {
       return normalizeOrder([{ ...base, unit: 'Pcs', multiplierToBase: 1, purchasePricePerBase: Number(medicine.purchasePrice ?? 0) / multiplier, sellingPrice: 0, isPrimary: false }, { ...base, sortOrder: 1, isPrimary: true }]);
    }
    return normalizeOrder([base]);
  }
  const configuredUnits = (rawUnits as UnitInput[]).map((unit, index) => {
    const unitName = String(unit.unit ?? '').trim();
    const multiplier = unitName === 'Lusin'
      ? 12
      : Number(unit.multiplierToBase ?? unit.multiplier_to_base ?? (index === 0 ? 1 : 1));
    const purchasePriceInput = unit.purchasePricePerBase ?? unit.purchase_price_per_base;
    const sellingPriceInput = unit.sellingPrice ?? unit.selling_price;
    const marginInput = unit.marginPct ?? unit.margin_pct;
    const bhpInput = unit.bhpAmount ?? unit.bhp_amount;
    return {
      ...unit,
      unit: unitName,
      multiplierToBase: multiplier,
      sortOrder: index,
      pricePerBase: Number(unit.pricePerBase ?? unit.price_per_base ?? 0),
      purchasePricePerBase: purchasePriceInput === undefined ? undefined : Number(purchasePriceInput),
      sellingPrice: sellingPriceInput === undefined ? undefined : Number(sellingPriceInput),
      marginPct: marginInput === undefined ? undefined : Number(marginInput),
      bhpAmount: bhpInput === undefined ? undefined : Number(bhpInput),
      isPrimary: Boolean(unit.isPrimary ?? unit.is_primary ?? index === 0),
    };
  });
  return normalizeOrder(configuredUnits).map((unit, index) => ({
    ...unit,
    purchasePricePerBase: unit.purchasePricePerBase ?? (index === 0
      ? Number(medicine.purchasePrice ?? 0) / Math.max(1, Number(unit.multiplierToBase) || 1)
      : 0),
    sellingPrice: unit.sellingPrice ?? (index === 0
      ? Number(medicine.price ?? 0)
      : 0),
    // Explicit unit rows are independent selling profiles. Only the
    // legacy no-units branch above may derive values from the medicine row.
    marginPct: unit.marginPct ?? 0,
    bhpAmount: unit.bhpAmount ?? 0,
  }));
}

function saveMedicineUnits(db: Database.Database, medicineId: string, rawUnits: unknown, medicine: Record<string, unknown>): void {
  const units = normaliseUnits(rawUnits, medicine);
  const existingUnits = db.prepare('SELECT id, unit FROM medicine_units WHERE medicine_id = ?').all(medicineId) as { id: string; unit: string }[];
  const existingCustomerInheritance = new Map<string, boolean>(
    (db.prepare('SELECT medicine_unit_id, customer_id, inherit_parent FROM medicine_unit_customer_prices WHERE medicine_id = ?').all(medicineId) as Array<{ medicine_unit_id: string; customer_id: string; inherit_parent?: number }>)
      .map(row => [`${row.medicine_unit_id}|${row.customer_id}`, Number(row.inherit_parent) === 1]),
  );
  const existingIds = new Set(existingUnits.map(unit => unit.id));
  const existingIdsByName = new Map(existingUnits.map(unit => [unit.unit.trim().toLowerCase(), unit.id]));
  const validationError = validateUnitDefinitions(units.map(unit => ({
    unit: unit.unit ?? '', multiplierToBase: unit.multiplierToBase ?? 1,
    sortOrder: unit.sortOrder ?? 0,
    isPrimary: unit.isPrimary,
  })));
  if (validationError) throw new Error(validationError);

  for (const existing of existingUnits) {
    const used = (db.prepare(`SELECT
      (SELECT COUNT(*) FROM transaction_items WHERE medicine_id=? AND (unit_id=? OR (unit_id IS NULL AND lower(unit)=lower(?)))) +
      (SELECT COUNT(*) FROM stock_history WHERE medicine_id=? AND (input_unit_id=? OR (input_unit_id IS NULL AND lower(input_unit)=lower(?)))) AS count`)
      .get(medicineId, existing.id, existing.unit, medicineId, existing.id, existing.unit) as { count: number }).count > 0;
    if (!used) continue;
    const replacement = units.find(unit => unit.id === existing.id || String(unit.unit ?? '').trim().toLowerCase() === existing.unit.trim().toLowerCase());
    if (!replacement || String(replacement.unit ?? '').trim() !== existing.unit || Number(replacement.multiplierToBase ?? replacement.multiplier_to_base ?? 1) !== Number((db.prepare('SELECT multiplier_to_base FROM medicine_units WHERE id=?').get(existing.id) as { multiplier_to_base: number }).multiplier_to_base)) {
      throw Object.assign(new Error(`Konversi satuan ${existing.unit} sudah dipakai dan tidak dapat diubah atau dihapus; tambahkan satuan baru`), { statusCode: 409, code: 'UNIT_CONVERSION_LOCKED' });
    }
  }

  db.prepare('DELETE FROM medicine_unit_customer_prices WHERE medicine_id = ?').run(medicineId);
  db.prepare('DELETE FROM medicine_units WHERE medicine_id = ?').run(medicineId);

  const insertUnit = db.prepare(`INSERT INTO medicine_units
    (id, medicine_id, unit, multiplier_to_base, sort_order, price_per_base, purchase_price_per_base, selling_price, margin_pct, bhp_amount, is_primary)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertCustomerPrice = db.prepare(`INSERT INTO medicine_unit_customer_prices
    (id, medicine_id, medicine_unit_id, customer_id, price_per_base, selling_price, margin_pct, bhp_amount, inherit_parent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const primary = units[0];
  const medicinePurchasePrice = Number(medicine['purchasePrice'] ?? medicine['purchase_price'] ?? 0);
  const primaryMultiplier = Math.max(1, Number(primary?.multiplierToBase) || 1);
  const purchasePricePerBase = Math.max(0, medicinePurchasePrice) / primaryMultiplier;
  for (const [index, unit] of units.entries()) {
    const requestedId = String(unit.id ?? '').trim();
    const unitNameKey = String(unit.unit ?? '').trim().toLowerCase();
    const id = existingIds.has(requestedId) ? requestedId : existingIdsByName.get(unitNameKey) || requestedId || randomUUID();
    const multiplier = Math.max(1, Number(unit.multiplierToBase) || 1);
    const sellingPrice = unit.sellingPrice === undefined
      ? (unit === primary ? Number(medicine['price'] ?? 0) : 0)
      : Number(unit.sellingPrice || 0);
    const pricePerBase = unit.pricePerBase === undefined
      ? (unit === primary ? sellingPrice / multiplier : 0)
      : Number(unit.pricePerBase || 0);
    const marginPct = Number(unit.marginPct ?? 0);
    const bhpAmount = Number(unit.bhpAmount ?? 0);
    if (!Number.isFinite(marginPct) || marginPct < 0) throw new Error('Margin harga normal harus >= 0');
    if (!Number.isFinite(bhpAmount) || bhpAmount < 0) throw new Error('BHP harga normal harus >= 0');
    insertUnit.run(id, medicineId, unit.unit, multiplier, index, pricePerBase, purchasePricePerBase, sellingPrice, marginPct, bhpAmount, unit === primary ? 1 : 0);
    const seenCustomers = new Set<string>();
    for (const customerPrice of unit.customerPrices ?? []) {
      const customerId = customerPrice.customerId ?? customerPrice.customer_id;
      const configuredSellingPrice = customerPrice.sellingPrice ?? customerPrice.selling_price;
      const oldPricePerBase = customerPrice.pricePerBase;
      const rawPrice = configuredSellingPrice === undefined
        ? Number(customerPrice.price)
        : Number(configuredSellingPrice);
      const price = oldPricePerBase !== undefined && configuredSellingPrice === undefined
        ? Number(oldPricePerBase) * multiplier
        : rawPrice;
      if (!customerId) continue;
      if (seenCustomers.has(customerId)) throw new Error('Harga customer untuk item dan satuan ini tidak boleh duplikat');
      seenCustomers.add(customerId);
      if (!db.prepare("SELECT id FROM customers WHERE id = ? AND status = 'Aktif'").get(customerId)) {
        throw new Error('Customer aktif tidak ditemukan');
      }
      const customerMargin = Number(customerPrice.marginPct ?? customerPrice.margin_pct ?? 0);
      if (!Number.isFinite(customerMargin) || customerMargin < 0) throw new Error('Margin harga customer harus >= 0');
      const customerBhp = Number(customerPrice.bhpAmount ?? customerPrice.bhp_amount ?? 0);
      if (!Number.isFinite(customerBhp) || customerBhp < 0) throw new Error('BHP harga customer harus >= 0');
      const rawInheritance = customerPrice.inheritParent ?? customerPrice.inherit_parent;
      const isPrimary = unit === primary;
      const requestedInheritance = booleanValue(rawInheritance, isPrimary ? false : (existingCustomerInheritance.get(`${id}|${customerId}`) ?? true));
      const parentProfile = unit === primary
        ? {
            price: Number(medicine['price'] ?? 0),
            marginPct: Number(medicine['marginPct'] ?? medicine['margin_pct'] ?? 0),
            bhpAmount: Number(medicine['bhpAmount'] ?? medicine['bhp_amount'] ?? 0),
          }
        : { price: sellingPrice, marginPct, bhpAmount };
      const effective = requestedInheritance ? parentProfile : { price, marginPct: customerMargin, bhpAmount: customerBhp };
      if (!requestedInheritance && (!Number.isFinite(price) || price <= 0)) continue;
      if (!Number.isFinite(effective.price) || effective.price <= 0) continue;
      insertCustomerPrice.run(randomUUID(), medicineId, id, customerId, effective.price / multiplier, effective.price, effective.marginPct, effective.bhpAmount, isPrimary ? 0 : (requestedInheritance ? 1 : 0));
      if (isPrimary) {
        db.prepare(`INSERT INTO medicine_customer_prices (id, medicine_id, customer_id, price, margin_pct, bhp_amount, inherit_parent)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(medicine_id, customer_id) DO UPDATE SET price = excluded.price, margin_pct = excluded.margin_pct, bhp_amount = excluded.bhp_amount, inherit_parent = excluded.inherit_parent`)
          .run(randomUUID(), medicineId, customerId, effective.price, effective.marginPct, effective.bhpAmount, 0);
      }
    }
  }
  db.prepare(`UPDATE medicines SET unit = ?, unit_multiplier = ?, price = ?, purchase_price = ?, updated_at = ? WHERE id = ?`)
    .run(primary.unit, primary.multiplierToBase, medicine['price'] ?? 0, medicinePurchasePrice, new Date().toISOString(), medicineId);
}

function saveNormalCustomerPrices(db: Database.Database, medicineId: string, rawPrices: unknown): void {
  if (!Array.isArray(rawPrices)) return;
  const parent = db.prepare('SELECT price, margin_pct, bhp_amount FROM medicines WHERE id = ?').get(medicineId) as Record<string, unknown> | undefined;
  db.prepare('DELETE FROM medicine_customer_prices WHERE medicine_id = ?').run(medicineId);
  db.prepare(`DELETE FROM medicine_unit_customer_prices
    WHERE medicine_id = ?
      AND medicine_unit_id IN (SELECT id FROM medicine_units WHERE medicine_id = ? AND is_primary = 1)`).run(medicineId, medicineId);
  const insert = db.prepare(`INSERT INTO medicine_customer_prices (id, medicine_id, customer_id, price, margin_pct, bhp_amount, inherit_parent) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const seen = new Set<string>();
  for (const raw of rawPrices as Record<string, unknown>[]) {
    const customerId = String(raw.customerId ?? raw.customer_id ?? '');
    const price = Number(raw.price ?? raw.totalPrice ?? raw.total_price ?? 0);
    const marginPct = Number(raw.marginPct ?? raw.margin_pct ?? 0);
    const bhpAmount = Number(raw.bhpAmount ?? raw.bhp_amount ?? 0);
    if (!customerId) continue;
    if (!Number.isFinite(marginPct) || marginPct < 0) throw new Error('Margin harga customer harus >= 0');
    if (!Number.isFinite(bhpAmount) || bhpAmount < 0) throw new Error('BHP harga customer harus >= 0');
    if (seen.has(customerId)) throw new Error('Harga customer normal tidak boleh duplikat');
    if (!db.prepare("SELECT id FROM customers WHERE id = ? AND status = 'Aktif'").get(customerId)) throw new Error('Customer aktif tidak ditemukan');
    seen.add(customerId);
    const rawInheritance = raw.inheritParent ?? raw.inherit_parent;
    const requestedInheritance = booleanValue(rawInheritance, false);
    const effective = requestedInheritance
      ? medicineSellingProfile(parent || {})
      : { price, marginPct, bhpAmount };
    if (!requestedInheritance && (!Number.isFinite(price) || price <= 0)) continue;
    if (!Number.isFinite(effective.price) || effective.price <= 0) continue;
    insert.run(randomUUID(), medicineId, customerId, effective.price, effective.marginPct, effective.bhpAmount, 0);
  }
}

function saveCustomPrices(db: Database.Database, medicineId: string, rawPrices: unknown, inheritedCustomerFlags?: Map<string, boolean>): void {
  if (!Array.isArray(rawPrices)) return;
  const units = db.prepare('SELECT id, unit FROM medicine_units WHERE medicine_id = ?').all(medicineId) as { id: string; unit: string }[];
  const unitIds = new Map(units.map(unit => [unit.id, unit.id]));
  const unitNames = new Map(units.map(unit => [unit.unit.trim().toLowerCase(), unit.id]));
  const existingCustomerInheritance = inheritedCustomerFlags || new Map<string, boolean>(
    (db.prepare(`SELECT p.custom_price_id, p.customer_id, p.inherit_parent
      FROM medicine_custom_price_customers p
      JOIN medicine_custom_prices cp ON cp.id = p.custom_price_id
      WHERE cp.medicine_id = ?`).all(medicineId) as Array<{ custom_price_id: string; customer_id: string; inherit_parent?: number }>)
      .map(row => [`${row.custom_price_id}|${row.customer_id}`, Number(row.inherit_parent) === 1]),
  );
  db.prepare('DELETE FROM medicine_custom_price_customers WHERE custom_price_id IN (SELECT id FROM medicine_custom_prices WHERE medicine_id = ?)').run(medicineId);
  db.prepare('DELETE FROM medicine_custom_prices WHERE medicine_id = ?').run(medicineId);
  const insertPrice = db.prepare(`INSERT INTO medicine_custom_prices
    (id, medicine_id, unit_id, quantity, total_price, margin_pct, bhp_amount, sort_order, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertCustomer = db.prepare(`INSERT INTO medicine_custom_price_customers
    (id, custom_price_id, customer_id, total_price, margin_pct, bhp_amount, inherit_parent) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const seen = new Set<string>();
  for (const [index, raw] of (rawPrices as CustomPriceInput[]).entries()) {
    const rawUnitId = String(raw.unitId ?? raw.unit_id ?? '').trim();
    const rawUnitName = String(raw.unitName ?? raw.unit_name ?? '').trim().toLowerCase();
    const unitId = unitIds.get(rawUnitId) || unitNames.get(rawUnitName) || unitNames.get(rawUnitId.toLowerCase());
    const quantity = Number(raw.quantity ?? 0);
    const totalPrice = Number(raw.totalPrice ?? raw.total_price ?? 0);
    const marginPct = Number(raw.marginPct ?? raw.margin_pct ?? 0);
    const bhpAmount = Number(raw.bhpAmount ?? raw.bhp_amount ?? 0);
    if (!unitId) throw new Error('Satuan custom price bukan milik item');
    if (!Number.isInteger(quantity) || quantity <= 0) throw new Error('Jumlah custom price harus bilangan bulat lebih dari 0');
    if (!Number.isFinite(totalPrice) || totalPrice <= 0) throw new Error('Harga custom harus lebih dari 0');
    if (!Number.isFinite(marginPct) || marginPct < 0) throw new Error('Margin harga custom harus >= 0');
    if (!Number.isFinite(bhpAmount) || bhpAmount < 0) throw new Error('BHP harga custom harus >= 0');
    const duplicateKey = `${unitId}|${quantity}`;
    if (seen.has(duplicateKey)) throw new Error('Kombinasi jumlah dan satuan custom tidak boleh duplikat');
    seen.add(duplicateKey);
    const id = String(raw.id || randomUUID());
    const isActive = raw.isActive === false || raw.is_active === false ? 0 : 1;
    insertPrice.run(id, medicineId, unitId, quantity, totalPrice, marginPct, bhpAmount, Number(raw.sortOrder ?? raw.sort_order ?? index), isActive);
    const customerSeen = new Set<string>();
    for (const customerPrice of raw.customerPrices ?? []) {
      const customerId = String(customerPrice.customerId ?? customerPrice.customer_id ?? '');
      const customerTotal = Number(customerPrice.price ?? customerPrice.totalPrice ?? customerPrice.total_price ?? 0);
      const customerMargin = Number(customerPrice.marginPct ?? customerPrice.margin_pct ?? 0);
      const customerBhp = Number(customerPrice.bhpAmount ?? customerPrice.bhp_amount ?? 0);
      if (!customerId) continue;
      if (!Number.isFinite(customerMargin) || customerMargin < 0) throw new Error('Margin harga customer custom harus >= 0');
      if (!Number.isFinite(customerBhp) || customerBhp < 0) throw new Error('BHP harga customer custom harus >= 0');
      if (customerSeen.has(customerId)) throw new Error('Harga customer custom tidak boleh duplikat');
      if (!db.prepare("SELECT id FROM customers WHERE id = ? AND status = 'Aktif'").get(customerId)) throw new Error('Customer aktif tidak ditemukan');
      customerSeen.add(customerId);
      const rawInheritance = customerPrice.inheritParent ?? customerPrice.inherit_parent;
      const inheritParent = booleanValue(rawInheritance, existingCustomerInheritance.get(`${id}|${customerId}`) ?? true);
      const parentProfile = { price: totalPrice, marginPct, bhpAmount };
      const effective = inheritParent ? parentProfile : { price: customerTotal, marginPct: customerMargin, bhpAmount: customerBhp };
      if (!inheritParent && (!Number.isFinite(customerTotal) || customerTotal <= 0)) continue;
      if (!Number.isFinite(effective.price) || effective.price <= 0) continue;
      insertCustomer.run(String(customerPrice.id || randomUUID()), id, customerId, effective.price, effective.marginPct, effective.bhpAmount, inheritParent ? 1 : 0);
    }
  }
}

function uniformCustomerPriceTemplate(rows: Record<string, unknown>[], keys: string[]): Record<string, unknown> | undefined {
  if (!rows.length) return undefined;
  const first = rows[0];
  return rows.every(row => keys.every(key => numberValue(row, key) === numberValue(first, key))) ? first : undefined;
}

/** Copy only already-configured, uniform customer prices to a newly-created customer. */
type CustomerPriceSyncSummary = {
  customersProcessed: number;
  normalInserted: number;
  unitInserted: number;
  customInserted: number;
  totalInserted: number;
};

function emptyCustomerPriceSyncSummary(): CustomerPriceSyncSummary {
  return { customersProcessed: 0, normalInserted: 0, unitInserted: 0, customInserted: 0, totalInserted: 0 };
}

function addCustomerPriceSyncSummary(target: CustomerPriceSyncSummary, source: CustomerPriceSyncSummary): void {
  target.customersProcessed += source.customersProcessed;
  target.normalInserted += source.normalInserted;
  target.unitInserted += source.unitInserted;
  target.customInserted += source.customInserted;
  target.totalInserted += source.totalInserted;
}

function syncCustomerPricesForNewCustomer(db: Database.Database, customerId: string): CustomerPriceSyncSummary {
  const summary = emptyCustomerPriceSyncSummary();
  summary.customersProcessed = 1;
  const medicines = db.prepare('SELECT id FROM medicines ORDER BY id').all() as Array<{ id: string }>;
  const normalRows = db.prepare(`INSERT OR IGNORE INTO medicine_customer_prices
    (id, medicine_id, customer_id, price, margin_pct, bhp_amount, inherit_parent)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const unitRows = db.prepare(`INSERT OR IGNORE INTO medicine_unit_customer_prices
    (id, medicine_id, medicine_unit_id, customer_id, price_per_base, selling_price, margin_pct, bhp_amount, inherit_parent)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const customRows = db.prepare(`INSERT OR IGNORE INTO medicine_custom_price_customers
    (id, custom_price_id, customer_id, total_price, margin_pct, bhp_amount, inherit_parent)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  for (const medicine of medicines) {
    const normalTemplate = uniformCustomerPriceTemplate(
      db.prepare(`SELECT price, margin_pct, bhp_amount, inherit_parent
        FROM medicine_customer_prices WHERE medicine_id = ? ORDER BY id`).all(medicine.id) as Record<string, unknown>[],
      ['price', 'margin_pct', 'bhp_amount', 'inherit_parent'],
    );
    if (normalTemplate) {
      const result = normalRows.run(randomUUID(), medicine.id, customerId, numberValue(normalTemplate, 'price'), numberValue(normalTemplate, 'margin_pct'), numberValue(normalTemplate, 'bhp_amount'), numberValue(normalTemplate, 'inherit_parent'));
      summary.normalInserted += result.changes;
      summary.totalInserted += result.changes;
    }

    const units = db.prepare('SELECT id FROM medicine_units WHERE medicine_id = ? AND is_primary = 0 ORDER BY sort_order').all(medicine.id) as Array<{ id: string }>;
    for (const unit of units) {
      const unitTemplate = uniformCustomerPriceTemplate(
        db.prepare(`SELECT price_per_base, selling_price, margin_pct, bhp_amount, inherit_parent
          FROM medicine_unit_customer_prices WHERE medicine_unit_id = ? ORDER BY id`).all(unit.id) as Record<string, unknown>[],
        ['price_per_base', 'selling_price', 'margin_pct', 'bhp_amount', 'inherit_parent'],
      );
      if (unitTemplate) {
        const result = unitRows.run(randomUUID(), medicine.id, unit.id, customerId, numberValue(unitTemplate, 'price_per_base'), numberValue(unitTemplate, 'selling_price'), numberValue(unitTemplate, 'margin_pct'), numberValue(unitTemplate, 'bhp_amount'), numberValue(unitTemplate, 'inherit_parent'));
        summary.unitInserted += result.changes;
        summary.totalInserted += result.changes;
      }
    }

    const customPrices = db.prepare('SELECT id FROM medicine_custom_prices WHERE medicine_id = ? ORDER BY sort_order, id').all(medicine.id) as Array<{ id: string }>;
    for (const customPrice of customPrices) {
      const customTemplate = uniformCustomerPriceTemplate(
        db.prepare(`SELECT total_price, margin_pct, bhp_amount, inherit_parent
          FROM medicine_custom_price_customers WHERE custom_price_id = ? ORDER BY id`).all(customPrice.id) as Record<string, unknown>[],
        ['total_price', 'margin_pct', 'bhp_amount', 'inherit_parent'],
      );
      if (customTemplate) {
        const result = customRows.run(randomUUID(), customPrice.id, customerId, numberValue(customTemplate, 'total_price'), numberValue(customTemplate, 'margin_pct'), numberValue(customTemplate, 'bhp_amount'), numberValue(customTemplate, 'inherit_parent'));
        summary.customInserted += result.changes;
        summary.totalInserted += result.changes;
      }
    }
  }
  return summary;
}

function syncCustomerPricesForAllCustomers(db: Database.Database): CustomerPriceSyncSummary {
  const summary = emptyCustomerPriceSyncSummary();
  const customers = db.prepare('SELECT id FROM customers ORDER BY id').all() as Array<{ id: string }>;
  db.transaction(() => {
    for (const customer of customers) {
      addCustomerPriceSyncSummary(summary, syncCustomerPricesForNewCustomer(db, customer.id));
    }
  })();
  return summary;
}

function findUnit(db: Database.Database, medicineId: string, unitId?: string, unitName?: string, multiplier?: number): Record<string, unknown> | undefined {
  if (unitId) {
    return db.prepare('SELECT * FROM medicine_units WHERE id = ? AND medicine_id = ?').get(unitId, medicineId) as Record<string, unknown> | undefined;
  }
  if (unitName) {
    const byName = db.prepare('SELECT * FROM medicine_units WHERE medicine_id = ? AND unit = ?').get(medicineId, unitName) as Record<string, unknown> | undefined;
    return byName && (!multiplier || Number(byName.multiplier_to_base) === Number(multiplier)) ? byName : undefined;
  }
  return db.prepare('SELECT * FROM medicine_units WHERE medicine_id = ? ORDER BY is_primary DESC, sort_order DESC LIMIT 1').get(medicineId) as Record<string, unknown> | undefined;
}

type ConfiguredSellingPrice = SellingProfile;

function configuredUnitSellingPrice(db: Database.Database, medicineId: string, unitId: string): ConfiguredSellingPrice | undefined {
  const row = db.prepare('SELECT * FROM medicine_units WHERE id = ? AND medicine_id = ?').get(unitId, medicineId) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  const profile = unitSellingProfile(row);
  return profile.price > 0 ? profile : undefined;
}

function configuredCustomerPrice(db: Database.Database, medicineId: string, unitId: string, customerId: string): ConfiguredSellingPrice | undefined {
  const unit = db.prepare('SELECT * FROM medicine_units WHERE id = ? AND medicine_id = ?').get(unitId, medicineId) as Record<string, unknown> | undefined;
  if (!unit) return undefined;
  if (Number(unit.is_primary) === 1) {
    const normal = db.prepare('SELECT * FROM medicine_customer_prices WHERE medicine_id = ? AND customer_id = ?').get(medicineId, customerId) as Record<string, unknown> | undefined;
    if (!normal) return undefined;
    const profile = normalCustomerProfile(normal);
    return profile.price > 0 ? profile : undefined;
  }
  const unitPrice = db.prepare(`
    SELECT *
    FROM medicine_unit_customer_prices
    WHERE medicine_id = ? AND medicine_unit_id = ? AND customer_id = ?
  `).get(medicineId, unitId, customerId) as Record<string, unknown> | undefined;
  if (unitPrice) {
    const profile = effectiveCustomerProfile(unitPrice, unitSellingProfile(unit), unitSellingProfile({ ...unitPrice, multiplier_to_base: unit.multiplier_to_base }));
    return profile.price > 0 ? profile : undefined;
  }
  return undefined;
}

function configuredCustomPrice(db: Database.Database, customPriceId: string, customerId?: string): ConfiguredSellingPrice | undefined {
  const normal = db.prepare('SELECT * FROM medicine_custom_prices WHERE id = ? AND is_active = 1').get(customPriceId) as Record<string, unknown> | undefined;
  if (!normal) return undefined;
  if (customerId) {
    const customer = db.prepare('SELECT * FROM medicine_custom_price_customers WHERE custom_price_id = ? AND customer_id = ?').get(customPriceId, customerId) as Record<string, unknown> | undefined;
    if (customer) {
      const profile = effectiveCustomerProfile(customer, customSellingProfile(normal), customSellingProfile(customer));
      if (profile.price > 0) return profile;
    }
  }
  const profile = customSellingProfile(normal);
  return profile.price > 0 ? profile : undefined;
}

// ---------------------------------------------------------------------------
// Express app factory — shared by the web CLI (server.ts) and Electron main
// ---------------------------------------------------------------------------
export function createServerApp(options: ServerOptions) {
  const { dbPath } = options;
  const corsOrigin = options.corsOrigin ?? 'http://localhost:3000';

  // Ensure the DB directory exists (userData dir inside Electron)
  const dbDir = path.dirname(path.resolve(dbPath));
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  // ---------------------------------------------------------------------------
  // Database
  // ---------------------------------------------------------------------------
  const db = new Database(dbPath);
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 250');
  db.pragma('synchronous = FULL');
  const sqliteVersion = String((db.prepare('SELECT sqlite_version() AS version').get() as { version: string }).version);
  const sqliteParts = sqliteVersion.split('.').map(Number);
  const walSafe = sqliteParts[0] > 3 || (sqliteParts[0] === 3 && (sqliteParts[1] > 51 || (sqliteParts[1] === 51 && sqliteParts[2] >= 3)));
  if (dbPath !== ':memory:' && !walSafe) {
    db.close();
    throw new Error(`SQLite ${sqliteVersion} belum memuat perbaikan WAL-reset; diperlukan SQLite 3.51.3 atau lebih baru.`);
  }
  if (dbPath !== ':memory:') db.pragma('journal_mode = WAL');

  // Run schema idempotently — strip DROP TABLE lines so restarts never wipe data
  const schemaSql = resolveSchemaSql();
  const idempotentSql = schemaSql
    .split('\n')
    .filter(line => !line.trim().startsWith('DROP TABLE'))
    .join('\n')
    // schema.sql uses bare CREATE TABLE (not IF NOT EXISTS); make it idempotent
    .replace(/CREATE TABLE (?!IF NOT EXISTS)/g, 'CREATE TABLE IF NOT EXISTS ');
  db.exec(idempotentSql);

  // Upgrade existing databases without touching their data
  applyMigrations(db);

  const hashPassword = (password: string): string => {
    const salt = randomBytes(16).toString('hex');
    return `scrypt$${salt}$${scryptSync(password, salt, 64).toString('hex')}`;
  };
  const passwordMatches = (password: string, stored: string): boolean => {
    if (!stored.startsWith('scrypt$')) {
      const left = Buffer.from(password);
      const right = Buffer.from(stored);
      return left.length === right.length && timingSafeEqual(left, right);
    }
    const [, salt, expectedHex] = stored.split('$');
    if (!salt || !expectedHex) return false;
    const expected = Buffer.from(expectedHex, 'hex');
    const actual = scryptSync(password, salt, expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
  const hashLegacyPasswords = db.transaction(() => {
    const users = db.prepare("SELECT id, password FROM users WHERE password NOT LIKE 'scrypt$%' ").all() as Array<{ id: string; password: string }>;
    const update = db.prepare('UPDATE users SET password = ? WHERE id = ?');
    for (const user of users) update.run(hashPassword(user.password), user.id);
  });
  hashLegacyPasswords.immediate();

  // ---------------------------------------------------------------------------
  // Express app
  // ---------------------------------------------------------------------------
  const app = express();

// CORS — allow the Vite dev server
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', corsOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  next();
});

app.use(express.json());

type AuthenticatedUser = { id: string; name: string; username: string; role: 'admin' | 'kasir'; isSuperAdmin: boolean; status: string };
type AuthRequest = express.Request & { authUser?: AuthenticatedUser };
const publicUser = (row: Record<string, unknown>): Record<string, unknown> => {
  const user = toTS(row);
  delete user.password;
  return user;
};
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
let writesReady = true;
const fail = (res: express.Response, status: number, error: string, code?: string) =>
  res.status(status).json({ success: false, error, ...(code ? { code } : {}) });
const getActor = (req: AuthRequest) => req.authUser!;
const requireAuth = (req: AuthRequest, res: express.Response, next: express.NextFunction) => {
  const header = req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return fail(res, 401, 'Sesi login tidak ditemukan', 'UNAUTHENTICATED');
  const session = db.prepare(`SELECT u.id, u.name, u.username, u.role, u.is_super_admin, u.status
    FROM auth_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash(token), new Date().toISOString()) as Record<string, unknown> | undefined;
  if (!session || session.status !== 'aktif') return fail(res, 401, 'Sesi login berakhir atau akun tidak aktif', 'UNAUTHENTICATED');
  req.authUser = {
    id: String(session.id), name: String(session.name), username: String(session.username),
    role: session.role === 'admin' ? 'admin' : 'kasir', isSuperAdmin: Number(session.is_super_admin) === 1,
    status: String(session.status),
  };
  next();
};
const requireAdmin = (req: AuthRequest, res: express.Response, next: express.NextFunction) => {
  if (req.authUser?.role !== 'admin') return fail(res, 403, 'Aksi ini hanya dapat dilakukan admin', 'FORBIDDEN');
  next();
};
const stableValue = (value: unknown): unknown => Array.isArray(value)
  ? value.map(stableValue)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, stableValue(item)]))
    : value;
const payloadHash = (value: unknown) => createHash('sha256').update(JSON.stringify(stableValue(value))).digest('hex');
const validOperationId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function withWriteRetry<T>(run: () => T): Promise<T> {
  if (!writesReady) throw Object.assign(new Error('Database tidak siap menerima penulisan'), { statusCode: 503, code: 'DATABASE_NOT_READY' });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = run();
      if (db.inTransaction) throw new Error('Transaksi tidak tertutup setelah commit');
      return result;
    } catch (error: any) {
      if (db.inTransaction) {
        try { db.exec('ROLLBACK'); } catch { writesReady = false; }
      }
      if (!writesReady) throw Object.assign(new Error('Rollback gagal; koneksi penulisan dinonaktifkan'), { statusCode: 503, code: 'DATABASE_NOT_READY' });
      if (typeof error?.code !== 'string' || !error.code.startsWith('SQLITE_BUSY') || attempt === 2) {
        if (typeof error?.code === 'string' && error.code.startsWith('SQLITE_BUSY')) {
          throw Object.assign(new Error('Database sedang dipakai. Coba ulangi operasi dengan ID yang sama.'), { statusCode: 503, code: 'DATABASE_BUSY' });
        }
        throw error;
      }
      await delay((attempt === 0 ? 50 : 100) + Math.floor(Math.random() * 26));
    }
  }
  throw new Error('Unreachable write retry state');
}

app.get('/api/auth/status', (_req, res) => {
  const count = (db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count;
  res.json({ success: true, data: { needsBootstrap: count === 0 } });
});

app.post('/api/auth/bootstrap', async (req, res) => {
  const { name, username, password, phone } = req.body ?? {};
  if ((db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count !== 0) return fail(res, 409, 'Admin awal sudah dibuat', 'BOOTSTRAP_CLOSED');
  if (typeof name !== 'string' || !name.trim() || typeof username !== 'string' || !username.trim() || typeof password !== 'string' || password.length < 8) return fail(res, 400, 'Nama, username, dan password minimal 8 karakter wajib diisi');
  const user = { id: randomUUID(), name: name.trim(), username: username.trim(), password: hashPassword(password), role: 'admin', is_super_admin: 1, status: 'aktif', phone: typeof phone === 'string' ? phone.trim() : null, created_at: new Date().toISOString() };
  const token = randomBytes(32).toString('base64url');
  try {
    const create = db.transaction(() => {
      if ((db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count !== 0) throw Object.assign(new Error('Admin awal sudah dibuat'), { statusCode: 409 });
      db.prepare(`INSERT INTO users (id,name,username,password,role,is_super_admin,status,phone,created_at)
        VALUES (@id,@name,@username,@password,@role,@is_super_admin,@status,@phone,@created_at)`).run(user);
      db.prepare('INSERT INTO auth_sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)')
        .run(tokenHash(token), user.id, new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(), new Date().toISOString());
    });
    await withWriteRetry(() => create.immediate());
    res.json({ success: true, data: { user: publicUser(user), token } });
  } catch (error: any) { fail(res, error.statusCode ?? 409, error.message ?? 'Bootstrap gagal'); }
});

app.post('/api/auth/login', async (req, res) => {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const user = db.prepare('SELECT * FROM users WHERE lower(username)=lower(?)').get(username) as Record<string, unknown> | undefined;
  if (!user || user.status !== 'aktif' || !passwordMatches(password, String(user.password ?? ''))) return fail(res, 401, 'Username atau password salah', 'LOGIN_FAILED');
  const token = randomBytes(32).toString('base64url');
  try {
    const create = db.transaction(() => {
      if (!String(user.password).startsWith('scrypt$')) db.prepare('UPDATE users SET password=? WHERE id=?').run(hashPassword(password), user.id);
      db.prepare('INSERT INTO auth_sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)')
        .run(tokenHash(token), user.id, new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(), new Date().toISOString());
    });
    await withWriteRetry(() => create.immediate());
    res.json({ success: true, data: { user: publicUser(user), token } });
  } catch (error: any) { fail(res, 503, error.message ?? 'Login gagal', error.code); }
});

app.use('/api', (req, res, next) => {
  if (req.path === '/auth/status' || req.path === '/auth/login' || req.path === '/auth/bootstrap') return next();
  return requireAuth(req as AuthRequest, res, next);
});

app.get('/api/auth/me', (req, res) => res.json({ success: true, data: { user: getActor(req as AuthRequest) } }));
app.post('/api/auth/logout', (req, res) => {
  const token = (req.header('authorization') ?? '').replace(/^Bearer /, '');
  db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash(token));
  res.json({ success: true, data: null });
});
app.put('/api/auth/profile', async (req, res) => {
  const actor = getActor(req as AuthRequest);
  const { name, username, phone, currentPassword, newPassword } = req.body ?? {};
  if (typeof name !== 'string' || !name.trim() || typeof username !== 'string' || !username.trim()) return fail(res, 400, 'Nama dan username wajib diisi');
  const row = db.prepare('SELECT password FROM users WHERE id = ?').get(actor.id) as { password: string };
  if (newPassword && (!passwordMatches(String(currentPassword ?? ''), row.password) || String(newPassword).length < 8)) return fail(res, 400, 'Password saat ini salah atau password baru kurang dari 8 karakter');
  try {
    const update = db.transaction(() => db.prepare(`UPDATE users SET name=?, username=?, phone=?, password=? WHERE id=?`)
      .run(name.trim(), username.trim(), typeof phone === 'string' ? phone.trim() : null, newPassword ? hashPassword(String(newPassword)) : row.password, actor.id));
    await withWriteRetry(() => update.immediate());
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(actor.id) as Record<string, unknown>;
    res.json({ success: true, data: publicUser(updated) });
  } catch (error: any) { fail(res, error.code === 'SQLITE_CONSTRAINT_UNIQUE' ? 409 : 500, error.code === 'SQLITE_CONSTRAINT_UNIQUE' ? 'Username sudah digunakan' : String(error.message)); }
});

app.use('/api', (req, res, next) => {
  const method = req.method.toUpperCase();
  const path = req.path;
  const adminOnly = method !== 'GET' && (
    /^\/(users|medicines|medicine_customer_prices|medicine_custom_prices|doctors|settings)(\/|$)/.test(path) ||
    path === '/reset' || path === '/inventory/adjustments' || /^\/transactions\/[^/]+\/cancel$/.test(path) || path === '/stock_history'
  );
  if (adminOnly) return requireAdmin(req as AuthRequest, res, next);
  if (method === 'POST' && /^\/(customers)$/.test(path)) return next();
  if (method !== 'GET' && path !== '/auth/logout' && path !== '/auth/profile' && !/^\/transactions$/.test(path) && path !== '/inventory/receipts' && !/^\/cash_flows(\/|$)/.test(path)) {
    return fail(res, 403, 'Aksi ini tidak diizinkan untuk role pengguna', 'FORBIDDEN');
  }
  next();
});

function httpError(message: string, statusCode = 400, code?: string): Error & { statusCode: number; code?: string } {
  return Object.assign(new Error(message), { statusCode, code });
}

async function executeOperation(
  req: express.Request,
  res: express.Response,
  kind: string,
  work: (context: { operationId: string; actor: AuthenticatedUser; body: Record<string, unknown> }) => Record<string, unknown>,
): Promise<void> {
  const operationId = req.body?.operationId;
  if (!validOperationId(operationId)) { fail(res, 400, 'operationId UUID wajib diisi'); return; }
  const actor = getActor(req as AuthRequest);
  const body = { ...(req.body as Record<string, unknown>) };
  delete body.operationId;
  const hash = payloadHash(body);
  const run = db.transaction(() => {
    const existing = db.prepare('SELECT actor_user_id, payload_hash, result_json FROM inventory_operations WHERE id = ?').get(operationId) as Record<string, unknown> | undefined;
    if (existing) {
      if (existing.actor_user_id !== actor.id && actor.role !== 'admin') throw httpError('Operasi tidak dapat diakses pengguna ini', 403, 'FORBIDDEN');
      if (existing.payload_hash !== hash || existing.actor_user_id !== actor.id) throw httpError('operationId sudah dipakai untuk payload lain', 409, 'IDEMPOTENCY_CONFLICT');
      return JSON.parse(String(existing.result_json)) as Record<string, unknown>;
    }
    const result = work({ operationId, actor, body });
    const committedAt = new Date().toISOString();
    const response = { ...result, operationId, committedAt };
    const reference = body.reference === undefined ? '' : JSON.stringify(body.reference);
    db.prepare(`INSERT INTO inventory_operations (id,kind,actor_user_id,payload_hash,reference,committed_at,result_json)
      VALUES (?,?,?,?,?,?,?)`).run(operationId, kind, actor.id, hash, reference, committedAt, JSON.stringify(response));
    return response;
  });
  try {
    const result = await withWriteRetry(() => run.immediate());
    res.json({ success: true, data: result });
  } catch (error: any) {
    const status = Number(error.statusCode) || (error.code === 'SQLITE_CONSTRAINT_UNIQUE' ? 409 : 500);
    fail(res, status, String(error.message ?? error), error.code);
  }
}

app.get('/api/inventory/operations/:id', (req, res) => {
  const actor = getActor(req as AuthRequest);
  const row = db.prepare('SELECT actor_user_id, result_json FROM inventory_operations WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!row) return fail(res, 404, 'Operasi belum tercatat', 'OPERATION_NOT_FOUND');
  if (row.actor_user_id !== actor.id && actor.role !== 'admin') return fail(res, 403, 'Operasi tidak dapat diakses pengguna ini', 'FORBIDDEN');
  res.json({ success: true, data: { result: JSON.parse(String(row.result_json)) } });
});

app.get('/api/inventory/receipts/check', (req, res) => {
  const supplier = String(req.query.supplier ?? '').trim();
  const invoiceNo = String(req.query.invoiceNo ?? '').trim();
  if (!supplier || !invoiceNo) return fail(res, 400, 'Supplier dan nomor faktur wajib diisi');
  const operations = db.prepare(`SELECT id AS operation_id, committed_at
    FROM inventory_operations
    WHERE kind='receipt' AND json_valid(reference)
      AND lower(json_extract(reference, '$.supplier'))=lower(?)
      AND lower(json_extract(reference, '$.invoiceNo'))=lower(?)
    ORDER BY committed_at DESC LIMIT 10`).all(supplier, invoiceNo) as Array<Record<string, unknown>>;
  res.json({ success: true, data: { duplicate: operations.length > 0, operations: operations.map(row => ({ operationId: row.operation_id, committedAt: row.committed_at })) } });
});

app.post('/api/inventory/receipts', async (req, res) => executeOperation(req, res, 'receipt', ({ operationId, actor, body }) => {
  const items = Array.isArray(body.items) ? body.items as Array<Record<string, unknown>> : [];
  if (!items.length) throw httpError('Penerimaan harus memiliki minimal satu barang');
  const now = new Date().toISOString();
  const movements: Record<string, unknown>[] = [];
  const appliedMasterPatches = new Map<string, string>();
  for (const item of [...items].sort((a, b) => String(a.medicineId).localeCompare(String(b.medicineId)))) {
    const medicineId = String(item.medicineId ?? '');
    let medicine = db.prepare('SELECT * FROM medicines WHERE id = ?').get(medicineId) as Record<string, unknown> | undefined;
    if (!medicine) throw httpError(`Barang ${medicineId} tidak ditemukan`, 404);
    const expiredDate = item.expiredDate === undefined ? undefined : String(item.expiredDate ?? '');
    if (expiredDate !== undefined && expiredDate !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(expiredDate)) {
      throw httpError('Tanggal kedaluwarsa harus format YYYY-MM-DD');
    }
    if (item.masterPatch && typeof item.masterPatch === 'object') {
      if (actor.role !== 'admin') throw httpError('Perubahan master saat penerimaan hanya boleh dilakukan admin', 403, 'FORBIDDEN');
      const patch = item.masterPatch as Record<string, unknown>;
      const patchHash = payloadHash(patch);
      const previousPatchHash = appliedMasterPatches.get(medicineId);
      if (previousPatchHash && previousPatchHash !== patchHash) throw httpError('Satu barang memiliki perubahan master yang berbeda dalam penerimaan yang sama', 409, 'MASTER_PATCH_CONFLICT');
      if (!previousPatchHash) {
        const expectedRevision = Number(item.expectedRevision);
        if (!Number.isSafeInteger(expectedRevision) || Number(medicine.revision ?? 1) !== expectedRevision) throw httpError('Data barang berubah sejak form dibuka', 409, 'STALE_REVISION');
        const { units, customPrices, normalCustomerPrices, customerPrices: _customerPrices, stock: _stock, revision: _revision, ...masterFields } = patch;
        const row = toSQL(masterFields) as Record<string, unknown>;
        delete row.id; delete row.updated_at; delete row.revision;
        const columns = Object.keys(row);
        if (columns.length) {
          const update = db.prepare(`UPDATE medicines SET ${columns.map(column => `${column}=@${column}`).join(',')},revision=revision+1,updated_at=@updated_at WHERE id=@id AND revision=@expected_revision`);
          if (update.run({ ...row, id: medicineId, expected_revision: expectedRevision, updated_at: now }).changes !== 1) throw httpError('Data barang berubah sejak form dibuka', 409, 'STALE_REVISION');
        }
        if (Array.isArray(units)) saveMedicineUnits(db, medicineId, units, { ...toTS(medicine), ...patch });
        if (Array.isArray(normalCustomerPrices)) saveNormalCustomerPrices(db, medicineId, normalCustomerPrices);
        if (Array.isArray(customPrices)) saveCustomPrices(db, medicineId, customPrices);
        appliedMasterPatches.set(medicineId, patchHash);
        medicine = db.prepare('SELECT * FROM medicines WHERE id = ?').get(medicineId) as Record<string, unknown>;
      }
    }
    let amount = Number(item.amount);
    let unitId = item.inputUnitId ? String(item.inputUnitId) : undefined;
    let unitName: string | undefined;
    let inputQty: number | undefined;
    let multiplier = 1;
    if (unitId) {
      const unit = db.prepare('SELECT id, unit, multiplier_to_base FROM medicine_units WHERE id = ? AND medicine_id = ?').get(unitId, medicineId) as Record<string, unknown> | undefined;
      if (!unit) throw httpError('Satuan penerimaan tidak valid');
      multiplier = Number(unit.multiplier_to_base);
      inputQty = Number(item.inputQty);
      if (!Number.isSafeInteger(inputQty) || inputQty <= 0 || !Number.isSafeInteger(multiplier) || multiplier <= 0) throw httpError('Jumlah atau konversi satuan tidak valid');
      amount = inputQty * multiplier;
      unitName = String(unit.unit);
    }
    if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(Number(medicine.stock) + amount)) throw httpError('Jumlah stok masuk harus bilangan bulat positif yang aman');
    const previousRows = db.prepare('SELECT stock FROM medicines WHERE id = ?').get(medicineId) as { stock: number };
    const nextStock = previousRows.stock + amount;
    if (expiredDate === undefined) {
      db.prepare('UPDATE medicines SET stock = stock + ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(amount, now, medicineId);
    } else {
      db.prepare('UPDATE medicines SET stock = stock + ?, expired_date = ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(amount, expiredDate, now, medicineId);
    }
    const historyId = randomUUID();
    const note = String(item.note ?? 'Penerimaan pembelian');
    db.prepare(`INSERT INTO stock_history
      (id,medicine_id,medicine_code,medicine_name,type,amount,prev_stock,new_stock,date,note,user_name,item_type,tax_type,purchase_price,selling_price,ppn_amount,margin_pct,bhp_amount,no_batch,input_unit_id,input_unit,input_qty,input_multiplier,operation_id,actor_user_id)
      VALUES (@id,@medicine_id,@medicine_code,@medicine_name,'masuk',@amount,@prev_stock,@new_stock,@date,@note,@user_name,@item_type,@tax_type,@purchase_price,@selling_price,@ppn_amount,@margin_pct,@bhp_amount,@no_batch,@input_unit_id,@input_unit,@input_qty,@input_multiplier,@operation_id,@actor_user_id)`)
      .run({
        id: historyId, medicine_id: medicineId, medicine_code: medicine.code, medicine_name: medicine.name,
        amount, prev_stock: previousRows.stock, new_stock: nextStock, date: now, note, user_name: actor.name,
        item_type: medicine.item_type ?? 'obat', tax_type: item.taxType === 'NON_PPN' ? 'NON_PPN' : 'PPN',
        purchase_price: item.purchasePrice ?? medicine.purchase_price ?? 0, selling_price: item.sellingPrice ?? medicine.price ?? 0,
        ppn_amount: item.ppnAmount ?? 0, margin_pct: item.marginPct ?? medicine.margin_pct ?? 0,
        bhp_amount: item.bhpAmount ?? medicine.bhp_amount ?? 0, no_batch: item.noBatch ?? medicine.no_batch ?? null,
        input_unit_id: unitId ?? null, input_unit: unitName ?? null, input_qty: inputQty ?? amount,
        input_multiplier: unitId ? multiplier : 1, operation_id: operationId, actor_user_id: actor.id,
      });
    const history = db.prepare('SELECT * FROM stock_history WHERE id=?').get(historyId) as Record<string, unknown>;
    const historyResponse = toTS(history); historyResponse.user = historyResponse.userName; delete historyResponse.userName;
    movements.push({
      medicineId, amount, prevStock: previousRows.stock, newStock: nextStock,
      revision: Number(medicine.revision ?? 1) + 1, stockHistoryId: historyId,
      expiredDate: expiredDate ?? String(medicine.expired_date ?? ''), stockHistory: historyResponse,
    });
  }
  return { movements, reference: body.reference ?? null };
}));

app.post('/api/inventory/adjustments', async (req, res) => executeOperation(req, res, 'adjustment', ({ operationId, actor, body }) => {
  const items = Array.isArray(body.items) ? body.items as Array<Record<string, unknown>> : [];
  if (!items.length) throw httpError('Penyesuaian harus memiliki minimal satu barang');
  const now = new Date().toISOString();
  const movements: Record<string, unknown>[] = [];
  for (const item of [...items].sort((a, b) => String(a.medicineId).localeCompare(String(b.medicineId)))) {
    const medicineId = String(item.medicineId ?? '');
    const newStock = Number(item.newStock);
    const expectedRevision = Number(item.expectedRevision);
    if (!Number.isSafeInteger(newStock) || newStock < 0 || !Number.isSafeInteger(expectedRevision)) throw httpError('Jumlah stok atau revisi tidak valid');
    const medicine = db.prepare('SELECT * FROM medicines WHERE id = ?').get(medicineId) as Record<string, unknown> | undefined;
    if (!medicine) throw httpError(`Barang ${medicineId} tidak ditemukan`, 404);
    if (Number(medicine.revision) !== expectedRevision) throw httpError(`Stok ${medicine.name} berubah sejak opname dimulai`, 409, 'STALE_REVISION');
    const previousStock = Number(medicine.stock);
    const diff = newStock - previousStock;
    if (diff !== 0) {
      const changed = db.prepare('UPDATE medicines SET stock = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?').run(newStock, now, medicineId, expectedRevision);
      if (changed.changes !== 1) throw httpError(`Revisi ${medicine.name} sudah berubah`, 409, 'STALE_REVISION');
      const historyId = randomUUID();
      db.prepare(`INSERT INTO stock_history
        (id,medicine_id,medicine_code,medicine_name,type,amount,prev_stock,new_stock,date,note,user_name,item_type,no_batch,operation_id,actor_user_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          historyId, medicineId, medicine.code, medicine.name, 'penyesuaian', diff, previousStock, newStock,
          now, String(item.note ?? 'Penyesuaian stok'), actor.name, medicine.item_type ?? 'obat', item.noBatch ?? medicine.no_batch ?? null,
          operationId, actor.id,
        );
      const history = db.prepare('SELECT * FROM stock_history WHERE id=?').get(historyId) as Record<string, unknown>;
      const historyResponse = toTS(history); historyResponse.user = historyResponse.userName; delete historyResponse.userName;
      movements.push({ medicineId, amount: diff, prevStock: previousStock, newStock, revision: expectedRevision + 1, stockHistoryId: historyId, stockHistory: historyResponse });
    }
  }
  return { movements };
}));

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------
app.get('/api/customers', (req, res) => {
  try {
    const rows = (db.prepare('SELECT * FROM customers').all() as Record<string, unknown>[]).map(r => toTS(r));
    res.json({ success: true, data: rows });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/customers', (req, res) => {
  try {
    const body = { ...req.body, id: req.body.id ?? randomUUID() };
    const row = toSQL(body) as Record<string, unknown>;
    const cols = Object.keys(row);
    db.transaction(() => {
      db.prepare(`INSERT INTO customers (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row);
      syncCustomerPricesForNewCustomer(db, String(row.id));
    })();
    const inserted = db.prepare('SELECT * FROM customers WHERE id = ?').get(row.id as string) as Record<string, unknown>;
    res.json({ success: true, data: toTS(inserted) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.put('/api/customers/:id', (req, res) => {
  try {
    const row = toSQL(req.body) as Record<string, unknown>;
    delete row['id'];
    const setCols = Object.keys(row).map(c => `${c} = @${c}`).join(', ');
    db.prepare(`UPDATE customers SET ${setCols} WHERE id = @_id`).run({ ...row, _id: req.params.id });
    const updated = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id) as Record<string, unknown>;
    res.json({ success: true, data: toTS(updated) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.delete('/api/customers/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM customers WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

// ---------------------------------------------------------------------------
// Medicine Customer Prices (Harga Jual Spesifik per Customer)
// ---------------------------------------------------------------------------
app.get('/api/medicine_customer_prices', (req, res) => {
  try {
    const { medicine_id } = req.query;
    const filter = medicine_id ? 'AND p.medicine_id = ?' : '';
    const params = medicine_id ? [medicine_id] : [];
    const normalRows = db.prepare(`
      SELECT p.id, p.medicine_id, p.customer_id, p.price, p.margin_pct, p.bhp_amount, p.inherit_parent,
        m.price AS parent_price, m.margin_pct AS parent_margin_pct, m.bhp_amount AS parent_bhp_amount,
        u.id AS unit_id, u.unit AS unit_name, 1 AS is_primary
      FROM medicine_customer_prices p
      JOIN medicines m ON m.id = p.medicine_id
      JOIN medicine_units u ON u.medicine_id = p.medicine_id AND u.is_primary = 1
      WHERE 1 = 1 ${filter}
    `).all(...params) as Record<string, unknown>[];
    const unitRows = db.prepare(`
      SELECT p.id, p.medicine_id, p.customer_id, p.selling_price, p.price_per_base,
        p.margin_pct, p.bhp_amount, p.inherit_parent, p.medicine_unit_id AS unit_id,
        u.unit AS unit_name, u.multiplier_to_base AS unit_multiplier,
        u.selling_price AS parent_selling_price, u.price_per_base AS parent_price_per_base,
        u.margin_pct AS parent_margin_pct, u.bhp_amount AS parent_bhp_amount,
        u.multiplier_to_base AS parent_multiplier, u.is_primary
      FROM medicine_unit_customer_prices p
      JOIN medicine_units u ON u.id = p.medicine_unit_id AND u.medicine_id = p.medicine_id
      WHERE u.is_primary = 0 ${filter}
    `).all(...params) as Record<string, unknown>[];
    const rows = [...normalRows, ...unitRows].map(row => {
      const parent = Number(row.is_primary) === 1
        ? { price: numberValue(row, 'parent_price'), marginPct: numberValue(row, 'parent_margin_pct'), bhpAmount: numberValue(row, 'parent_bhp_amount') }
        : unitSellingProfile({ selling_price: row.parent_selling_price, price_per_base: row.parent_price_per_base, multiplier_to_base: row.parent_multiplier, margin_pct: row.parent_margin_pct, bhp_amount: row.parent_bhp_amount });
      const local = Number(row.is_primary) === 1
        ? normalCustomerProfile(row)
        : unitSellingProfile({ selling_price: row.selling_price, price_per_base: row.price_per_base, multiplier_to_base: row.unit_multiplier, margin_pct: row.margin_pct, bhp_amount: row.bhp_amount });
      const isPrimary = Number(row.is_primary) === 1;
      const effective = isPrimary ? local : effectiveCustomerProfile(row, parent, local);
      return toTS({
        id: row.id,
        medicine_id: row.medicine_id,
        customer_id: row.customer_id,
        price: effective.price,
        margin_pct: effective.marginPct,
        bhp_amount: effective.bhpAmount,
        inherit_parent: isPrimary ? 0 : row.inherit_parent,
        unit_id: row.unit_id,
        unit_name: row.unit_name,
      });
    });
    res.json({ success: true, data: rows });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/medicine_customer_prices/sync', (req, res) => {
  try {
    const summary = syncCustomerPricesForAllCustomers(db);
    res.json({ success: true, data: summary });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/medicine_customer_prices', (req, res) => {
  try {
    const body = { ...req.body, id: req.body.id ?? randomUUID() };
    if (!body.medicineId || !body.customerId) {
      return res.status(400).json({ success: false, error: 'Item dan customer wajib dipilih' });
    }
    if (!db.prepare('SELECT id FROM medicines WHERE id = ?').get(body.medicineId)) {
      return res.status(400).json({ success: false, error: 'Item tidak ditemukan' });
    }
    if (!db.prepare("SELECT id FROM customers WHERE id = ? AND status = 'Aktif'").get(body.customerId)) {
      return res.status(400).json({ success: false, error: 'Customer aktif tidak ditemukan' });
    }
    const unit = findUnit(db, body.medicineId, body.unitId, body.unitName, body.unitMultiplier);
    if (!unit) return res.status(400).json({ success: false, error: 'Satuan item tidak ditemukan' });
    const isPrimary = Number((unit as Record<string, unknown>).is_primary) === 1;
    const requestedInheritance = booleanValue(body.inheritParent ?? body.inherit_parent, isPrimary ? false : true);
    if (db.prepare('SELECT id FROM medicine_unit_customer_prices WHERE medicine_unit_id = ? AND customer_id = ?').get(unit.id, body.customerId)) {
      return res.status(409).json({ success: false, error: 'Harga customer untuk item dan satuan ini sudah ada' });
    }
    const multiplier = Math.max(1, Number(unit.multiplier_to_base) || 1);
    const sellingPrice = body.sellingPrice === undefined
      ? (isPrimary ? Number(body.price) : Number(body.price) * multiplier)
      : Number(body.sellingPrice);
    const marginPct = Number(body.marginPct ?? body.margin_pct ?? 0);
    const bhpAmount = Number(body.bhpAmount ?? body.bhp_amount ?? 0);
    if (!Number.isFinite(marginPct) || marginPct < 0) return res.status(400).json({ success: false, error: 'Margin harga customer harus >= 0' });
    if (!Number.isFinite(bhpAmount) || bhpAmount < 0) return res.status(400).json({ success: false, error: 'BHP harga customer harus >= 0' });
    if (!requestedInheritance && (!Number.isFinite(sellingPrice) || sellingPrice <= 0)) return res.status(400).json({ success: false, error: 'Harga customer harus lebih dari 0' });
    const parent = isPrimary
      ? medicineSellingProfile(db.prepare('SELECT price, margin_pct, bhp_amount FROM medicines WHERE id = ?').get(body.medicineId) as Record<string, unknown> | undefined || {})
      : unitSellingProfile(unit);
    const effective = requestedInheritance ? parent : { price: sellingPrice, marginPct, bhpAmount };
    if (!Number.isFinite(effective.price) || effective.price <= 0) {
      return res.status(400).json({ success: false, error: 'Harga induk customer harus lebih dari 0' });
    }
    db.prepare(`INSERT INTO medicine_unit_customer_prices
      (id, medicine_id, medicine_unit_id, customer_id, price_per_base, selling_price, margin_pct, bhp_amount, inherit_parent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(body.id, body.medicineId, unit.id, body.customerId, effective.price / multiplier, effective.price, effective.marginPct, effective.bhpAmount, isPrimary ? 0 : (requestedInheritance ? 1 : 0));
    if (isPrimary) {
      db.prepare(`INSERT INTO medicine_customer_prices (id, medicine_id, customer_id, price, margin_pct, bhp_amount, inherit_parent)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(medicine_id, customer_id) DO UPDATE SET price = excluded.price, margin_pct = excluded.margin_pct, bhp_amount = excluded.bhp_amount, inherit_parent = excluded.inherit_parent`)
        .run(randomUUID(), body.medicineId, body.customerId, effective.price, effective.marginPct, effective.bhpAmount, 0);
    }
    const inserted = {
      id: body.id,
      medicineId: body.medicineId,
      customerId: body.customerId,
      unitId: unit.id,
      unitName: unit.unit,
      price: effective.price,
      marginPct: effective.marginPct,
      bhpAmount: effective.bhpAmount,
      inheritParent: isPrimary ? false : requestedInheritance,
    };
    res.json({ success: true, data: inserted });
  } catch (err: any) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ success: false, error: 'Harga customer untuk item dan satuan ini sudah ada' });
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.delete('/api/medicine_customer_prices/:id', (req, res) => {
  try {
    const newRow = db.prepare('SELECT medicine_id, customer_id, medicine_unit_id FROM medicine_unit_customer_prices WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    const oldRow = db.prepare('SELECT medicine_id, customer_id FROM medicine_customer_prices WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (newRow) {
      db.prepare('DELETE FROM medicine_unit_customer_prices WHERE id = ?').run(req.params.id);
      const primary = db.prepare('SELECT id FROM medicine_units WHERE medicine_id = ? AND is_primary = 1').get(newRow.medicine_id) as { id?: string } | undefined;
      if (primary?.id === newRow.medicine_unit_id) db.prepare('DELETE FROM medicine_customer_prices WHERE medicine_id = ? AND customer_id = ?').run(newRow.medicine_id, newRow.customer_id);
    }
    db.prepare('DELETE FROM medicine_customer_prices WHERE id = ?').run(req.params.id);
    if (oldRow) db.prepare('DELETE FROM medicine_unit_customer_prices WHERE medicine_id = ? AND customer_id = ? AND medicine_unit_id IN (SELECT id FROM medicine_units WHERE medicine_id = ? AND is_primary = 1)').run(oldRow.medicine_id, oldRow.customer_id, oldRow.medicine_id);
    res.json({ success: true });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.delete('/api/medicine_customer_prices/by-medicine/:medicineId', (req, res) => {
  try {
    db.prepare('DELETE FROM medicine_unit_customer_prices WHERE medicine_id = ?').run(req.params.medicineId);
    db.prepare('DELETE FROM medicine_customer_prices WHERE medicine_id = ?').run(req.params.medicineId);
    res.json({ success: true });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

// New package-price API. The medicine PUT route remains the atomic form path;
// these routes are for integrations that edit one custom package at a time.
function customPriceWriteInput(db: Database.Database, body: Record<string, unknown>, existingId?: string) {
  const existing = existingId
    ? db.prepare('SELECT * FROM medicine_custom_prices WHERE id = ?').get(existingId) as Record<string, unknown> | undefined
    : undefined;
  const medicineId = String(body.medicineId ?? existing?.medicine_id ?? '');
  const unitId = String(body.unitId ?? existing?.unit_id ?? '');
  if (!medicineId || !db.prepare('SELECT id FROM medicines WHERE id = ?').get(medicineId)) throw new Error('Item tidak ditemukan');
  const unit = db.prepare('SELECT id FROM medicine_units WHERE id = ? AND medicine_id = ?').get(unitId, medicineId);
  if (!unit) throw new Error('Satuan item tidak ditemukan');
  const quantity = Number(body.quantity ?? existing?.quantity ?? 0);
  const totalPrice = Number(body.totalPrice ?? body.total_price ?? existing?.total_price ?? 0);
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error('Jumlah custom price harus bilangan bulat lebih dari 0');
  if (!Number.isFinite(totalPrice) || totalPrice <= 0) throw new Error('Harga custom harus lebih dari 0');
  const duplicate = db.prepare(`SELECT id FROM medicine_custom_prices
    WHERE medicine_id = ? AND unit_id = ? AND quantity = ? AND id != ?`).get(medicineId, unitId, quantity, existingId || '') as { id?: string } | undefined;
  if (duplicate) throw new Error('Kombinasi jumlah dan satuan custom tidak boleh duplikat');

  const marginPct = Number(body.marginPct ?? body.margin_pct ?? existing?.margin_pct ?? 0);
  if (!Number.isFinite(marginPct) || marginPct < 0) throw new Error('Margin harga custom harus >= 0');
  const bhpAmount = Number(body.bhpAmount ?? body.bhp_amount ?? existing?.bhp_amount ?? 0);
  if (!Number.isFinite(bhpAmount) || bhpAmount < 0) throw new Error('BHP harga custom harus >= 0');

  const applyAll = body.applyAll === true || body.applyAllCustomers === true;
  const hasCustomers = applyAll || Array.isArray(body.customerPrices) || Array.isArray(body.customerIds);
  const existingCustomerInheritance = existingId
    ? new Map<string, boolean>(
      (db.prepare('SELECT customer_id, inherit_parent FROM medicine_custom_price_customers WHERE custom_price_id = ?').all(existingId) as Array<{ customer_id: string; inherit_parent?: number }>)
        .map(row => [row.customer_id, Number(row.inherit_parent) === 1]),
    )
    : new Map<string, boolean>();
  const defaultInheritParent = booleanValue(body.inheritParent ?? body.inherit_parent, true);
  let customerPrices: Array<{ customerId: string; price: number; marginPct: number; bhpAmount: number; inheritParent: boolean }> | undefined;
  if (hasCustomers) {
    if (applyAll) {
      const price = Number(body.customerPrice ?? body.customerTotalPrice ?? body.price ?? 0);
      const marginPct = Number(body.customerMarginPct ?? body.marginPct ?? body.margin_pct ?? 0);
      const bhpAmount = Number(body.customerBhpAmount ?? body.bhpAmount ?? body.bhp_amount ?? 0);
      customerPrices = (db.prepare("SELECT id FROM customers WHERE status = 'Aktif'").all() as { id: string }[])
        .map(customer => ({ customerId: customer.id, price, marginPct, bhpAmount, inheritParent: defaultInheritParent }));
    } else if (Array.isArray(body.customerIds)) {
      const price = Number(body.customerPrice ?? body.customerTotalPrice ?? body.price ?? 0);
      const marginPct = Number(body.customerMarginPct ?? body.marginPct ?? body.margin_pct ?? 0);
      const bhpAmount = Number(body.customerBhpAmount ?? body.bhpAmount ?? body.bhp_amount ?? 0);
      customerPrices = (body.customerIds as unknown[]).map(customerId => ({ customerId: String(customerId), price, marginPct, bhpAmount, inheritParent: defaultInheritParent }));
    } else {
      customerPrices = (body.customerPrices as Record<string, unknown>[]).map(customer => ({
        customerId: String(customer.customerId ?? customer.customer_id ?? ''),
        price: Number(customer.price ?? customer.totalPrice ?? customer.total_price ?? 0),
        marginPct: Number(customer.marginPct ?? customer.margin_pct ?? 0),
        bhpAmount: Number(customer.bhpAmount ?? customer.bhp_amount ?? 0),
        inheritParent: booleanValue(customer.inheritParent ?? customer.inherit_parent, existingCustomerInheritance.get(String(customer.customerId ?? customer.customer_id ?? '')) ?? true),
      }));
    }
    customerPrices = customerPrices.map(customer => customer.inheritParent
      ? { ...customer, price: totalPrice, marginPct, bhpAmount }
      : customer);
    const seen = new Set<string>();
    for (const customer of customerPrices) {
      if (!customer.customerId || seen.has(customer.customerId)) throw new Error('Harga customer custom tidak boleh duplikat');
      if (!Number.isFinite(customer.price) || customer.price <= 0) throw new Error('Harga customer custom harus lebih dari 0');
      if (!Number.isFinite(customer.marginPct) || customer.marginPct < 0) throw new Error('Margin harga customer custom harus >= 0');
      if (!Number.isFinite(customer.bhpAmount) || customer.bhpAmount < 0) throw new Error('BHP harga customer custom harus >= 0');
      if (!db.prepare("SELECT id FROM customers WHERE id = ? AND status = 'Aktif'").get(customer.customerId)) throw new Error('Customer aktif tidak ditemukan');
      seen.add(customer.customerId);
    }
  }
  return {
    medicineId,
    unitId,
    quantity,
    totalPrice,
    marginPct,
    bhpAmount,
    sortOrder: Number(body.sortOrder ?? existing?.sort_order ?? 0),
    isActive: body.isActive === false || body.is_active === false ? 0 : 1,
    customerPrices,
  };
}

app.get('/api/medicine_custom_prices', (req, res) => {
  try {
    const medicineId = String(req.query.medicine_id ?? '');
    if (medicineId) return res.json({ success: true, data: medicineCustomPrices(db, medicineId) });
    const ids = (db.prepare('SELECT DISTINCT medicine_id FROM medicine_custom_prices').all() as { medicine_id: string }[]).map(row => row.medicine_id);
    res.json({ success: true, data: ids.flatMap(id => medicineCustomPrices(db, id)) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/medicine_custom_prices', (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const id = String(body.id ?? randomUUID());
    const input = customPriceWriteInput(db, body);
    db.transaction(() => {
      db.prepare(`INSERT INTO medicine_custom_prices
        (id, medicine_id, unit_id, quantity, total_price, margin_pct, bhp_amount, sort_order, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.medicineId, input.unitId, input.quantity, input.totalPrice, input.marginPct, input.bhpAmount, input.sortOrder, input.isActive);
      if (input.customerPrices) {
        const insert = db.prepare('INSERT INTO medicine_custom_price_customers (id, custom_price_id, customer_id, total_price, margin_pct, bhp_amount, inherit_parent) VALUES (?, ?, ?, ?, ?, ?, ?)');
        input.customerPrices.forEach(customer => insert.run(randomUUID(), id, customer.customerId, customer.price, customer.marginPct, customer.bhpAmount, customer.inheritParent ? 1 : 0));
      }
    })();
    const created = medicineCustomPrices(db, input.medicineId).find(price => price.id === id);
    res.status(201).json({ success: true, data: created });
  } catch (err: any) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || /Item|Satuan|Jumlah|Harga|Customer|Kombinasi/i.test(String(err.message))) return res.status(400).json({ success: false, error: String(err.message) });
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.put('/api/medicine_custom_prices/:id', (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const input = customPriceWriteInput(db, body, req.params.id);
    db.transaction(() => {
      const updated = db.prepare(`UPDATE medicine_custom_prices SET unit_id = ?, quantity = ?, total_price = ?, margin_pct = ?, bhp_amount = ?, sort_order = ?, is_active = ?
        WHERE id = ? AND medicine_id = ?`).run(input.unitId, input.quantity, input.totalPrice, input.marginPct, input.bhpAmount, input.sortOrder, input.isActive, req.params.id, input.medicineId);
      if (!updated.changes) throw new Error('Harga custom tidak ditemukan');
      if (input.customerPrices) {
        db.prepare('DELETE FROM medicine_custom_price_customers WHERE custom_price_id = ?').run(req.params.id);
        const insert = db.prepare('INSERT INTO medicine_custom_price_customers (id, custom_price_id, customer_id, total_price, margin_pct, bhp_amount, inherit_parent) VALUES (?, ?, ?, ?, ?, ?, ?)');
        input.customerPrices.forEach(customer => insert.run(randomUUID(), req.params.id, customer.customerId, customer.price, customer.marginPct, customer.bhpAmount, customer.inheritParent ? 1 : 0));
      }
    })();
    const updated = medicineCustomPrices(db, input.medicineId).find(price => price.id === req.params.id);
    res.json({ success: true, data: updated });
  } catch (err: any) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || /Item|Satuan|Jumlah|Harga|Customer|Kombinasi|tidak ditemukan/i.test(String(err.message))) return res.status(400).json({ success: false, error: String(err.message) });
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.delete('/api/medicine_custom_prices/:id', (req, res) => {
  try {
    const deleted = db.prepare('DELETE FROM medicine_custom_prices WHERE id = ?').run(req.params.id);
    if (!deleted.changes) return res.status(404).json({ success: false, error: 'Harga custom tidak ditemukan' });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

// ---------------------------------------------------------------------------
// Doctors
// ---------------------------------------------------------------------------
app.get('/api/doctors', (req, res) => {
  try {
    const rows = (db.prepare('SELECT * FROM doctors').all() as Record<string, unknown>[]).map(r => toTS(r));
    res.json({ success: true, data: rows });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/doctors', (req, res) => {
  try {
    const body = { ...req.body, id: req.body.id ?? randomUUID() };
    const row = toSQL(body) as Record<string, unknown>;
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO doctors (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row);
    const inserted = db.prepare('SELECT * FROM doctors WHERE id = ?').get(row.id as string) as Record<string, unknown>;
    res.json({ success: true, data: toTS(inserted) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.put('/api/doctors/:id', (req, res) => {
  try {
    const row = toSQL(req.body) as Record<string, unknown>;
    delete row['id'];
    const setCols = Object.keys(row).map(c => `${c} = @${c}`).join(', ');
    db.prepare(`UPDATE doctors SET ${setCols} WHERE id = @_id`).run({ ...row, _id: req.params.id });
    const updated = db.prepare('SELECT * FROM doctors WHERE id = ?').get(req.params.id) as Record<string, unknown>;
    res.json({ success: true, data: toTS(updated) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.delete('/api/doctors/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM doctors WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

// ---------------------------------------------------------------------------
// Cash flows
// ---------------------------------------------------------------------------
app.get('/api/cash_flows', (req, res) => {
  return fail(res, 410, 'Gunakan /api/cash_flows/page agar hasil tetap berpaginasi', 'PAGINATION_REQUIRED');
});

app.get('/api/cash_flows/page', (req, res) => {
  try {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => { clauses.push(sql); params.push(value); };
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    const search = String(req.query.search ?? '').trim().slice(0, 120).toLocaleLowerCase();
    const type = String(req.query.type ?? 'all');
    const capital = req.query.capital === '1';
    const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
    if ((from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) return fail(res, 400, 'Filter tanggal arus kas tidak valid');
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) add("date(cf.date,'+7 hours') >= ?", from);
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) add("date(cf.date,'+7 hours') <= ?", to);
    if (type === 'Pemasukan' || type === 'Pengeluaran') add('cf.type=?', type);
    if (capital) clauses.push("cf.type='Pemasukan' AND (cf.category='Suntikan Modal' OR lower(COALESCE(cf.note,'')) LIKE '%modal%' OR lower(COALESCE(cf.note,'')) LIKE '%suntikan%')");
    if (search) { clauses.push("(lower(COALESCE(cf.note,'')) LIKE ? OR lower(COALESCE(cf.category,'')) LIKE ?)"); params.push(`%${search}%`, `%${search}%`); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(Number(req.query.pageSize) || 20)));
    const total = (db.prepare(`SELECT COUNT(*) AS total FROM cash_flows cf ${where}`).get(...params) as { total: number }).total;
    const summary = db.prepare(`SELECT COALESCE(SUM(CASE WHEN cf.type='Pemasukan' THEN cf.amount ELSE 0 END),0) AS income,
        COALESCE(SUM(CASE WHEN cf.type='Pengeluaran' THEN cf.amount ELSE 0 END),0) AS expenses
      FROM cash_flows cf ${where}`).get(...params) as { income: number; expenses: number };
    const rows = (db.prepare(`SELECT cf.* FROM cash_flows cf ${where} ORDER BY cf.date DESC,cf.id DESC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (page - 1) * pageSize) as Record<string, unknown>[]).map(row => toTS(row));
    res.json({ success: true, data: { rows, total, page, pageSize, summary: { ...summary, net: summary.income - summary.expenses } } });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.get('/api/finances/summary', (_req, res) => {
  try {
    const readSummary = db.transaction(() => {
      const multiplier = "MAX(1,COALESCE(NULLIF(ti.unit_multiplier,0),CASE WHEN lower(COALESCE(ti.unit,m.unit,''))='lusin' THEN 12 ELSE COALESCE(NULLIF(m.unit_multiplier,0),1) END))";
      const masterMultiplier = "CASE WHEN lower(COALESCE(m.unit,''))='lusin' THEN 12 ELSE MAX(1,COALESCE(m.unit_multiplier,1)) END";
      const purchase = 'COALESCE(ti.purchase_price,m.purchase_price,ti.price*0.75)';
      const purchasePerBase = `CASE WHEN ti.unit_id IS NOT NULL OR ti.pricing_mode='custom' THEN ${purchase} ELSE ${purchase}/(${masterMultiplier}) END`;
      const packageCost = `ROUND(${multiplier}*${purchasePerBase}+COALESCE(ti.bhp_amount,0))`;
      const cost = `CASE WHEN ti.profit_amount IS NOT NULL AND (ti.profit_amount<>0 OR ti.pricing_mode<>'legacy') THEN ROUND(ti.subtotal-ti.profit_amount)
        ELSE ROUND(COALESCE(ti.qty,0)*CASE WHEN ti.pricing_mode='custom' THEN MAX(1,COALESCE(ti.custom_quantity,1)) ELSE 1 END*${packageCost}) END`;
      const sales = db.prepare(`WITH item_costs AS (
          SELECT t.status,COALESCE(NULLIF(ti.item_type,''),NULLIF(m.item_type,''),'obat') AS item_type,ti.subtotal,${cost} AS cost
          FROM transactions t JOIN transaction_items ti ON ti.transaction_id=t.id LEFT JOIN medicines m ON m.id=ti.medicine_id
        )
        SELECT COALESCE(SUM(CASE WHEN status='Selesai' AND item_type<>'non_obat' THEN subtotal ELSE 0 END),0) AS sales_obat,
          COALESCE(SUM(CASE WHEN status='Selesai' AND item_type='non_obat' THEN subtotal ELSE 0 END),0) AS sales_non_obat,
          COALESCE(SUM(CASE WHEN status='Selesai' AND item_type<>'non_obat' THEN cost ELSE 0 END),0) AS hpp_obat,
          COALESCE(SUM(CASE WHEN status='Selesai' AND item_type='non_obat' THEN cost ELSE 0 END),0) AS hpp_non_obat
        FROM item_costs`).get() as Record<string, number>;
      const cash = db.prepare(`SELECT COALESCE(SUM(CASE WHEN type='Pengeluaran' THEN amount ELSE 0 END),0) AS expenses,
          COALESCE(SUM(CASE WHEN type='Pemasukan' THEN amount ELSE 0 END),0) AS income,
          COALESCE(SUM(CASE WHEN type='Pemasukan' AND (category='Suntikan Modal' OR lower(COALESCE(note,'')) LIKE '%modal%' OR lower(COALESCE(note,'')) LIKE '%suntikan%') THEN amount ELSE 0 END),0) AS additional_capital
        FROM cash_flows`).get() as Record<string, number>;
      return { lifetime: { ...sales, ...cash }, asOf: new Date().toISOString() };
    });
    res.json({ success: true, data: readSummary.deferred() });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/cash_flows', (req, res) => {
  try {
    const actor = getActor(req as AuthRequest);
    const type = req.body?.type;
    const amount = Number(req.body?.amount);
    const note = String(req.body?.note ?? '').trim();
    if ((type !== 'Pemasukan' && type !== 'Pengeluaran') || !Number.isSafeInteger(amount) || amount <= 0 || !note) {
      return fail(res, 400, 'Tipe, jumlah rupiah bulat, dan keterangan wajib diisi');
    }
    const body = { ...req.body, id: randomUUID(), type, amount, note, date: new Date().toISOString(), recordedBy: actor.name };
    const row = toSQL(body) as Record<string, unknown>;
    const cols = Object.keys(row);
    db.prepare(`INSERT INTO cash_flows (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row);
    const inserted = db.prepare('SELECT * FROM cash_flows WHERE id = ?').get(row.id as string) as Record<string, unknown>;
    res.json({ success: true, data: toTS(inserted) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.put('/api/cash_flows/:id', (req, res) => {
  try {
    const row = toSQL(req.body) as Record<string, unknown>;
    delete row['id'];
    const setCols = Object.keys(row).map(c => `${c} = @${c}`).join(', ');
    db.prepare(`UPDATE cash_flows SET ${setCols} WHERE id = @_id`).run({ ...row, _id: req.params.id });
    const updated = db.prepare('SELECT * FROM cash_flows WHERE id = ?').get(req.params.id) as Record<string, unknown>;
    res.json({ success: true, data: toTS(updated) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.delete('/api/cash_flows/:id', (req, res) => {
  try {
    db.prepare('DELETE FROM cash_flows WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

// ---------------------------------------------------------------------------
// Stock history (read-only)
// ---------------------------------------------------------------------------
app.get('/api/stock_history/page', (req, res) => {
  try {
    const baseClauses: string[] = [];
    const baseParams: unknown[] = [];
    const clauses: string[] = [];
    const params: unknown[] = [];
    const addBase = (condition: string, value: unknown) => { baseClauses.push(condition); baseParams.push(value); };
    const type = String(req.query.type ?? '');
    const itemType = String(req.query.itemType ?? 'all');
    const tax = String(req.query.tax ?? 'all');
    const search = String(req.query.search ?? '').trim().slice(0, 120).toLocaleLowerCase();
    const medicineId = String(req.query.medicineId ?? '');
    if (type === 'masuk' || type === 'keluar' || type === 'penyesuaian') addBase('sh.type=?', type);
    if (itemType === 'obat' || itemType === 'non_obat') addBase("COALESCE(sh.item_type,m.item_type,'obat')=?", itemType);
    const taxTypeSql = "COALESCE(NULLIF(sh.tax_type,''),CASE WHEN sh.note LIKE '%NON_PPN%' THEN 'NON_PPN' WHEN COALESCE(m.is_ppn_included,1)=1 AND COALESCE(m.ppn_rate,11)>0 THEN 'PPN' ELSE 'NON_PPN' END)";
    const hppSql = "COALESCE(NULLIF(sh.purchase_price,0),m.purchase_price,CASE WHEN COALESCE(m.price,0)>0 THEN ROUND(m.price*0.75) ELSE 0 END)";
    clauses.push(...baseClauses); params.push(...baseParams);
    if (tax === 'PPN' || tax === 'NON_PPN') { clauses.push(`${taxTypeSql}=?`); params.push(tax); }
    if (medicineId) { clauses.push('sh.medicine_id=?'); params.push(medicineId); }
    if (search) {
      clauses.push("(lower(sh.medicine_name) LIKE ? OR lower(sh.medicine_code) LIKE ? OR lower(COALESCE(sh.note,'')) LIKE ? OR lower(sh.user_name) LIKE ?)");
      params.push(...Array(4).fill(`%${search}%`));
    }
    const baseWhere = baseClauses.length ? `WHERE ${baseClauses.join(' AND ')}` : '';
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(Number(req.query.pageSize) || 20)));
    const total = (db.prepare(`SELECT COUNT(*) AS total FROM stock_history sh LEFT JOIN medicines m ON m.id=sh.medicine_id ${where}`).get(...params) as { total: number }).total;
    const summary = db.prepare(`SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN ${taxTypeSql}='PPN' THEN 1 ELSE 0 END),0) AS ppn_count,
        COALESCE(SUM(CASE WHEN ${taxTypeSql}='NON_PPN' THEN 1 ELSE 0 END),0) AS non_ppn_count,
        COALESCE(SUM(CASE WHEN ${taxTypeSql}='PPN' THEN sh.amount ELSE 0 END),0) AS ppn_qty,
        COALESCE(SUM(CASE WHEN ${taxTypeSql}='NON_PPN' THEN sh.amount ELSE 0 END),0) AS non_ppn_qty,
        COALESCE(SUM(CASE WHEN ${taxTypeSql}='PPN' THEN ${hppSql}*sh.amount ELSE 0 END),0) AS ppn_hpp,
        COALESCE(SUM(CASE WHEN ${taxTypeSql}='NON_PPN' THEN ${hppSql}*sh.amount ELSE 0 END),0) AS non_ppn_hpp,
        COALESCE(SUM(CASE WHEN ${taxTypeSql}='PPN' THEN CASE WHEN sh.ppn_amount>0 THEN sh.ppn_amount ELSE ROUND((${hppSql}-${hppSql}/1.11)*sh.amount) END ELSE 0 END),0) AS ppn_input
      FROM stock_history sh LEFT JOIN medicines m ON m.id=sh.medicine_id ${baseWhere}`).get(...baseParams) as Record<string, number | null>;
    const rows = db.prepare(`SELECT sh.* FROM stock_history sh LEFT JOIN medicines m ON m.id=sh.medicine_id ${where}
      ORDER BY sh.updated_at DESC,sh.date DESC,sh.id DESC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (page - 1) * pageSize) as Record<string, unknown>[];
    res.json({ success: true, data: { rows: rows.map(row => { const value = toTS(row); value.user = value.userName; delete value.userName; return value; }), total, page, pageSize, summary } });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.get('/api/stock_history', (req, res) => {
  return fail(res, 410, 'Gunakan /api/stock_history/page agar hasil tetap berpaginasi', 'PAGINATION_REQUIRED');
});

app.post('/api/stock_history', (req, res) => {
  return fail(res, 410, 'Riwayat stok hanya dapat dibuat oleh operasi inventory atomik', 'JOURNAL_IS_SERVER_MANAGED');
});

// ---------------------------------------------------------------------------
// Routes: Settings
// ---------------------------------------------------------------------------

app.get('/api/settings', (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown> | undefined;
    // Return empty object when no settings row yet — AppContext treats empty DB as needing seed
    res.json({ success: true, data: row ? toTS(row) : {} });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.put('/api/settings', (req, res) => {
  try {
    const data = toSQL(req.body) as Record<string, unknown>;
    data['id'] = 1; // always force id=1
    const cols = Object.keys(data);
    const stmt = db.prepare(
      `INSERT OR REPLACE INTO settings (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`
    );
    stmt.run(data);
    const row = db.prepare('SELECT * FROM settings WHERE id = 1').get() as Record<string, unknown>;
    res.json({ success: true, data: toTS(row) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

// ---------------------------------------------------------------------------
// Routes: Users
// ---------------------------------------------------------------------------

app.get('/api/users', (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM users').all() as Record<string, unknown>[];
    res.json({ success: true, data: rows.map(publicUser) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/users', (req, res) => {
  try {
    const b = { ...req.body, id: req.body.id ?? randomUUID() };
    if (!b.name?.trim()) return res.status(400).json({ success: false, error: 'Name tidak boleh kosong' });
    if (!b.username?.trim()) return res.status(400).json({ success: false, error: 'Username tidak boleh kosong' });
    if (!b.password?.trim()) return res.status(400).json({ success: false, error: 'Password tidak boleh kosong' });
    if (!['admin', 'kasir'].includes(b.role)) return res.status(400).json({ success: false, error: 'Role harus admin atau kasir' });

    const data = toSQL({ ...b, password: hashPassword(String(b.password)), role: b.role, isSuperAdmin: false }) as Record<string, unknown>;
    const cols = Object.keys(data);
    db.prepare(`INSERT INTO users (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(data);
    const row = db.prepare('SELECT * FROM users WHERE id = @id').get({ id: data['id'] }) as Record<string, unknown>;
    res.json({ success: true, data: publicUser(row) });
  } catch (err: any) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(400).json({ success: false, error: 'Username sudah digunakan' });
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.put('/api/users/:id', (req, res) => {
  try {
    const b = req.body;
    if (b.name !== undefined && !b.name?.trim()) return res.status(400).json({ success: false, error: 'Name tidak boleh kosong' });
    if (b.username !== undefined && !b.username?.trim()) return res.status(400).json({ success: false, error: 'Username tidak boleh kosong' });
    if (b.password !== undefined && !b.password?.trim()) return res.status(400).json({ success: false, error: 'Password tidak boleh kosong' });
    if (b.role !== undefined && !['admin', 'kasir'].includes(b.role)) return res.status(400).json({ success: false, error: 'Role harus admin atau kasir' });

    const safeBody = { ...b };
    delete safeBody.isSuperAdmin;
    if (safeBody.password !== undefined) safeBody.password = hashPassword(String(safeBody.password));
    const data = toSQL(safeBody) as Record<string, unknown>;
    delete data['id']; // don't overwrite PK
    const setCols = Object.keys(data).map(c => `${c} = @${c}`).join(', ');
    db.prepare(`UPDATE users SET ${setCols} WHERE id = @_id`).run({ ...data, _id: req.params.id });
    const row = db.prepare('SELECT * FROM users WHERE id = @id').get({ id: req.params.id }) as Record<string, unknown> | undefined;
    if (!row) return res.status(404).json({ success: false, error: 'User tidak ditemukan' });
    res.json({ success: true, data: publicUser(row) });
  } catch (err: any) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(400).json({ success: false, error: 'Username sudah digunakan' });
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.delete('/api/users/:id', async (req, res) => {
  try {
    const removeOrDeactivate = db.transaction(() => {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
      if (!user) throw httpError('User tidak ditemukan', 404);
      if (user['is_super_admin'] === 1) throw httpError('Super admin tidak dapat dihapus', 400);
      const adminCount = (db.prepare("SELECT COUNT(*) AS count FROM users WHERE role='admin'").get() as { count: number }).count;
      if (user['role'] === 'admin' && adminCount <= 1) throw httpError('Tidak dapat menghapus admin terakhir', 400);
      const hasInventoryAudit = (db.prepare('SELECT COUNT(*) AS count FROM inventory_operations WHERE actor_user_id = ?').get(req.params.id) as { count: number }).count > 0;
      if (hasInventoryAudit) {
        db.prepare("UPDATE users SET status='nonaktif' WHERE id=?").run(req.params.id);
        db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(req.params.id);
      } else {
        db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);
      }
    });
    await withWriteRetry(() => removeOrDeactivate.immediate());
    res.json({ success: true });
  } catch (err: any) {
    console.error(err);
    const status = err.statusCode ?? (String(err.code ?? '').startsWith('SQLITE_BUSY') || err.code === 'DATABASE_BUSY' ? 503 : 500);
    fail(res, status, String(err.message), err.code);
  }
});

// ---------------------------------------------------------------------------
// Routes: Medicines
// ---------------------------------------------------------------------------

app.get('/api/medicines/catalog', (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM medicines ORDER BY updated_at DESC, id DESC').all() as Record<string, unknown>[];
    res.json({ success: true, data: rows.map(row => toTS(row)) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.get('/api/medicines', (req, res) => {
  try {
    const rows = db.prepare('SELECT * FROM medicines ORDER BY updated_at DESC, id DESC').all() as Record<string, unknown>[];
    const details = loadMedicineDetails(db, rows);
    res.json({ success: true, data: rows.map(r => medicineResponse(db, r, details)) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/medicines/details', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.filter((id: unknown) => typeof id === 'string' && id.trim()).map((id: string) => id.trim()))] : [];
    if (!ids.length || ids.length > 100) return fail(res, 400, 'Pilih 1 sampai 100 ID barang per batch');
    const rows = db.prepare(`SELECT * FROM medicines WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY updated_at DESC,id DESC`).all(...ids) as Record<string, unknown>[];
    const details = loadMedicineDetails(db, rows, true);
    res.json({ success: true, data: rows.map(row => medicineResponse(db, row, details)) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.get('/api/medicines/:id', (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM medicines WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!row) return res.status(404).json({ success: false, error: 'Obat tidak ditemukan' });
    res.json({ success: true, data: medicineResponse(db, row) });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/medicines', async (req, res) => {
  const b = { ...req.body, id: req.body.id ?? randomUUID() };
  if (!validOperationId(b.operationId)) return fail(res, 400, 'operationId UUID wajib diisi');
  if (!b.name?.trim()) return fail(res, 400, 'Name tidak boleh kosong');
  if (!b.code?.trim()) return fail(res, 400, 'Code tidak boleh kosong');
  if (!b.category?.trim()) return fail(res, 400, 'Category tidak boleh kosong');
  if (!b.unit?.trim()) return fail(res, 400, 'Unit tidak boleh kosong');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.expiredDate ?? '')) return fail(res, 400, 'expired_date harus format YYYY-MM-DD');
  if (typeof b.price !== 'number' || b.price < 0) return fail(res, 400, 'Price harus >= 0');
  if (!Number.isSafeInteger(Number(b.stock ?? 0)) || Number(b.stock ?? 0) < 0) return fail(res, 400, 'Stok awal harus bilangan bulat tidak negatif');
  if (b.marginPct !== undefined && (!Number.isFinite(Number(b.marginPct)) || Number(b.marginPct) < 0)) return fail(res, 400, 'Margin harga normal harus >= 0');
  const { units: rawUnits, customPrices: rawCustomPrices, normalCustomerPrices: rawNormalCustomerPrices, customerPrices: _customerPrices, operationId: _operationId, ...medicineBody } = b;
  const data = toSQL(medicineBody) as Record<string, unknown>;
  await executeOperation(req, res, 'medicine_create', ({ operationId, actor }) => {
    const cols = Object.keys(data);
    db.prepare(`INSERT INTO medicines (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(data);
    saveMedicineUnits(db, String(data.id), rawUnits, b);
    saveNormalCustomerPrices(db, String(data.id), rawNormalCustomerPrices);
    saveCustomPrices(db, String(data.id), rawCustomPrices);
    const row = db.prepare('SELECT * FROM medicines WHERE id = ?').get(data.id) as Record<string, unknown>;
    const movements: Record<string, unknown>[] = [];
    const initialStock = Number(row.stock ?? 0);
    if (initialStock > 0) {
      const historyId = randomUUID();
      const date = new Date().toISOString();
      db.prepare(`INSERT INTO stock_history (id,medicine_id,medicine_code,medicine_name,type,amount,prev_stock,new_stock,date,note,user_name,item_type,purchase_price,selling_price,operation_id,actor_user_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(historyId,row.id,row.code,row.name,'masuk',initialStock,0,initialStock,date,'Stok awal barang baru',actor.name,row.item_type ?? 'obat',row.purchase_price ?? 0,row.price ?? 0,operationId,actor.id);
      const history = db.prepare('SELECT * FROM stock_history WHERE id=?').get(historyId) as Record<string, unknown>;
      const historyResponse = toTS(history); historyResponse.user = historyResponse.userName; delete historyResponse.userName;
      movements.push({ medicineId: row.id, amount: initialStock, prevStock: 0, newStock: initialStock, revision: row.revision, stockHistoryId: historyId, stockHistory: historyResponse });
    }
    return { ...medicineResponse(db,row), movements };
  });
});

app.put('/api/medicines/:id', async (req, res) => {
  const b = req.body as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(b, 'stock')) return fail(res, 400, 'Stok hanya dapat diubah melalui stockAdjustment atau API penyesuaian');
  if (!validOperationId(b.operationId)) return fail(res, 400, 'operationId UUID wajib diisi');
  if (!Number.isSafeInteger(Number(b.expectedRevision))) return fail(res, 400, 'expectedRevision wajib berupa bilangan bulat');
  if (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim())) return fail(res, 400, 'Name tidak boleh kosong');
  if (b.code !== undefined && (typeof b.code !== 'string' || !b.code.trim())) return fail(res, 400, 'Code tidak boleh kosong');
  if (b.category !== undefined && (typeof b.category !== 'string' || !b.category.trim())) return fail(res, 400, 'Category tidak boleh kosong');
  if (b.unit !== undefined && (typeof b.unit !== 'string' || !b.unit.trim())) return fail(res, 400, 'Unit tidak boleh kosong');
  if (b.expiredDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.expiredDate))) return fail(res, 400, 'expired_date harus format YYYY-MM-DD');
  if (b.price !== undefined && (typeof b.price !== 'number' || b.price < 0)) return fail(res, 400, 'Price harus >= 0');
  if (b.marginPct !== undefined && (!Number.isFinite(Number(b.marginPct)) || Number(b.marginPct) < 0)) return fail(res, 400, 'Margin harga normal harus >= 0');
  const stockAdjustment = b.stockAdjustment as Record<string, unknown> | undefined;
  const { units: rawUnits, customPrices: rawCustomPrices, normalCustomerPrices: rawNormalCustomerPrices, customerPrices: _customerPrices,
    expectedRevision: _revision, operationId: _operationId, stockAdjustment: _stockAdjustment, ...medicineBody } = b;
  const data = toSQL(medicineBody) as Record<string, unknown>;
  delete data.id; delete data.updated_at; delete data.revision;
  await executeOperation(req, res, 'medicine_update', ({ operationId, actor }) => {
    const existing = db.prepare('SELECT * FROM medicines WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
    if (!existing) throw httpError('Obat tidak ditemukan', 404);
    const expectedRevision = Number(b.expectedRevision);
    if (Number(existing.revision ?? 1) !== expectedRevision) throw httpError('Data barang berubah sejak form dibuka', 409, 'STALE_REVISION');
    let newStock: number | undefined;
    let previousStock = Number(existing.stock);
    let note = '';
    if (stockAdjustment) {
      newStock = Number(stockAdjustment.newStock);
      note = String(stockAdjustment.note ?? '').trim();
      if (!Number.isSafeInteger(newStock) || newStock < 0 || !note) throw httpError('Penyesuaian stok memerlukan jumlah dan alasan yang valid');
    }
    const existingCustomCustomerInheritance = new Map<string, boolean>(
      (db.prepare(`SELECT p.custom_price_id, p.customer_id, p.inherit_parent
        FROM medicine_custom_price_customers p JOIN medicine_custom_prices cp ON cp.id = p.custom_price_id
        WHERE cp.medicine_id = ?`).all(req.params.id) as Array<{ custom_price_id: string; customer_id: string; inherit_parent?: number }>)
        .map(row => [`${row.custom_price_id}|${row.customer_id}`, Number(row.inherit_parent) === 1]),
    );
    const setCols = Object.keys(data).map(column => `${column} = @${column}`).join(', ');
    const newRevision = expectedRevision + 1;
    const update = db.prepare(`UPDATE medicines SET ${setCols ? `${setCols},` : ''}
      ${newStock === undefined ? '' : 'stock=@stock,'} revision=revision+1,updated_at=@updated_at
      WHERE id=@_id AND revision=@_revision`);
    const changed = update.run({ ...data, ...(newStock === undefined ? {} : { stock: newStock }), _id: req.params.id, _revision: expectedRevision, updated_at: new Date().toISOString() });
    if (changed.changes !== 1) throw httpError('Data barang berubah sejak form dibuka', 409, 'STALE_REVISION');
    if (Array.isArray(rawUnits)) saveMedicineUnits(db, req.params.id, rawUnits, { ...toTS(existing), ...b });
    else if (Object.prototype.hasOwnProperty.call(b, 'purchasePrice')) normalizeMedicinePurchasePrices(db, req.params.id, Number(b.purchasePrice) || 0);
    saveNormalCustomerPrices(db, req.params.id, rawNormalCustomerPrices);
    saveCustomPrices(db, req.params.id, rawCustomPrices, existingCustomCustomerInheritance);
    const movements: Record<string, unknown>[] = [];
    if (newStock !== undefined && newStock !== previousStock) {
      const historyId = randomUUID();
      const date = new Date().toISOString();
      db.prepare(`INSERT INTO stock_history (id,medicine_id,medicine_code,medicine_name,type,amount,prev_stock,new_stock,date,note,user_name,item_type,no_batch,operation_id,actor_user_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(historyId,existing.id,data.code ?? existing.code,data.name ?? existing.name,'penyesuaian',newStock-previousStock,previousStock,newStock,date,note,actor.name,data.item_type ?? existing.item_type, data.no_batch ?? existing.no_batch,operationId,actor.id);
      movements.push({ medicineId: existing.id, amount: newStock - previousStock, prevStock: previousStock, newStock, revision: newRevision, stockHistoryId: historyId });
    }
    const row = db.prepare('SELECT * FROM medicines WHERE id = ?').get(req.params.id) as Record<string, unknown>;
    return { ...medicineResponse(db,row), movements };
  });
});

app.delete('/api/medicines/:id', (req, res) => {
  try {
    const medicine = db.prepare('SELECT * FROM medicines WHERE id = @id').get({ id: req.params.id }) as Record<string, unknown> | undefined;
    if (!medicine) return res.status(404).json({ success: false, error: 'Obat tidak ditemukan' });

    const inTrxItems = (db.prepare('SELECT COUNT(*) as cnt FROM transaction_items WHERE medicine_id = @id').get({ id: req.params.id }) as { cnt: number }).cnt;
    const inStockHistory = (db.prepare('SELECT COUNT(*) as cnt FROM stock_history WHERE medicine_id = @id').get({ id: req.params.id }) as { cnt: number }).cnt;

    if (Number(medicine.stock) > 0 || inTrxItems > 0 || inStockHistory > 0) {
      // Soft delete — referenced elsewhere
      db.prepare('UPDATE medicines SET is_active = 0, revision=revision+1, updated_at = @updated_at WHERE id = @id')
        .run({ id: req.params.id, updated_at: new Date().toISOString() });
    } else {
      db.prepare('DELETE FROM medicines WHERE id = @id').run({ id: req.params.id });
    }
    res.json({ success: true });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

const TRANSACTION_WITH_ITEMS_SELECT = `
  SELECT t.*,
    ti.medicine_id AS ti_medicine_id, ti.medicine_code AS ti_medicine_code,
    ti.medicine_name AS ti_medicine_name, ti.unit AS ti_unit,
    ti.price AS ti_price, ti.qty AS ti_qty, ti.subtotal AS ti_subtotal,
    ti.is_ppn AS ti_is_ppn, ti.ppn_rate AS ti_ppn_rate,
    ti.item_type AS ti_item_type, ti.unit_multiplier AS ti_unit_multiplier,
    ti.unit_id AS ti_unit_id,
    ti.purchase_price AS ti_purchase_price, ti.no_batch AS ti_no_batch,
    ti.customer_id AS ti_customer_id, ti.customer_name AS ti_customer_name,
    ti.price_source AS ti_price_source,
    ti.pricing_mode AS ti_pricing_mode, ti.custom_price_id AS ti_custom_price_id,
    ti.custom_quantity AS ti_custom_quantity, ti.custom_unit AS ti_custom_unit,
    ti.custom_total_price AS ti_custom_total_price,
    ti.margin_pct AS ti_margin_pct, ti.bhp_amount AS ti_bhp_amount,
    ti.profit_amount AS ti_profit_amount
  FROM transactions t
  LEFT JOIN transaction_items ti ON ti.transaction_id = t.id
`;

function transactionFromJoinedRows(rows: Record<string, unknown>[]): Record<string, unknown> | null {
  if (!rows.length) return null;
  const headerRow = Object.fromEntries(Object.entries(rows[0]).filter(([k]) => !k.startsWith('ti_')));
  const tx: Record<string, unknown> = { ...toTS(headerRow), items: [] };
  for (const row of rows) {
    if (row.ti_medicine_id) {
      (tx.items as unknown[]).push(toTS({
        medicine_id: row.ti_medicine_id, medicine_code: row.ti_medicine_code,
        medicine_name: row.ti_medicine_name, unit: row.ti_unit,
        price: row.ti_price, qty: row.ti_qty, subtotal: row.ti_subtotal,
        is_ppn: row.ti_is_ppn, ppn_rate: row.ti_ppn_rate,
        item_type: row.ti_item_type, unit_multiplier: row.ti_unit_multiplier,
        unit_id: row.ti_unit_id,
        purchase_price: row.ti_purchase_price, no_batch: row.ti_no_batch,
        customer_id: row.ti_customer_id, customer_name: row.ti_customer_name, price_source: row.ti_price_source,
         pricing_mode: row.ti_pricing_mode, custom_price_id: row.ti_custom_price_id,
         custom_quantity: row.ti_custom_quantity, custom_unit: row.ti_custom_unit,
         custom_total_price: row.ti_custom_total_price,
         margin_pct: row.ti_margin_pct, bhp_amount: row.ti_bhp_amount,
         profit_amount: row.ti_profit_amount,
      }, { stripId: true }));
    }
  }
  return tx;
}

// Fetch large report ranges in batches instead of one SQL query per transaction.
function fetchTransactionsWithItems(ids: string[]): Record<string, unknown>[] {
  const transactions = new Map<string, Record<string, unknown>>();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    const rows = db.prepare(`${TRANSACTION_WITH_ITEMS_SELECT} WHERE t.id IN (${batch.map(() => '?').join(',')}) ORDER BY t.date DESC,t.id DESC`)
      .all(...batch) as Record<string, unknown>[];
    const rowsByTransaction = new Map<string, Record<string, unknown>[]>();
    rows.forEach(row => {
      const id = String(row['id']);
      const transactionRows = rowsByTransaction.get(id) ?? [];
      transactionRows.push(row);
      rowsByTransaction.set(id, transactionRows);
    });
    rowsByTransaction.forEach((transactionRows, id) => {
      const transaction = transactionFromJoinedRows(transactionRows);
      if (transaction) transactions.set(id, transaction);
    });
  }
  return ids.map(id => transactions.get(id)).filter((transaction): transaction is Record<string, unknown> => Boolean(transaction));
}

// Helper: fetch a transaction with its items by id
function fetchTransactionWithItems(id: string): Record<string, unknown> | null {
  const rows = db.prepare(`${TRANSACTION_WITH_ITEMS_SELECT} WHERE t.id = ?`).all(id) as Record<string, unknown>[];
  return transactionFromJoinedRows(rows);
}

app.get('/api/dashboard/summary', (req, res) => {
  try {
    const from = String(req.query.from ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return fail(res, 400, 'Tanggal mulai tidak valid');
    const jakartaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const totals = db.prepare(`SELECT COUNT(*) AS transaction_count,
        SUM(CASE WHEN status='Selesai' THEN 1 ELSE 0 END) AS completed_count,
        SUM(CASE WHEN status='Selesai' AND is_prescription=1 THEN 1 ELSE 0 END) AS prescription_count
      FROM transactions`).get() as Record<string, number | null>;
    const daily = db.prepare(`SELECT date(t.date,'+7 hours') AS day,
        COUNT(*) AS transactions_count, SUM(t.total_amount) AS revenue,
        SUM(COALESCE(i.items_count,0)) AS items_count
      FROM transactions t
      LEFT JOIN (SELECT transaction_id, SUM(qty * COALESCE(unit_multiplier,1) * CASE WHEN pricing_mode='custom' THEN COALESCE(custom_quantity,1) ELSE 1 END) AS items_count
        FROM transaction_items GROUP BY transaction_id) i ON i.transaction_id=t.id
      WHERE t.status='Selesai' AND date(t.date,'+7 hours') BETWEEN ? AND ?
      GROUP BY date(t.date,'+7 hours') ORDER BY day`).all(from, jakartaToday) as Array<Record<string, unknown>>;
    const hourly = db.prepare(`SELECT strftime('%H',t.date,'+7 hours') AS hour, COUNT(*) AS transactions_count, SUM(t.total_amount) AS revenue,
        SUM(COALESCE(i.items_count,0)) AS items_count
      FROM transactions t LEFT JOIN (SELECT transaction_id, SUM(qty * COALESCE(unit_multiplier,1) * CASE WHEN pricing_mode='custom' THEN COALESCE(custom_quantity,1) ELSE 1 END) AS items_count
        FROM transaction_items GROUP BY transaction_id) i ON i.transaction_id=t.id
      WHERE t.status='Selesai' AND date(t.date,'+7 hours')=? GROUP BY hour ORDER BY hour`).all(jakartaToday) as Array<Record<string, unknown>>;
    const recent = (db.prepare('SELECT id FROM transactions ORDER BY date DESC,id DESC LIMIT 5').all() as Array<{ id: string }>)
      .map(row => fetchTransactionWithItems(row.id)).filter((row): row is Record<string, unknown> => Boolean(row));
    res.json({ success: true, data: { ...totals, daily, hourly, recent } });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.get('/api/transactions', (_req, res) => {
  return fail(res, 410, 'Gunakan /api/transactions/page agar hasil tetap berpaginasi', 'PAGINATION_REQUIRED');
});

app.get('/api/transactions/page', (req, res) => {
  try {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const add = (condition: string, value: unknown) => { clauses.push(condition); params.push(value); };
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    const search = String(req.query.search ?? '').trim().slice(0, 120);
    const status = String(req.query.status ?? 'all');
    const method = String(req.query.method ?? 'all');
    const cashier = String(req.query.cashier ?? 'all');
    const tax = String(req.query.tax ?? 'all');
    const prescription = String(req.query.prescription ?? 'all');
    const doctor = String(req.query.doctor ?? 'all');
    const customer = String(req.query.customer ?? 'all');
    const doctorId = String(req.query.doctorId ?? '');
    const customerId = String(req.query.customerId ?? '');
    const medicineId = String(req.query.medicineId ?? '');
    const itemType = String(req.query.itemType ?? 'all');
    const taxTypeSql = "COALESCE(NULLIF(t.tax_type,''), CASE WHEN COALESCE(t.ppn_amount,0)>0 OR COALESCE(t.ppn_rate,0)>0 THEN 'PPN' ELSE 'NON_PPN' END)";
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) add("date(t.date,'+7 hours') >= ?", from);
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) add("date(t.date,'+7 hours') <= ?", to);
    if (search) { clauses.push('(lower(t.trx_no) LIKE ? OR lower(t.customer_name) LIKE ? OR lower(t.doctor_name) LIKE ? OR lower(t.cashier_name) LIKE ?)'); params.push(...Array(4).fill(`%${search.toLocaleLowerCase()}%`)); }
    if (status === 'Selesai' || status === 'Dibatalkan') add('t.status = ?', status);
    if (['Tunai', 'QRIS', 'Transfer'].includes(method)) add('t.payment_method = ?', method);
    if (cashier && cashier !== 'all') add('lower(t.cashier_name) = ?', cashier.toLocaleLowerCase());
    if (doctor && doctor !== 'all') add('lower(t.doctor_name) = ?', doctor.toLocaleLowerCase());
    if (customer && customer !== 'all') add('lower(t.customer_name) = ?', customer.toLocaleLowerCase());
    if (doctorId) add('t.doctor_id = ?', doctorId);
    if (customerId) add('t.customer_id = ?', customerId);
    if (medicineId) { clauses.push('EXISTS (SELECT 1 FROM transaction_items filter_ti WHERE filter_ti.transaction_id=t.id AND filter_ti.medicine_id=?)'); params.push(medicineId); }
    if (itemType === 'obat' || itemType === 'non_obat') {
      clauses.push("EXISTS (SELECT 1 FROM transaction_items filter_ti LEFT JOIN medicines filter_m ON filter_m.id=filter_ti.medicine_id WHERE filter_ti.transaction_id=t.id AND COALESCE(NULLIF(filter_ti.item_type,''),NULLIF(filter_m.item_type,''),'obat')=?)");
      params.push(itemType);
    }
    if (tax === 'PPN' || tax === 'NON_PPN') add(`${taxTypeSql} = ?`, tax);
    if (prescription === 'resep') clauses.push('t.is_prescription = 1');
    if (prescription === 'non-resep') clauses.push('t.is_prescription = 0');
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Math.floor(Number(req.query.pageSize) || 20)));
    const total = (db.prepare(`SELECT COUNT(*) AS total FROM transactions t ${where}`).get(...params) as { total: number }).total;
    const summary = db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN t.status='Selesai' THEN t.total_amount ELSE 0 END),0) AS total_sales,
        COALESCE(SUM(CASE WHEN t.status='Selesai' AND t.is_prescription=1 THEN t.total_amount ELSE 0 END),0) AS prescription_sales,
        COALESCE(SUM(CASE WHEN t.status='Selesai' AND ${taxTypeSql}='PPN' THEN t.ppn_amount ELSE 0 END),0) AS total_ppn,
        COALESCE(SUM(CASE WHEN t.status='Selesai' AND ${taxTypeSql}='NON_PPN' THEN t.total_amount ELSE 0 END),0) AS total_non_ppn,
        SUM(CASE WHEN t.status='Selesai' THEN 1 ELSE 0 END) AS completed_count,
        SUM(CASE WHEN t.status='Selesai' AND t.is_prescription=1 THEN 1 ELSE 0 END) AS prescription_count,
        SUM(CASE WHEN t.status='Dibatalkan' THEN 1 ELSE 0 END) AS cancelled_count
      FROM transactions t ${where}`).get(...params) as Record<string, number | null>;
    const ids = (db.prepare(`SELECT t.id FROM transactions t ${where} ORDER BY t.date DESC,t.id DESC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (page - 1) * pageSize) as Array<{ id: string }>).map(row => row.id);
    const rows = ids.map(fetchTransactionWithItems).filter((row): row is Record<string, unknown> => Boolean(row));
    res.json({ success: true, data: { rows, total, page, pageSize, summary } });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.get('/api/reports/snapshot', (req, res) => {
  const from = String(req.query.from ?? '');
  const to = String(req.query.to ?? '');
  const includeHistory = req.query.history !== '0';
  const status = String(req.query.status ?? '');
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!validDate(from) || !validDate(to) || from > to) return fail(res, 400, 'Rentang tanggal snapshot tidak valid');
  if (status && !['Selesai', 'Dibatalkan'].includes(status)) return fail(res, 400, 'Status snapshot tidak valid');
  try {
    const readSnapshot = db.transaction(() => {
      const asOf = new Date().toISOString();
      const transactionIds = (db.prepare(`SELECT id FROM transactions WHERE date(date,'+7 hours') BETWEEN ? AND ? ${status ? 'AND status=?' : ''} ORDER BY date DESC,id DESC`).all(...(status ? [from, to, status] : [from, to])) as Array<{ id: string }>).map(row => row.id);
      const transactions = fetchTransactionsWithItems(transactionIds);
      const stockHistory = includeHistory ? (db.prepare("SELECT * FROM stock_history WHERE date(date,'+7 hours') BETWEEN ? AND ? ORDER BY updated_at DESC,date DESC,id DESC").all(from, to) as Record<string, unknown>[]).map(row => {
        const value = toTS(row); value.user = value.userName; delete value.userName; return value;
      }) : [];
      const cashFlows = (db.prepare("SELECT * FROM cash_flows WHERE date(date,'+7 hours') BETWEEN ? AND ? ORDER BY date DESC,id DESC").all(from, to) as Record<string, unknown>[]).map(row => toTS(row));
      return { from, to, asOf, transactions, stockHistory, cashFlows };
    });
    res.json({ success: true, data: readSnapshot.deferred() });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

app.post('/api/transactions', async (req, res) => {
  try {
    const body = req.body as Record<string, unknown>;
    const items = Array.isArray(body.items) ? body.items as Record<string, unknown>[] : [];
    if (!items.length) throw httpError('Transaksi harus memiliki minimal satu barang');
    if (!validOperationId(body.operationId)) throw httpError('operationId UUID wajib diisi');
    const operationId = body.operationId;
    const actor = getActor(req as AuthRequest);
    const businessPayload = { ...body };
    delete businessPayload.operationId;
    const hash = payloadHash(businessPayload);
    // User identity, clock and invoice counter are owned by the server.
    const headerInput = Object.fromEntries(Object.entries(body).filter(([k]) => !['items','operationId','id','trxNo','date','cashierName','cashierUsername','status','cancelledBy','cancelledAt'].includes(k)));
    const rawSubtotal = items.reduce((sum, item) => sum + Number(item.subtotal ?? 0), 0);
    const isPrescription = booleanValue(body.isPrescription, false);
    const markupRate = isPrescription ? Number(body.prescriptionMarkupRate ?? 0) : 0;
    const racikanFee = isPrescription ? Number(body.prescriptionRacikanFee ?? 0) : 0;
    if (!Number.isFinite(rawSubtotal) || rawSubtotal < 0 || !Number.isFinite(markupRate) || markupRate < 0 || !Number.isFinite(racikanFee) || racikanFee < 0) {
      throw httpError('Nilai transaksi tidak valid');
    }
    const subtotalWithFees = rawSubtotal + Math.round(rawSubtotal * markupRate / 100) + racikanFee;
    const requestedTaxType = body.taxType === 'NON_PPN' ? 'NON_PPN' : 'PPN';
    const taxRate = requestedTaxType === 'PPN' ? Number(body.ppnRate ?? 11) : 0;
    const ppnIncluded = booleanValue(body.isPpnIncluded, true);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw httpError('Tarif PPN tidak valid');
    const ppnSubtotal = items.filter(item => item.isPpn !== false).reduce((sum, item) => sum + Number(item.subtotal ?? 0), 0);
    const ppnBase = rawSubtotal > 0 ? Math.round(subtotalWithFees * ppnSubtotal / rawSubtotal) : 0;
    const nonPpnBase = subtotalWithFees - ppnBase;
    let dppAmount = subtotalWithFees;
    let ppnAmount = 0;
    let totalAmount = subtotalWithFees;
    if (requestedTaxType === 'PPN' && taxRate > 0) {
      if (ppnIncluded) {
        const ppnDpp = Math.round(ppnBase / (1 + taxRate / 100));
        ppnAmount = ppnBase - ppnDpp;
        dppAmount = ppnDpp + nonPpnBase;
      } else {
        ppnAmount = Math.round(ppnBase * taxRate / 100);
        totalAmount += ppnAmount;
      }
    }
    const finalTaxType = requestedTaxType === 'PPN' && ppnAmount > 0 ? 'PPN' : 'NON_PPN';
    const paymentAmount = Number(body.paymentAmount ?? 0);
    if (!Number.isFinite(paymentAmount) || paymentAmount < totalAmount) throw httpError('Pembayaran kurang dari total transaksi');
    headerInput.totalAmount = totalAmount;
    headerInput.paymentAmount = paymentAmount;
    headerInput.changeAmount = Math.max(0, paymentAmount - totalAmount);
    headerInput.prescriptionMarkupRate = markupRate;
    headerInput.prescriptionMarkupAmount = isPrescription ? Math.round(rawSubtotal * markupRate / 100) : 0;
    headerInput.prescriptionRacikanFee = racikanFee;
    headerInput.isPrescription = isPrescription;
    headerInput.taxType = finalTaxType;
    headerInput.ppnRate = finalTaxType === 'PPN' ? taxRate : 0;
    headerInput.dppAmount = dppAmount;
    headerInput.ppnAmount = ppnAmount;
    headerInput.isPpnIncluded = ppnIncluded;
    headerInput.id = randomUUID();
    headerInput.date = new Date().toISOString();
    headerInput.cashierName = actor.name;
    headerInput.cashierUsername = actor.username;
    headerInput.status = 'Selesai';
    headerInput.operationId = operationId;
    const customerIds = [...new Set(items.filter(item => item['priceSource'] === 'customer' && item['customerId']).map(item => String(item['customerId'])))];
    if (customerIds.length > 1) throw new Error('Satu transaksi tidak dapat memakai lebih dari satu customer harga khusus');
    const customerPricedItem = items.find(item => item['priceSource'] === 'customer' && item['customerId']);
    if (customerPricedItem) {
      const customer = db.prepare("SELECT id, name, member_no FROM customers WHERE id = ? AND status = 'Aktif'").get(customerPricedItem['customerId']) as { id: string; name: string; member_no: string } | undefined;
      if (!customer) throw new Error('Customer harga khusus tidak aktif atau tidak ditemukan');
      if (headerInput.customerId && headerInput.customerId !== customer.id) throw new Error('Customer transaksi harus mengikuti customer pemilik harga khusus');
      headerInput.customerId = customer.id;
      headerInput.customerName = customer.name;
      headerInput.customerMemberNo = customer.member_no;
    }
    const headerRow = toSQL(headerInput) as Record<string, unknown>;

    const runCreate = db.transaction((payload: { header: Record<string, unknown>; items: Record<string, unknown>[]; operationId: string; actor: AuthenticatedUser; hash: string }) => {
      const previous = db.prepare('SELECT actor_user_id,payload_hash,result_json FROM inventory_operations WHERE id = ?').get(payload.operationId) as Record<string, unknown> | undefined;
      if (previous) {
        if (previous.actor_user_id !== payload.actor.id || previous.payload_hash !== payload.hash) throw httpError('operationId sudah dipakai untuk payload lain', 409, 'IDEMPOTENCY_CONFLICT');
        return JSON.parse(String(previous.result_json)) as Record<string, unknown>;
      }
      const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      const day = `${dateParts.find(part => part.type === 'year')?.value}-${dateParts.find(part => part.type === 'month')?.value}-${dateParts.find(part => part.type === 'day')?.value}`;
      db.prepare('INSERT OR IGNORE INTO transaction_counters (day,last_number) VALUES (?,0)').run(day);
      const prefix = `TRX-${day.replace(/-/g, '')}-`;
      const legacyMaximum = (db.prepare(`SELECT COALESCE(MAX(CAST(substr(trx_no, length(?) + 1) AS INTEGER)),0) AS maximum
        FROM transactions WHERE trx_no LIKE ? || '%'`).get(prefix, prefix) as { maximum: number }).maximum;
      db.prepare('UPDATE transaction_counters SET last_number = MAX(last_number, ?) + 1 WHERE day = ?').run(legacyMaximum, day);
      const serial = (db.prepare('SELECT last_number FROM transaction_counters WHERE day = ?').get(day) as { last_number: number }).last_number;
      payload.header['trx_no'] = `TRX-${day.replace(/-/g, '')}-${String(serial).padStart(3, '0')}`;
      payload.header['date'] = new Date().toISOString();
      payload.header['cashier_name'] = payload.actor.name;
      payload.header['cashier_username'] = payload.actor.username;
      const headerCustomerId = payload.header['customer_id'];
      if (headerCustomerId) {
        const customer = db.prepare("SELECT name,member_no FROM customers WHERE id=? AND status='Aktif'").get(headerCustomerId) as { name: string; member_no: string } | undefined;
        if (!customer) throw httpError('Customer tidak aktif atau tidak ditemukan');
        payload.header['customer_name'] = customer.name;
        payload.header['customer_member_no'] = customer.member_no;
      }
      // 1. INSERT header
      const hCols = Object.keys(payload.header);
      db.prepare(`INSERT INTO transactions (${hCols.join(', ')}) VALUES (${hCols.map(c => '@' + c).join(', ')})`).run(payload.header);

      // 2. INSERT items + 3. UPDATE stock + 4. INSERT stock_history
      const stockAtStart = new Map<string, number>();
      const requestedStockByMedicine = new Map<string, number>();
      const movements: Record<string, unknown>[] = [];
      let costAmount = 0;
      let obatCostAmount = 0;
      let nonObatCostAmount = 0;
      let obatTotalAmount = 0;
      let nonObatTotalAmount = 0;
      for (const item of payload.items) {
        const itemRow = toSQL(item) as Record<string, unknown>;
        itemRow['transaction_id'] = payload.header['id'];

        const qty = Number(item['qty'] ?? 0);
        const medicineId = item['medicineId'] as string;

        const med = db.prepare('SELECT stock, code AS medicine_code, name AS medicine_name, item_type, no_batch, price, purchase_price, unit, unit_multiplier, margin_pct, bhp_amount FROM medicines WHERE id = ?').get(medicineId) as Record<string, unknown> | undefined;
        if (!med) throw new Error('Item transaksi tidak ditemukan');
        const unit = findUnit(db, medicineId, item['unitId'] as string | undefined, item['unit'] as string | undefined, Number(item['unitMultiplier'] ?? 0));
        if (!unit) throw new Error('Satuan item transaksi tidak valid');
        const unitMultiplier = Number(unit['multiplier_to_base'] ?? 1);
        const pricingMode = item['pricingMode'] === 'custom'
          ? 'custom'
          : item['pricingMode'] === 'normal'
            ? 'normal'
            : 'legacy';
        const primaryUnit = findUnit(db, medicineId);
        if (item['unitId'] && item['unitMultiplier'] !== undefined && Number(item['unitMultiplier']) !== unitMultiplier) {
          throw new Error('Multiplier satuan transaksi tidak sesuai konfigurasi item');
        }
        if (item['unitId'] && item['unit'] && item['unit'] !== unit['unit']) {
          throw new Error('Nama satuan transaksi tidak sesuai konfigurasi item');
        }
        itemRow['unit_id'] = unit['id'];
        itemRow['unit'] = unit['unit'];
        itemRow['unit_multiplier'] = unitMultiplier;

        const priceSource = item['priceSource'] === 'customer' ? 'customer' : 'normal';
        const customerId = item['customerId'] as string | undefined;
        const customPriceId = item['customPriceId'] as string | undefined;
        const customQuantity = Number(item['customQuantity'] ?? 1);
        const normalProfile = primaryUnit && String(unit['id']) === String(primaryUnit['id'])
          ? { price: Number(med['price'] ?? 0), marginPct: Number(med['margin_pct'] ?? 0), bhpAmount: Number(med['bhp_amount'] ?? 0) }
          : configuredUnitSellingPrice(db, medicineId, String(unit['id']));
        let expectedPrice: number | undefined = pricingMode === 'custom' ? undefined : normalProfile?.price;
        let expectedMargin: number | undefined = pricingMode === 'custom' ? undefined : normalProfile?.marginPct;
        let expectedBhp: number | undefined = pricingMode === 'custom' ? undefined : normalProfile?.bhpAmount;
        if (pricingMode === 'normal' && !normalProfile) {
          throw new Error('Harga normal untuk satuan ini belum dikonfigurasi');
        }
        if (pricingMode === 'custom') {
          if (!customPriceId) throw new Error('Custom price wajib dipilih');
          const custom = db.prepare(`SELECT id, unit_id, quantity, total_price, margin_pct, bhp_amount FROM medicine_custom_prices WHERE id = ? AND medicine_id = ? AND is_active = 1`).get(customPriceId, medicineId) as Record<string, unknown> | undefined;
          if (!custom || String(custom.unit_id) !== String(unit['id']) || Number(custom.quantity) !== customQuantity) {
            throw new Error('Custom price tidak valid atau sudah berubah');
          }
          const normalCustom = customSellingProfile(custom);
          expectedPrice = normalCustom.price;
          expectedMargin = normalCustom.marginPct;
          expectedBhp = normalCustom.bhpAmount;
          if (priceSource === 'customer') {
            const configured = configuredCustomPrice(db, customPriceId, customerId);
            if (!configured) throw new Error('Harga customer custom tidak tersedia');
            expectedPrice = configured.price;
            expectedMargin = configured.marginPct;
            expectedBhp = configured.bhpAmount;
          }
          itemRow['custom_price_id'] = customPriceId;
          itemRow['custom_quantity'] = customQuantity;
          itemRow['custom_unit'] = unit['unit'];
          itemRow['custom_total_price'] = expectedPrice;
        }
        if (priceSource === 'customer') {
          if (!customerId) throw new Error('Harga customer membutuhkan customer yang dipilih');
          const customer = db.prepare("SELECT id, name FROM customers WHERE id = ? AND status = 'Aktif'").get(customerId) as { id: string; name: string } | undefined;
           const configured = pricingMode === 'custom'
             ? (expectedPrice === undefined ? undefined : { price: expectedPrice, marginPct: expectedMargin ?? 0, bhpAmount: expectedBhp ?? 0 })
             : configuredCustomerPrice(db, medicineId, String(unit['id']), customerId);
           if (!customer || configured === undefined || Number(item['price']) !== Number(configured.price)) {
             throw new Error('Harga customer tidak valid atau sudah berubah');
           }
           expectedMargin = configured.marginPct;
           expectedBhp = configured.bhpAmount;
          if (payload.header['customer_id'] !== customerId) throw new Error('Customer transaksi harus mengikuti customer pemilik harga khusus');
          itemRow['customer_id'] = customerId;
          itemRow['customer_name'] = customer.name;
        } else if (customerId && !db.prepare("SELECT id FROM customers WHERE id = ? AND status = 'Aktif'").get(customerId)) {
          throw new Error('Customer tidak ditemukan');
        }
        itemRow['price_source'] = priceSource;

        const price = Number(item['price']);
        const expectedSubtotal = pricingMode === 'legacy' ? qty * unitMultiplier * price : qty * price;
        if (!Number.isFinite(price) || price < 0 || !Number.isSafeInteger(qty) || qty <= 0 || !Number.isSafeInteger(unitMultiplier) || unitMultiplier <= 0 || !Number.isSafeInteger(customQuantity) || customQuantity <= 0) {
          throw new Error('Rincian harga atau jumlah transaksi tidak valid');
        }
        if (Number(item['subtotal']) !== expectedSubtotal) {
          throw new Error('Subtotal transaksi tidak sesuai harga dan jumlah item');
        }
        if (priceSource === 'normal' && pricingMode !== 'legacy' && expectedPrice !== undefined && Math.abs(price - expectedPrice) > 0.000001) {
          throw new Error('Harga umum item sudah berubah, silakan pilih ulang');
        }
        const submittedMargin = item['marginPct'] === undefined ? (expectedMargin ?? 0) : Number(item['marginPct']);
        if (pricingMode !== 'legacy' && expectedMargin !== undefined && (!Number.isFinite(submittedMargin) || Math.abs(submittedMargin - expectedMargin) > 0.000001)) {
          throw new Error('Margin harga item sudah berubah, silakan pilih ulang');
        }
        const submittedBhp = item['bhpAmount'] === undefined ? (expectedBhp ?? 0) : Number(item['bhpAmount']);
        if (pricingMode !== 'legacy' && expectedBhp !== undefined && (!Number.isFinite(submittedBhp) || submittedBhp < 0 || Math.abs(submittedBhp - expectedBhp) > 0.000001)) {
          throw new Error('BHP harga item sudah berubah, silakan pilih ulang');
        }
        itemRow['price'] = price;
        itemRow['purchase_price'] = Number(unit['purchase_price_per_base'] ?? item['purchasePrice'] ?? 0);
        itemRow['margin_pct'] = pricingMode === 'legacy' ? Number(item['marginPct'] ?? 0) : expectedMargin ?? submittedMargin;
        itemRow['bhp_amount'] = pricingMode === 'legacy' ? Number(item['bhpAmount'] ?? 0) : expectedBhp ?? submittedBhp;
        itemRow['pricing_mode'] = pricingMode;
        const packageCount = pricingMode === 'custom' ? customQuantity : 1;
        const lineCost = pricingMode === 'legacy'
          ? qty * Number(itemRow['purchase_price'] ?? item['purchasePrice'] ?? 0)
          : qty * packageCount * (unitMultiplier * Number(itemRow['purchase_price'] ?? 0) + Number(itemRow['bhp_amount'] ?? 0));
        itemRow['profit_amount'] = Math.round(Number(item['subtotal'] ?? 0) - lineCost);
        costAmount += lineCost;
        if (String(med['item_type'] ?? item['itemType'] ?? 'obat') === 'non_obat') {
          nonObatCostAmount += lineCost;
          nonObatTotalAmount += Number(item['subtotal'] ?? 0);
        } else {
          obatCostAmount += lineCost;
          obatTotalAmount += Number(item['subtotal'] ?? 0);
        }
        if (med && (itemRow['no_batch'] === undefined || itemRow['no_batch'] === null)) {
          // Fallback: snapshot current master batch when frontend didn't send one
          itemRow['no_batch'] = med['no_batch'] ?? null;
        }

        // Use explicit column whitelist — transaction_items schema is fixed
        const TI_COLS = ['transaction_id','medicine_id','medicine_code','medicine_name','unit','unit_id','price','qty','subtotal','is_ppn','ppn_rate','item_type','unit_multiplier','purchase_price','no_batch','customer_id','customer_name','price_source','pricing_mode','custom_price_id','custom_quantity','custom_unit','custom_total_price','margin_pct','bhp_amount','profit_amount'];
        const iCols = TI_COLS.filter(c => itemRow[c] !== undefined && itemRow[c] !== null);
        const iRow = Object.fromEntries(iCols.map(c => [c, itemRow[c]]));
        db.prepare(`INSERT INTO transaction_items (${iCols.join(', ')}) VALUES (${iCols.map(c => '@' + c).join(', ')})`).run(iRow);

        if (med) {
          const baseQty = pricingMode === 'custom' ? qty * customQuantity * unitMultiplier : qty * unitMultiplier;
          if (!Number.isSafeInteger(baseQty) || baseQty <= 0) throw httpError('Konversi jumlah transaksi tidak aman');
          const initialStock = stockAtStart.has(medicineId)
            ? stockAtStart.get(medicineId) as number
            : Number(med['stock'] ?? 0);
          stockAtStart.set(medicineId, initialStock);
          const requestedStock = (requestedStockByMedicine.get(medicineId) || 0) + baseQty;
          if (requestedStock > initialStock) throw httpError(`Stok item tidak mencukupi: membutuhkan ${requestedStock} satuan dasar, tersedia ${initialStock}`, 409, 'INSUFFICIENT_STOCK');
          requestedStockByMedicine.set(medicineId, requestedStock);
          const prevStock = initialStock - (requestedStock - baseQty);
          const newStock = prevStock - baseQty;
          const stockUpdate = db.prepare('UPDATE medicines SET stock = stock - ?, revision = revision + 1, updated_at = ? WHERE id = ? AND stock >= ?').run(baseQty, new Date().toISOString(), medicineId, baseQty);
          if (stockUpdate.changes !== 1) throw httpError(`Stok item tidak mencukupi: ${med['medicine_name']}`, 409, 'INSUFFICIENT_STOCK');

          // 4. INSERT stock_history type='keluar' (snapshot batch number with the movement)
          db.prepare(`
            INSERT INTO stock_history
              (id, medicine_id, medicine_code, medicine_name, type, amount, prev_stock, new_stock, date, note, user_name, item_type, purchase_price, selling_price, margin_pct, bhp_amount, no_batch, input_unit_id, input_unit, input_qty, input_multiplier, operation_id, transaction_id, actor_user_id)
            VALUES
              (@id, @medicine_id, @medicine_code, @medicine_name, @type, @amount, @prev_stock, @new_stock, @date, @note, @user_name, @item_type, @purchase_price, @selling_price, @margin_pct, @bhp_amount, @no_batch, @input_unit_id, @input_unit, @input_qty, @input_multiplier, @operation_id, @transaction_id, @actor_user_id)
          `).run({
            id: randomUUID(),
            medicine_id: medicineId,
            medicine_code: med['medicine_code'] ?? itemRow['medicine_code'],
            medicine_name: med['medicine_name'] ?? itemRow['medicine_name'],
            type: 'keluar',
            amount: baseQty,
            prev_stock: prevStock,
            new_stock: newStock,
            date: payload.header['date'] ?? new Date().toISOString(),
            note: `Transaksi ${payload.header['trx_no'] ?? ''}`,
            user_name: payload.header['cashier_name'] ?? '',
            item_type: med['item_type'] ?? 'obat',
            purchase_price: itemRow['purchase_price'] ?? 0,
            selling_price: itemRow['price'] ?? 0,
            margin_pct: itemRow['margin_pct'] ?? 0,
            bhp_amount: itemRow['bhp_amount'] ?? 0,
            no_batch: itemRow['no_batch'] ?? null,
            input_unit_id: unit['id'],
            input_unit: unit['unit'],
            input_qty: pricingMode === 'custom' ? qty * customQuantity : qty,
            input_multiplier: unitMultiplier,
            operation_id: payload.operationId,
            transaction_id: payload.header['id'],
            actor_user_id: payload.actor.id,
          });
          const history = db.prepare('SELECT * FROM stock_history WHERE transaction_id=? AND medicine_id=? AND type=\'keluar\' ORDER BY rowid DESC LIMIT 1').get(payload.header['id'], medicineId) as Record<string, unknown>;
          const historyResponse = toTS(history); historyResponse.user = historyResponse.userName; delete historyResponse.userName;
          const currentRevision = (db.prepare('SELECT revision FROM medicines WHERE id=?').get(medicineId) as { revision: number }).revision;
          movements.push({ medicineId, amount: baseQty, prevStock, newStock, revision: currentRevision, stockHistory: historyResponse });
        }
      }

      db.prepare(`UPDATE transactions
        SET cost_amount = ?, obat_total_amount = ?, non_obat_total_amount = ?,
            obat_cost_amount = ?, non_obat_cost_amount = ?
        WHERE id = ?`).run(
        Math.round(costAmount), Math.round(obatTotalAmount), Math.round(nonObatTotalAmount),
        Math.round(obatCostAmount), Math.round(nonObatCostAmount), payload.header['id'],
      );

      // 5. UPDATE customer metrics
      const customerId = payload.header['customer_id'];
      const totalAmount = payload.header['total_amount'];
      if (customerId) {
        db.prepare('UPDATE customers SET total_transactions = total_transactions + 1, total_spent = total_spent + ? WHERE id = ?')
          .run(totalAmount, customerId);
      }

      // 6. UPDATE doctor metrics
      const doctorId = payload.header['doctor_id'];
      const isPrescription = payload.header['is_prescription'];
      if (isPrescription && doctorId) {
        db.prepare('UPDATE doctors SET total_prescriptions = total_prescriptions + 1 WHERE id = ?').run(doctorId);
      }
      const created = fetchTransactionWithItems(String(payload.header['id']));
      if (!created) throw new Error('Transaksi tidak dapat dibaca setelah ditulis');
      const committedAt = new Date().toISOString();
      const response = { ...created, operationId: payload.operationId, committedAt, movements };
      db.prepare(`INSERT INTO inventory_operations (id,kind,actor_user_id,payload_hash,reference,committed_at,result_json)
        VALUES (?,?,?,?,?,?,?)`).run(payload.operationId, 'sale', payload.actor.id, payload.hash, String(payload.header['trx_no']), committedAt, JSON.stringify(response));
      return response;
    });

    const created = await withWriteRetry(() => runCreate.immediate({ header: headerRow, items, operationId, actor, hash }));
    res.json({ success: true, data: created });
  } catch (err: any) {
    const message = String(err?.message ?? err);
    const clientError = /Harga customer|Customer|Subtotal|Rincian harga|Harga umum|Item transaksi|Satuan|Stok/.test(message);
    const status = err.statusCode ?? (clientError ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ success: false, error: message, ...(err.code ? { code: err.code } : {}) });
  }
});

app.put('/api/transactions/:id/cancel', async (req, res) => executeOperation(req, res, 'cancellation', ({ operationId, actor, body }) => {
  const id = String(req.params.id);
  const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) throw httpError('Transaksi tidak ditemukan', 404);
  if (existing.status === 'Dibatalkan') return { ...(fetchTransactionWithItems(id) ?? {}), alreadyCancelled: true, movements: [] };
  const cancelledAt = new Date().toISOString();
  const reason = String(body.cancel_reason ?? body.cancelReason ?? '').trim();
  const changed = db.prepare(`UPDATE transactions SET status='Dibatalkan', cancel_reason=?, cancelled_by=?, cancelled_at=?
    WHERE id=? AND status='Selesai'`).run(reason, actor.name, cancelledAt, id);
  if (changed.changes !== 1) return { ...(fetchTransactionWithItems(id) ?? {}), alreadyCancelled: true, movements: [] };
  const txItems = db.prepare(`SELECT ti.medicine_id,MAX(ti.medicine_code) AS medicine_code,MAX(ti.medicine_name) AS medicine_name,
      SUM(ti.qty * COALESCE(ti.unit_multiplier,1) * CASE WHEN ti.pricing_mode='custom' THEN COALESCE(ti.custom_quantity,1) ELSE 1 END) AS amount,
      (SELECT sh.id FROM stock_history sh WHERE sh.transaction_id=ti.transaction_id AND sh.medicine_id=ti.medicine_id AND sh.type='keluar' LIMIT 1) AS source_history_id
    FROM transaction_items ti WHERE ti.transaction_id=? GROUP BY ti.medicine_id ORDER BY ti.medicine_id`).all(id) as Array<Record<string, unknown>>;
  const movements: Record<string, unknown>[] = [];
  for (const item of txItems) {
    const amount = Number(item.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0) throw httpError('Snapshot jumlah pembatalan tidak valid', 409);
    const medicine = db.prepare('SELECT stock,revision,item_type FROM medicines WHERE id=?').get(item.medicine_id) as Record<string, unknown> | undefined;
    if (!medicine) throw httpError('Barang transaksi sudah tidak ditemukan', 409);
    const previousStock = Number(medicine.stock);
    const nextStock = previousStock + amount;
    if (!Number.isSafeInteger(previousStock) || !Number.isSafeInteger(nextStock)) throw httpError('Stok hasil pembatalan melebihi batas aman', 409);
    db.prepare('UPDATE medicines SET stock=stock+?,revision=revision+1,updated_at=? WHERE id=?').run(amount, cancelledAt, item.medicine_id);
    const historyId = randomUUID();
    db.prepare(`INSERT INTO stock_history
      (id,medicine_id,medicine_code,medicine_name,type,amount,prev_stock,new_stock,date,note,user_name,item_type,input_unit_id,input_unit,input_qty,input_multiplier,operation_id,transaction_id,actor_user_id,reversal_of)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        historyId, item.medicine_id, item.medicine_code, item.medicine_name, 'masuk', amount, previousStock, nextStock, cancelledAt,
        `Pembatalan transaksi ${existing.trx_no}`, actor.name, medicine.item_type ?? 'obat', null, null,
        amount, 1, operationId, id, actor.id, item.source_history_id ?? null,
      );
    const history = db.prepare('SELECT * FROM stock_history WHERE id=?').get(historyId) as Record<string, unknown>;
    const historyResponse = toTS(history); historyResponse.user = historyResponse.userName; delete historyResponse.userName;
    movements.push({ medicineId: item.medicine_id, amount, prevStock: previousStock, newStock: nextStock, revision: Number(medicine.revision ?? 1) + 1, stockHistoryId: historyId, stockHistory: historyResponse });
  }
  if (existing.customer_id) db.prepare('UPDATE customers SET total_transactions=MAX(0,total_transactions-1), total_spent=MAX(0,total_spent-?) WHERE id=?').run(Number(existing.total_amount ?? 0), existing.customer_id);
  if (existing.is_prescription && existing.doctor_id) db.prepare('UPDATE doctors SET total_prescriptions=MAX(0,total_prescriptions-1) WHERE id=?').run(existing.doctor_id);
  return { ...(fetchTransactionWithItems(id) ?? {}), alreadyCancelled: false, movements };
}));

app.get('/api/transactions/:id/items', (req, res) => {
  try {
    const rows = (db.prepare('SELECT * FROM transaction_items WHERE transaction_id = ?')
      .all(req.params.id) as Record<string, unknown>[])
      .map(r => toTS(r, { stripId: true }));
    res.json({ success: true, data: rows });
  } catch (err: any) {
    console.error(err);
    res.status(500).json({ success: false, error: String(err.message) });
  }
});

// ---------------------------------------------------------------------------
// Reset (seed/restore)
// ---------------------------------------------------------------------------
app.post('/api/reset', async (req, res) => {
  const { settings, medicines, customers, doctors, transactions, stockHistory, cashFlows, medicineCustomerPrices } = req.body as {
    settings: Record<string, unknown>;
    users: Record<string, unknown>[];
    medicines: Record<string, unknown>[];
    customers: Record<string, unknown>[];
    doctors: Record<string, unknown>[];
    transactions: Record<string, unknown>[];
    stockHistory: Record<string, unknown>[];
    cashFlows: Record<string, unknown>[];
    medicineCustomerPrices?: Record<string, unknown>[];
  };

  if (![medicines, customers, doctors, transactions, stockHistory, cashFlows].every(Array.isArray)) {
    return fail(res, 400, 'Payload impor tidak lengkap atau bukan array');
  }

  try {
    const runImport = () => {
      // Delete in reverse FK order
      db.prepare('DELETE FROM transaction_items').run();
      db.prepare('DELETE FROM stock_history').run();
      db.prepare('DELETE FROM cash_flows').run();
      db.prepare('DELETE FROM transactions').run();
      db.prepare('DELETE FROM medicine_custom_price_customers').run();
      db.prepare('DELETE FROM medicine_custom_prices').run();
      db.prepare('DELETE FROM medicine_unit_customer_prices').run();
      db.prepare('DELETE FROM medicine_units').run();
      db.prepare('DELETE FROM medicines').run();
      db.prepare('DELETE FROM doctors').run();
      db.prepare('DELETE FROM customers').run();
      db.prepare('DELETE FROM settings').run();

      // Insert in forward FK order
      // 1. settings — guard against null/empty payload
      if (settings && typeof settings === 'object' && Object.keys(settings).length > 0) {
        const settingsRow = { ...toSQL(settings), id: 1 };
        const sCols = Object.keys(settingsRow);
        db.prepare(`INSERT INTO settings (${sCols.join(', ')}) VALUES (${sCols.map(c => '@' + c).join(', ')})`).run(settingsRow);
      }

      // 3. medicines
      const pendingUnits: Array<{ id: string; units?: unknown; medicine: Record<string, unknown> }> = [];
      for (const m of medicines) {
        const { units, customPrices, normalCustomerPrices, customerPrices: _customerPrices, ...medicine } = m;
        const row = toSQL(medicine);
        const cols = Object.keys(row);
        db.prepare(`INSERT INTO medicines (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row);
        pendingUnits.push({ id: String(row.id), units, medicine: { ...m, customPrices, normalCustomerPrices } });
      }

      // 4. customers
      for (const c of customers) {
        const row = toSQL(c);
        const cols = Object.keys(row);
        db.prepare(`INSERT INTO customers (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row);
      }

      for (const pending of pendingUnits) {
        saveMedicineUnits(db, pending.id, pending.units, pending.medicine);
        saveNormalCustomerPrices(db, pending.id, pending.medicine.normalCustomerPrices);
        saveCustomPrices(db, pending.id, pending.medicine.customPrices);
      }
      for (const price of medicineCustomerPrices ?? []) {
        const row = { ...price, id: price.id ?? randomUUID() };
        const unit = findUnit(db, String(price.medicineId), price.unitId as string | undefined, price.unit as string | undefined, Number(price.unitMultiplier ?? 0));
        if (!unit) continue;
        const isPrimary = Number(unit.is_primary) === 1;
        const multiplier = Math.max(1, Number(unit.multiplier_to_base) || 1);
        const sellingPrice = Number(price.price ?? 0);
        const marginPct = Number(price.marginPct ?? price.margin_pct ?? 0);
        const bhpAmount = Number(price.bhpAmount ?? price.bhp_amount ?? 0);
        const requestedInheritance = booleanValue(price.inheritParent ?? price.inherit_parent, false);
        const effective = isPrimary && requestedInheritance
          ? medicineSellingProfile(db.prepare('SELECT price, margin_pct, bhp_amount FROM medicines WHERE id = ?').get(price.medicineId) as Record<string, unknown> | undefined || {})
          : { price: sellingPrice, marginPct, bhpAmount };
        db.prepare(`INSERT OR IGNORE INTO medicine_unit_customer_prices
          (id, medicine_id, medicine_unit_id, customer_id, price_per_base, selling_price, margin_pct, bhp_amount, inherit_parent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(row.id, price.medicineId, unit.id, price.customerId, effective.price / multiplier, effective.price, effective.marginPct, effective.bhpAmount, isPrimary ? 0 : (requestedInheritance ? 1 : 0));
        if (isPrimary) {
          db.prepare(`INSERT OR REPLACE INTO medicine_customer_prices
            (id, medicine_id, customer_id, price, margin_pct, bhp_amount, inherit_parent) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(row.id, price.medicineId, price.customerId, effective.price, effective.marginPct, effective.bhpAmount, 0);
        }
      }

      // 5. doctors
      for (const d of doctors) {
        const row = toSQL(d);
        const cols = Object.keys(row);
        db.prepare(`INSERT INTO doctors (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row);
      }

      // 6. transactions (header only) + 7. transaction_items
      for (const tx of transactions) {
        const { items, ...header } = tx as Record<string, unknown> & { items?: Record<string, unknown>[] };
        const headerRow = toSQL(header);
        const hCols = Object.keys(headerRow);
        db.prepare(`INSERT INTO transactions (${hCols.join(', ')}) VALUES (${hCols.map(c => '@' + c).join(', ')})`).run(headerRow);

        for (const item of (items ?? [])) {
          const rawItemRow = { ...toSQL(item), transaction_id: headerRow['id'] };
          const TI_COLS = ['transaction_id','medicine_id','medicine_code','medicine_name','unit','unit_id','price','qty','subtotal','is_ppn','ppn_rate','item_type','unit_multiplier','purchase_price','no_batch','customer_id','customer_name','price_source','pricing_mode','custom_price_id','custom_quantity','custom_unit','custom_total_price','margin_pct','bhp_amount','profit_amount'];
          const iCols = TI_COLS.filter(c => rawItemRow[c] !== undefined && rawItemRow[c] !== null);
          const iRow = Object.fromEntries(iCols.map(c => [c, rawItemRow[c]]));
          db.prepare(`INSERT INTO transaction_items (${iCols.join(', ')}) VALUES (${iCols.map(c => '@' + c).join(', ')})`).run(iRow);
        }
      }

      // 8. stock_history
      for (const sh of stockHistory) {
        const row = toSQL(sh); // user → user_name via FIELD_OVERRIDES_TO_SQL
        const cols = Object.keys(row);
        db.prepare(`INSERT INTO stock_history (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row);
      }

      // 9. cash_flows
      for (const cf of cashFlows) {
        const row = toSQL(cf);
        const cols = Object.keys(row);
        db.prepare(`INSERT INTO cash_flows (${cols.join(', ')}) VALUES (${cols.map(c => '@' + c).join(', ')})`).run(row);
      }
    };

    await executeOperation(req, res, 'legacy_import', () => {
      const existing = db.prepare(`SELECT
        (SELECT COUNT(*) FROM settings) + (SELECT COUNT(*) FROM medicines) +
        (SELECT COUNT(*) FROM customers) + (SELECT COUNT(*) FROM doctors) +
        (SELECT COUNT(*) FROM transactions) + (SELECT COUNT(*) FROM stock_history) +
        (SELECT COUNT(*) FROM cash_flows) AS count`).get() as { count: number };
      if (existing.count > 0) throw httpError('Impor hanya diizinkan pada database kosong; data operasional yang ada tidak dapat ditimpa', 409, 'IMPORT_REQUIRES_EMPTY_DATABASE');
      runImport();
      return { imported: { medicines: medicines.length, customers: customers.length, doctors: doctors.length, transactions: transactions.length, stockHistory: stockHistory.length, cashFlows: cashFlows.length } };
    });
  } catch (err: any) {
    console.error(err);
    fail(res, Number(err?.statusCode) || 500, String(err?.message ?? err), err?.code);
  }
});

// ---------------------------------------------------------------------------
// Migration page
// ---------------------------------------------------------------------------
app.get('/migrate', (_req, res) => {
  res.send(MIGRATE_HTML);
});

  return { app, db };
}

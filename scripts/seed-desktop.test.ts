import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createServerApp, LATEST_MIGRATION_VERSION } from '../src/server/app.js';
import { restoreDesktopBackup } from './restore-desktop-backup.js';
import { seedDesktopDatabase } from './seed-desktop.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apotek-desktop-seed-'));

const seedMigrationTables = ['inventory_operations', 'auth_sessions', 'transaction_counters'];

function createTarget(name: string, omitSeedMigrationTables = false) {
  const databasePath = path.join(root, name, 'apotek.db');
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const { db } = createServerApp({ dbPath: databasePath });
  db.prepare(`INSERT INTO users (id,name,username,password,role,is_super_admin,status,created_at)
    VALUES ('seed-test-admin','Seed Test Admin','seed-test-admin','stored-password','admin',1,'aktif','2026-01-01')`).run();
  db.prepare(`INSERT INTO settings (id,name,address,phone) VALUES (1,'Fixture Pharmacy','Test Road','08000000000')`).run();
  db.close();
  if (omitSeedMigrationTables) {
    const legacy = new Database(databasePath);
    for (const table of seedMigrationTables) legacy.exec(`DROP TABLE ${table}`);
    legacy.pragma('user_version = 63');
    legacy.close();
  }
  return databasePath;
}

function count(db: Database.Database, table: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count);
}

try {
  const databasePath = createTarget('success', true);
  const before = new Database(databasePath, { readonly: true });
  const originalUsers = JSON.stringify(before.prepare('SELECT * FROM users ORDER BY id').all());
  const originalSettings = JSON.stringify(before.prepare('SELECT * FROM settings ORDER BY id').all());
  before.close();

  const result = await seedDesktopDatabase(databasePath);
  assert.equal(result.previousSchemaVersion, 63);
  assert.equal(result.schemaVersion, LATEST_MIGRATION_VERSION);
  assert.equal(result.data.medicines, 15_000);
  assert.equal(result.data.nonMedicines, 1_000);
  assert.equal(result.data.customers, 1_500);
  assert.equal(result.data.doctors, 150);
  assert.equal(result.data.transactions, 3_000);
  assert.equal(result.data.transactionItems, 9_000);
  assert.equal(result.data.cashFlows, 1_000);
  assert.equal(result.data.stockHistory, 27_300);
  assert.ok(fs.existsSync(result.backupPath));

  const backup = new Database(result.backupPath, { readonly: true });
  assert.equal(backup.pragma('integrity_check', { simple: true }), 'ok');
  assert.equal(count(backup, 'medicines'), 0);
  assert.equal(count(backup, 'transactions'), 0);
  const backupTables = new Set((backup.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name));
  for (const table of seedMigrationTables) assert.equal(backupTables.has(table), false);
  backup.close();

  const db = new Database(databasePath, { readonly: true });
  db.pragma('foreign_keys = ON');
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.equal((db.pragma('foreign_key_check') as unknown[]).length, 0);
  assert.equal(count(db, 'medicines'), 16_000);
  assert.equal(db.pragma('user_version', { simple: true }), LATEST_MIGRATION_VERSION);
  assert.equal(count(db, "medicines WHERE item_type='obat'"), 15_000);
  assert.equal(count(db, "medicines WHERE item_type='non_obat'"), 1_000);
  assert.equal(count(db, 'customers'), 1_500);
  assert.equal(count(db, 'doctors'), 150);
  assert.equal(count(db, 'transactions'), 3_000);
  assert.equal(count(db, 'transaction_items'), 9_000);
  assert.equal(count(db, 'cash_flows'), 1_000);
  assert.equal(count(db, 'medicine_units'), 19_200);
  assert.equal(count(db, 'medicine_customer_prices'), 1_600);
  assert.equal(count(db, 'medicine_unit_customer_prices'), 800);
  assert.equal(count(db, 'medicine_custom_prices'), 640);
  assert.equal(count(db, 'medicine_custom_price_customers'), 320);
  assert.equal(count(db, 'stock_history'), 27_300);
  assert.equal(count(db, 'stock_history WHERE type=\'penyesuaian\''), 500);
  assert.equal(count(db, 'stock_history WHERE reversal_of IS NOT NULL'), 1_800);
  assert.equal(count(db, "transactions WHERE status='Selesai'"), 2_400);
  assert.equal(count(db, "transactions WHERE status='Dibatalkan'"), 600);
  assert.equal(count(db, "transaction_items WHERE item_type='non_obat'" ) > 0, true);
  assert.equal(count(db, "transaction_items WHERE pricing_mode='custom'") > 0, true);
  assert.ok(count(db, 'medicines WHERE is_active=1') > 0 && count(db, 'medicines WHERE is_active=0') > 0);
  assert.ok(count(db, 'medicines WHERE ppn_rate=0') > 0 && count(db, 'medicines WHERE ppn_rate>0') > 0);
  assert.ok(count(db, 'medicines WHERE stock<min_stock') > 0 && count(db, 'medicines WHERE stock>=min_stock') > 0);
  assert.ok((db.prepare('SELECT COUNT(DISTINCT category) AS count FROM medicines').get() as { count: number }).count > 1);
  assert.ok(count(db, "medicines WHERE item_type='obat' AND expired_date<date('now','localtime')") > 0);
  assert.ok(count(db, "medicines WHERE item_type='obat' AND expired_date>=date('now','localtime') AND expired_date<date('now','localtime','+31 days')") > 0);
  assert.ok((db.prepare('SELECT COUNT(DISTINCT payment_method) AS count FROM transactions').get() as { count: number }).count >= 3);
  assert.ok(count(db, 'transactions WHERE is_prescription=1') > 0 && count(db, 'transactions WHERE is_prescription=0') > 0);
  assert.ok((db.prepare("SELECT COUNT(DISTINCT substr(date,1,7)) AS count FROM transactions").get() as { count: number }).count >= 12);
  assert.ok(count(db, "customers WHERE status='Aktif'") > 0 && count(db, "customers WHERE status='Nonaktif'") > 0);
  assert.ok(count(db, "doctors WHERE status='Aktif'") > 0 && count(db, "doctors WHERE status='Nonaktif'") > 0);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM users ORDER BY id').all()), originalUsers);
  assert.equal(JSON.stringify(db.prepare('SELECT * FROM settings ORDER BY id').all()), originalSettings);
  assert.equal(count(db, 'inventory_operations'), 0);
  assert.equal((db.prepare(`SELECT COUNT(*) AS count FROM medicines m
    WHERE m.id LIKE 'SEED15K-MED-%' AND m.stock != COALESCE((
      SELECT SUM(CASE sh.type WHEN 'masuk' THEN sh.amount WHEN 'keluar' THEN -sh.amount ELSE sh.amount END)
      FROM stock_history sh WHERE sh.medicine_id=m.id
    ),0)`).get() as { count: number }).count, 0);
  assert.equal((db.prepare(`SELECT COUNT(*) AS count FROM customers c WHERE c.id LIKE 'SEED15K-CUS-%'
    AND (c.total_transactions != (SELECT COUNT(*) FROM transactions t WHERE t.customer_id=c.id AND t.status='Selesai')
      OR ABS(c.total_spent-COALESCE((SELECT SUM(t.total_amount) FROM transactions t WHERE t.customer_id=c.id AND t.status='Selesai'),0))>0.001)`)
    .get() as { count: number }).count, 0);
  assert.equal((db.prepare(`SELECT COUNT(*) AS count FROM doctors d WHERE d.id LIKE 'SEED15K-DOC-%'
    AND d.total_prescriptions != (SELECT COUNT(*) FROM transactions t WHERE t.doctor_id=d.id AND t.status='Selesai' AND t.is_prescription=1)`)
    .get() as { count: number }).count, 0);
  db.close();

  const backupCountBeforeRetry = fs.readdirSync(path.dirname(databasePath)).filter(file => file.includes('.backup-')).length;
  await assert.rejects(() => seedDesktopDatabase(databasePath), /SEED15K sudah ada/);
  assert.equal(fs.readdirSync(path.dirname(databasePath)).filter(file => file.includes('.backup-')).length, backupCountBeforeRetry);

  const restoreResult = await restoreDesktopBackup(databasePath, result.backupPath);
  const restored = new Database(databasePath, { readonly: true });
  assert.equal(count(restored, 'medicines'), 0);
  assert.equal(count(restored, 'transactions'), 0);
  assert.equal(JSON.stringify(restored.prepare('SELECT * FROM users ORDER BY id').all()), originalUsers);
  assert.equal(JSON.stringify(restored.prepare('SELECT * FROM settings ORDER BY id').all()), originalSettings);
  assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
  restored.close();
  const safetyBackup = new Database(restoreResult.safetyBackupPath, { readonly: true });
  assert.equal(count(safetyBackup, 'medicines'), 16_000);
  assert.equal(safetyBackup.pragma('integrity_check', { simple: true }), 'ok');
  safetyBackup.close();

  const rollbackPath = createTarget('rollback', true);
  const rollbackDb = new Database(rollbackPath);
  rollbackDb.exec(`CREATE TRIGGER seed_test_fail BEFORE INSERT ON customers
    WHEN NEW.id LIKE 'SEED15K-CUS-%' BEGIN SELECT RAISE(ABORT,'seed failure fixture'); END;`);
  rollbackDb.close();
  await assert.rejects(() => seedDesktopDatabase(rollbackPath), /seed failure fixture/);
  const afterFailure = new Database(rollbackPath, { readonly: true });
  assert.equal(count(afterFailure, 'medicines'), 0);
  assert.equal(count(afterFailure, 'customers'), 0);
  assert.equal(count(afterFailure, 'doctors'), 0);
  assert.equal(count(afterFailure, 'transactions'), 0);
  assert.equal(afterFailure.pragma('user_version', { simple: true }), 63);
  const rollbackTables = new Set((afterFailure.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name));
  for (const table of seedMigrationTables) assert.equal(rollbackTables.has(table), false);
  assert.equal(afterFailure.pragma('integrity_check', { simple: true }), 'ok');
  assert.equal((afterFailure.pragma('foreign_key_check') as unknown[]).length, 0);
  afterFailure.close();

  console.log('Desktop seed schema 63 migration, fixture integrity, restore, duplicate guard, and rollback: passed ✓');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

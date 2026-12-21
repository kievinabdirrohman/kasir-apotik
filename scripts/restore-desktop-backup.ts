import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import Database from 'better-sqlite3';
import { copyAndVerifyDatabase, getBackupPath } from '../electron/storage.js';
import { applyMigrations, LATEST_MIGRATION_VERSION } from '../src/server/app.js';
import { applySeedDesktopMigrations, MIN_AUTO_MIGRATION_VERSION } from './seed-desktop.js';

const REQUIRED_TABLES = [
  'settings', 'users', 'medicines', 'customers', 'doctors', 'transactions', 'transaction_items',
  'stock_history', 'cash_flows', 'medicine_units', 'medicine_customer_prices',
  'medicine_unit_customer_prices', 'medicine_custom_prices', 'medicine_custom_price_customers',
  'inventory_operations', 'auth_sessions', 'transaction_counters',
];
const REPAIRABLE_TABLES = ['inventory_operations', 'auth_sessions', 'transaction_counters'];
const REQUIRED_BASE_TABLES = REQUIRED_TABLES.filter(table => !REPAIRABLE_TABLES.includes(table));
const RESTORE_STABLE_TABLES = ['settings', 'users', 'medicines', 'customers', 'doctors', 'transactions', 'transaction_items', 'stock_history', 'cash_flows'];

function validateDatabase(databasePath: string, allowOlderSchema = false): Record<string, number> {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name));
    const requiredTables = allowOlderSchema ? REQUIRED_BASE_TABLES : REQUIRED_TABLES;
    const missing = requiredTables.filter(table => !tables.has(table));
    if (missing.length) throw new Error(`Database tidak lengkap: ${missing.join(', ')}`);
    const version = Number(db.pragma('user_version', { simple: true }));
    if (allowOlderSchema
      ? version < MIN_AUTO_MIGRATION_VERSION || version > LATEST_MIGRATION_VERSION
      : version !== LATEST_MIGRATION_VERSION) {
      throw new Error(`Database memakai skema ${version}; dibutuhkan versi ${MIN_AUTO_MIGRATION_VERSION} sampai ${LATEST_MIGRATION_VERSION}.`);
    }
    if (String(db.pragma('integrity_check', { simple: true })) !== 'ok') throw new Error('Database gagal integrity_check.');
    if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error('Database gagal foreign_key_check.');
    return Object.fromEntries(REQUIRED_TABLES.map(table => [
      table,
      tables.has(table) ? Number((db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count) : 0,
    ]));
  } finally {
    db.close();
  }
}

export async function restoreDesktopBackup(databasePath: string, backupPath: string) {
  if (!path.isAbsolute(databasePath) || !path.isAbsolute(backupPath)) throw new Error('Path database dan backup harus absolut.');
  const resolvedDatabase = path.resolve(databasePath);
  const resolvedBackup = path.resolve(backupPath);
  if (!fs.existsSync(resolvedDatabase) || !fs.statSync(resolvedDatabase).isFile()) throw new Error(`Database tidak ditemukan: ${resolvedDatabase}`);
  if (!resolvedBackup.startsWith(`${resolvedDatabase}.backup-`) || !fs.existsSync(resolvedBackup)) {
    throw new Error('Backup harus merupakan file apotek.db.backup-* yang dibuat di samping database ini.');
  }

  const expectedCounts = validateDatabase(resolvedBackup, true);
  validateDatabase(resolvedDatabase);
  const safetyBackupPath = getBackupPath(resolvedDatabase);
  await copyAndVerifyDatabase(resolvedDatabase, safetyBackupPath);

  try {
    const source = new Database(resolvedBackup, { readonly: true, fileMustExist: true });
    try { await source.backup(resolvedDatabase); }
    finally { source.close(); }

    const restoredDb = new Database(resolvedDatabase, { fileMustExist: true });
    try {
      const migrate = restoredDb.transaction(() => {
        applySeedDesktopMigrations(restoredDb);
        applyMigrations(restoredDb);
      });
      migrate.immediate();
    }
    finally { restoredDb.close(); }

    const restoredCounts = validateDatabase(resolvedDatabase);
    const stableCounts = (counts: Record<string, number>) => Object.fromEntries(RESTORE_STABLE_TABLES.map(table => [table, counts[table]]));
    if (JSON.stringify(stableCounts(restoredCounts)) !== JSON.stringify(stableCounts(expectedCounts))) throw new Error('Jumlah data operasional setelah pemulihan tidak sama dengan backup.');
    return { databasePath: resolvedDatabase, restoredFrom: resolvedBackup, safetyBackupPath, counts: restoredCounts };
  } catch (error) {
    try {
      const safety = new Database(safetyBackupPath, { readonly: true, fileMustExist: true });
      try { await safety.backup(resolvedDatabase); }
      finally { safety.close(); }
    } catch (rollbackError) {
      throw new Error(`Pemulihan gagal (${error instanceof Error ? error.message : String(error)}); pemulihan ke database sebelum operasi juga gagal (${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}). Backup keselamatan: ${safetyBackupPath}`);
    }
    throw new Error(`Pemulihan gagal; database dikembalikan ke kondisi sebelum operasi. Backup keselamatan: ${safetyBackupPath}. ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseArguments(args: string[]): { databasePath: string; backupPath: string } {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Penggunaan: npm run restore:desktop -- --db "C:\\path\\apotek.db" --backup "C:\\path\\apotek.db.backup-TIMESTAMP"');
    process.exit(0);
  }
  if (args.length !== 4 || args[0] !== '--db' || args[2] !== '--backup' || !args[1] || !args[3]) {
    throw new Error('Gunakan: npm run restore:desktop -- --db "C:\\path\\apotek.db" --backup "C:\\path\\apotek.db.backup-TIMESTAMP"');
  }
  return { databasePath: args[1], backupPath: args[3] };
}

async function confirmDesktopClosed(): Promise<void> {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await readline.question('Pastikan aplikasi Apotek Az Zainiyah sudah ditutup. Ketik YA untuk melanjutkan: ');
    if (answer.trim().toUpperCase() !== 'YA') throw new Error('Pemulihan dibatalkan. Tutup aplikasi desktop sebelum melanjutkan.');
  } finally {
    readline.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArguments(process.argv.slice(2));
    await confirmDesktopClosed();
    const result = await restoreDesktopBackup(args.databasePath, args.backupPath);
    console.log('Pemulihan desktop selesai:');
    console.log(`Database       : ${result.databasePath}`);
    console.log(`Dipulihkan dari: ${result.restoredFrom}`);
    console.log(`Backup aman    : ${result.safetyBackupPath}`);
  } catch (error) {
    console.error(`Pemulihan desktop gagal: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import Database from 'better-sqlite3';
import { getBackupPath } from '../electron/storage.js';
import { applyMigrations, LATEST_MIGRATION_VERSION } from '../src/server/app.js';

const PREFIX = 'SEED15K';
const COUNTS = {
  medicines: 15_000,
  nonMedicines: 1_000,
  customers: 1_500,
  doctors: 150,
  transactions: 3_000,
  itemsPerTransaction: 3,
  cashFlows: 1_000,
  stockAdjustments: 500,
};
const CATEGORIES = [
  'Obat Bebas', 'Obat Bebas Terbatas', 'Obat Keras', 'Jamu & Herbal', 'Alat Kesehatan',
  'Suplemen & Vitamin', 'Barang Umum', 'Perawatan & Kosmetik', 'Makanan & Minuman', 'Lainnya',
];
const PAYMENT_METHODS = ['Tunai', 'QRIS', 'Transfer'] as const;
const REQUIRED_TABLES = [
  'settings', 'users', 'medicines', 'customers', 'doctors', 'transactions', 'transaction_items',
  'stock_history', 'cash_flows', 'medicine_units', 'medicine_customer_prices',
  'medicine_unit_customer_prices', 'medicine_custom_prices', 'medicine_custom_price_customers',
  'inventory_operations', 'auth_sessions', 'transaction_counters',
];
const REPAIRABLE_TABLES = ['inventory_operations', 'auth_sessions', 'transaction_counters'];
const REQUIRED_BASE_TABLES = REQUIRED_TABLES.filter(table => !REPAIRABLE_TABLES.includes(table));
export const MIN_AUTO_MIGRATION_VERSION = 63;
const SEED_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS inventory_operations (id TEXT PRIMARY KEY, kind TEXT NOT NULL, actor_user_id TEXT NOT NULL, payload_hash TEXT NOT NULL, reference TEXT, committed_at TEXT NOT NULL, result_json TEXT NOT NULL, FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT)`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)`,
  `CREATE TABLE IF NOT EXISTS transaction_counters (day TEXT PRIMARY KEY, last_number INTEGER NOT NULL CHECK (last_number >= 0))`,
  `CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at)`,
];
const DAY_MS = 24 * 60 * 60 * 1000;
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

type Actor = { id: string; name: string; username: string };
type SeedMedicine = {
  id: string;
  code: string;
  name: string;
  itemType: 'obat' | 'non_obat';
  category: string;
  price: number;
  purchasePrice: number;
  minStock: number;
  stock: number;
  currentStock: number;
  unit: string;
  unitId: string;
  unitMultiplier: number;
  secondaryUnit?: { id: string; unit: string; multiplier: number; sellingPrice: number };
  ppnRate: number;
  isPpn: boolean;
  noBatch: string | null;
  marginPct: number;
  bhpAmount: number;
  expiredDate: string;
  isActive: boolean;
  customPrice?: { id: string; quantity: number; totalPrice: number };
};

function countRows(db: Database.Database, table: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count);
}

function assertDatabase(db: Database.Database, allowSeedMigrationTables = false, allowOlderSchema = false): Actor {
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name));
  const requiredTables = allowSeedMigrationTables ? REQUIRED_BASE_TABLES : REQUIRED_TABLES;
  const missing = requiredTables.filter(table => !tables.has(table));
  if (missing.length) throw new Error(`Database bukan database Apotek yang lengkap. Tabel tidak ditemukan: ${missing.join(', ')}`);
  const version = Number(db.pragma('user_version', { simple: true }));
  if (version < MIN_AUTO_MIGRATION_VERSION || version > LATEST_MIGRATION_VERSION) {
    throw new Error(`Seeder mendukung migrasi otomatis mulai skema ${MIN_AUTO_MIGRATION_VERSION}; database memakai versi ${version}. Buka desktop terbaru satu kali, lalu jalankan seeder lagi.`);
  }
  if (!allowOlderSchema && version !== LATEST_MIGRATION_VERSION) throw new Error(`Database belum selesai dimigrasikan ke skema ${LATEST_MIGRATION_VERSION}.`);
  if (db.prepare("SELECT 1 FROM medicines WHERE code LIKE 'SEED15K-%' LIMIT 1").get()) {
    throw new Error('Data SEED15K sudah ada di database ini. Seeding dihentikan agar tidak membuat duplikat; pulihkan backup sebelum menjalankan ulang.');
  }
  const actor = db.prepare("SELECT id,name,username FROM users WHERE status='aktif' ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END,is_super_admin DESC,id LIMIT 1").get() as Actor | undefined;
  if (!actor) throw new Error('Tidak ada akun aktif untuk mencatat data uji. Selesaikan setup admin di aplikasi desktop terlebih dahulu.');
  return actor;
}

export function applySeedDesktopMigrations(db: Database.Database): void {
  const migrate = db.transaction(() => SEED_MIGRATIONS.forEach(sql => db.exec(sql)));
  migrate.immediate();
}

async function createVerifiedBackup(db: Database.Database, backupPath: string) {
  const expectedCounts = Object.fromEntries(REQUIRED_BASE_TABLES.map(table => [table, countRows(db, table)]));
  const sourceVersion = Number(db.pragma('user_version', { simple: true }));
  await db.backup(backupPath);
  const backup = new Database(backupPath, { readonly: true, fileMustExist: true });
  try {
    const tables = new Set((backup.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(row => row.name));
    if (REQUIRED_BASE_TABLES.some(table => !tables.has(table))) throw new Error('Backup tidak memuat semua tabel inti database.');
    const backupCounts = Object.fromEntries(REQUIRED_BASE_TABLES.map(table => [table, countRows(backup, table)]));
    if (JSON.stringify(backupCounts) !== JSON.stringify(expectedCounts)) throw new Error('Verifikasi jumlah data backup tidak sesuai.');
    if (Number(backup.pragma('user_version', { simple: true })) !== sourceVersion) throw new Error('Versi skema backup tidak sesuai database sumber.');
    if (String(backup.pragma('integrity_check', { simple: true })) !== 'ok') throw new Error('Backup gagal integrity_check.');
    backup.pragma('foreign_keys = ON');
    if ((backup.pragma('foreign_key_check') as unknown[]).length) throw new Error('Backup gagal foreign_key_check.');
    return { counts: backupCounts, integrity: 'ok' };
  } finally {
    backup.close();
  }
}

function snapshotRows(db: Database.Database, table: 'users' | 'settings'): string {
  return JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
}

function seededRandom(seed = 15_000): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function wibDateDaysFromToday(days: number): string {
  const today = new Date(Date.now() + WIB_OFFSET_MS).toISOString().slice(0, 10);
  const result = new Date(`${today}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function wibTimestamp(epochMs: number): string {
  const local = new Date(epochMs + WIB_OFFSET_MS).toISOString();
  return `${local.slice(0, 23)}+07:00`;
}

function makeTransactionTime(index: number): string {
  const today = new Date(Date.now() + WIB_OFFSET_MS).toISOString().slice(0, 10);
  const todayMidnight = Date.parse(`${today}T00:00:00.000+07:00`);
  const start = todayMidnight - 365 * DAY_MS;
  return wibTimestamp(start + Math.floor(index * 365 * DAY_MS / (COUNTS.transactions - 1)));
}

function seedRows(db: Database.Database, actor: Actor) {
  const random = seededRandom();
  const usersBefore = snapshotRows(db, 'users');
  const settingsBefore = snapshotRows(db, 'settings');
  const beforeCounts = Object.fromEntries([
    'medicines', 'customers', 'doctors', 'transactions', 'transaction_items', 'stock_history',
    'cash_flows', 'medicine_units', 'medicine_customer_prices', 'medicine_unit_customer_prices',
    'medicine_custom_prices', 'medicine_custom_price_customers', 'inventory_operations', 'auth_sessions',
  ].map(table => [table, countRows(db, table)]));

  const insertCustomer = db.prepare(`INSERT INTO customers
    (id,member_no,name,phone,address,status,total_spent,total_transactions,created_at)
    VALUES (@id,@memberNo,@name,@phone,@address,@status,0,0,@createdAt)`);
  const insertDoctor = db.prepare(`INSERT INTO doctors
    (id,name,phone,status,total_prescriptions,created_at) VALUES (@id,@name,@phone,@status,0,@createdAt)`);
  const insertMedicine = db.prepare(`INSERT INTO medicines
    (id,code,name,category,price,purchase_price,stock,min_stock,unit,unit_multiplier,expired_date,no_batch,
     is_active,location,item_type,margin_pct,bhp_amount,ppn_rate,is_ppn_included,purchase_price_non_ppn,
     purchase_price_inc_ppn,price_non_ppn,price_inc_ppn,updated_at,revision)
    VALUES (@id,@code,@name,@category,@price,@purchasePrice,@stock,@minStock,@unit,1,@expiredDate,@noBatch,
     @isActive,@location,@itemType,@marginPct,@bhpAmount,@ppnRate,@isPpnIncluded,@purchasePriceNonPpn,
     @purchasePriceIncPpn,@priceNonPpn,@priceIncPpn,@updatedAt,1)`);
  const insertUnit = db.prepare(`INSERT INTO medicine_units
    (id,medicine_id,unit,multiplier_to_base,sort_order,price_per_base,purchase_price_per_base,selling_price,margin_pct,bhp_amount,is_primary)
    VALUES (@id,@medicineId,@unit,@multiplier,@sortOrder,@pricePerBase,@purchasePricePerBase,@sellingPrice,@marginPct,@bhpAmount,@isPrimary)`);
  const insertCustomerPrice = db.prepare(`INSERT INTO medicine_customer_prices
    (id,medicine_id,customer_id,price,margin_pct,bhp_amount,inherit_parent) VALUES (@id,@medicineId,@customerId,@price,@marginPct,@bhpAmount,0)`);
  const insertUnitCustomerPrice = db.prepare(`INSERT INTO medicine_unit_customer_prices
    (id,medicine_id,medicine_unit_id,customer_id,price_per_base,selling_price,margin_pct,bhp_amount,inherit_parent)
    VALUES (@id,@medicineId,@unitId,@customerId,@pricePerBase,@sellingPrice,@marginPct,@bhpAmount,0)`);
  const insertCustomPrice = db.prepare(`INSERT INTO medicine_custom_prices
    (id,medicine_id,unit_id,quantity,total_price,margin_pct,bhp_amount,sort_order,is_active)
    VALUES (@id,@medicineId,@unitId,@quantity,@totalPrice,@marginPct,@bhpAmount,0,1)`);
  const insertCustomPriceCustomer = db.prepare(`INSERT INTO medicine_custom_price_customers
    (id,custom_price_id,customer_id,total_price,margin_pct,bhp_amount,inherit_parent)
    VALUES (@id,@customPriceId,@customerId,@totalPrice,@marginPct,@bhpAmount,0)`);
  const insertHistory = db.prepare(`INSERT INTO stock_history
    (id,medicine_id,medicine_code,medicine_name,type,amount,prev_stock,new_stock,date,note,user_name,item_type,
     tax_type,purchase_price,selling_price,margin_pct,bhp_amount,no_batch,input_unit_id,input_unit,input_qty,
     input_multiplier,updated_at,transaction_id,actor_user_id,reversal_of)
    VALUES (@id,@medicineId,@medicineCode,@medicineName,@type,@amount,@prevStock,@newStock,@date,@note,@userName,
     @itemType,@taxType,@purchasePrice,@sellingPrice,@marginPct,@bhpAmount,@noBatch,@unitId,@unit,@inputQty,
     @inputMultiplier,@date,@transactionId,@actorId,@reversalOf)`);
  const insertTransaction = db.prepare(`INSERT INTO transactions
    (id,trx_no,date,customer_id,customer_name,customer_member_no,doctor_id,doctor_name,
     prescription_markup_rate,prescription_markup_amount,prescription_racikan_fee,cost_amount,
     obat_total_amount,non_obat_total_amount,obat_cost_amount,non_obat_cost_amount,cashier_name,cashier_username,
     total_amount,payment_method,payment_amount,change_amount,status,cancel_reason,cancelled_by,cancelled_at,
     is_prescription,prescription_formula_mode,prescription_formula_note,prescription_note,tax_type,ppn_rate,
     dpp_amount,ppn_amount,is_ppn_included)
    VALUES (@id,@trxNo,@date,@customerId,@customerName,@customerMemberNo,@doctorId,@doctorName,
     @markupRate,@markupAmount,@racikanFee,@costAmount,@medicineSales,@nonMedicineSales,@medicineCost,
     @nonMedicineCost,@cashierName,@cashierUsername,@totalAmount,@paymentMethod,@paymentAmount,@changeAmount,
     @status,@cancelReason,@cancelledBy,@cancelledAt,@isPrescription,@formulaMode,@formulaNote,@prescriptionNote,
     @taxType,@ppnRate,@dppAmount,@ppnAmount,1)`);
  const insertTransactionItem = db.prepare(`INSERT INTO transaction_items
    (transaction_id,medicine_id,medicine_code,medicine_name,unit,unit_id,price,qty,subtotal,is_ppn,ppn_rate,
     item_type,unit_multiplier,purchase_price,no_batch,customer_id,customer_name,price_source,pricing_mode,
     custom_price_id,custom_quantity,custom_unit,custom_total_price,margin_pct,bhp_amount,profit_amount)
    VALUES (@transactionId,@medicineId,@medicineCode,@medicineName,@unit,@unitId,@price,@qty,@subtotal,@isPpn,
     @ppnRate,@itemType,@unitMultiplier,@purchasePrice,@noBatch,@customerId,@customerName,'normal',@pricingMode,
     @customPriceId,@customQuantity,@customUnit,@customTotalPrice,@marginPct,@bhpAmount,@profitAmount)`);
  const insertCashFlow = db.prepare(`INSERT INTO cash_flows (id,date,type,category,amount,note,recorded_by)
    VALUES (@id,@date,@type,@category,@amount,@note,@recordedBy)`);

  const customers: Array<{ id: string; memberNo: string; name: string; status: string }> = [];
  for (let index = 0; index < COUNTS.customers; index++) {
    const id = `${PREFIX}-CUS-${String(index + 1).padStart(5, '0')}`;
    const memberNo = `${PREFIX}-MBR-${String(index + 1).padStart(5, '0')}`;
    const name = `Pelanggan Uji ${String(index + 1).padStart(5, '0')}`;
    const status = index % 20 === 0 ? 'Nonaktif' : 'Aktif';
    customers.push({ id, memberNo, name, status });
    insertCustomer.run({
      id, memberNo, name, status,
      phone: `08${String(1_000_000_000 + index).slice(1)}`,
      address: `Alamat data uji ${index + 1}, Arosbaya`,
      createdAt: wibTimestamp(Date.now() - (index % 730) * DAY_MS),
    });
  }

  const doctors: Array<{ id: string; name: string; status: string }> = [];
  for (let index = 0; index < COUNTS.doctors; index++) {
    const id = `${PREFIX}-DOC-${String(index + 1).padStart(4, '0')}`;
    const name = `Dokter Uji ${String(index + 1).padStart(4, '0')}`;
    const status = index % 25 === 0 ? 'Nonaktif' : 'Aktif';
    doctors.push({ id, name, status });
    insertDoctor.run({
      id, name, status, phone: `0813${String(200_000_000 + index).slice(1)}`,
      createdAt: wibTimestamp(Date.now() - (index % 730) * DAY_MS),
    });
  }
  const activeCustomers = customers.filter(customer => customer.status === 'Aktif');
  const activeDoctors = doctors.filter(doctor => doctor.status === 'Aktif');

  const medicines: SeedMedicine[] = [];
  const openingDate = wibTimestamp(Date.parse(`${wibDateDaysFromToday(-400)}T08:00:00.000+07:00`));
  for (let index = 0; index < COUNTS.medicines + COUNTS.nonMedicines; index++) {
    const itemType: SeedMedicine['itemType'] = index < COUNTS.medicines ? 'obat' : 'non_obat';
    const category = itemType === 'obat'
      ? CATEGORIES[index % 6]
      : CATEGORIES[6 + index % 4];
    const id = `${PREFIX}-MED-${String(index + 1).padStart(5, '0')}`;
    const code = `${PREFIX}-${itemType === 'obat' ? 'O' : 'N'}-${String(index + 1).padStart(5, '0')}`;
    const name = `${itemType === 'obat' ? 'Obat' : 'Barang'} Uji ${String(index + 1).padStart(5, '0')}`;
    const price = 2_000 + (index * 97) % 48_000;
    const purchasePrice = Math.max(500, Math.round(price * (0.42 + (index % 20) / 100)));
    const minStock = 10 + index % 11;
    const stock = index % 10 === 0 ? 2 + index % 8 : 100 + (index * 17) % 600;
    const ppnRate = index % 7 === 0 ? 0 : 11;
    const isPpn = ppnRate > 0;
    const unit = itemType === 'obat' ? ['Tablet', 'Kapsul', 'Botol', 'Tube', 'Pcs'][index % 5] : ['Pcs', 'Unit', 'Tube', 'Sachet'][index % 4];
    const unitId = `${id}-UNIT-1`;
    const noBatch = index % 3 === 0 ? `${PREFIX}-BATCH-${String(index + 1).padStart(5, '0')}` : null;
    const expiredDate = itemType === 'non_obat'
      ? '2099-12-31'
      : index % 100 === 0
        ? wibDateDaysFromToday(-1 - index % 90)
        : index % 20 === 1
          ? wibDateDaysFromToday(1 + index % 30)
          : index % 20 === 2
            ? wibDateDaysFromToday(31 + index % 60)
            : wibDateDaysFromToday(180 + index % 730);
    const isActive = index % 101 !== 0;
    const marginPct = 15 + index % 31;
    const bhpAmount = index % 9 === 0 ? 250 + index % 1_500 : 0;
    const medicine: SeedMedicine = {
      id, code, name, itemType, category, price, purchasePrice, minStock,
      stock, currentStock: stock, unit, unitId, unitMultiplier: 1, ppnRate, isPpn,
      noBatch, marginPct, bhpAmount, expiredDate, isActive,
    };
    if (index % 5 === 0) {
      const multiplier = index % 10 === 0 ? 12 : 10;
      medicine.secondaryUnit = {
        id: `${id}-UNIT-2`, unit: index % 10 === 0 ? 'Lusin' : 'Box', multiplier,
        sellingPrice: price * multiplier * 0.92,
      };
    }
    if (index % 25 === 0) {
      medicine.customPrice = { id: `${id}-CUSTOM-1`, quantity: 3, totalPrice: Math.round(price * 2.85) };
    }
    medicines.push(medicine);
    insertMedicine.run({
      ...medicine,
      isActive: isActive ? 1 : 0,
      isPpnIncluded: isPpn ? 1 : 0,
      purchasePriceNonPpn: isPpn ? Math.round(purchasePrice / 1.11) : purchasePrice,
      purchasePriceIncPpn: isPpn ? purchasePrice : Math.round(purchasePrice * 1.11),
      priceNonPpn: isPpn ? Math.round(price / 1.11) : price,
      priceIncPpn: isPpn ? price : Math.round(price * 1.11),
      location: `Rak Uji ${String.fromCharCode(65 + index % 6)}${1 + index % 20}`,
      updatedAt: openingDate,
    });
    insertUnit.run({
      id: unitId, medicineId: id, unit, multiplier: 1, sortOrder: 0, pricePerBase: price,
      purchasePricePerBase: purchasePrice, sellingPrice: price, marginPct, bhpAmount, isPrimary: 1,
    });
    if (medicine.secondaryUnit) {
      insertUnit.run({
        id: medicine.secondaryUnit.id, medicineId: id, unit: medicine.secondaryUnit.unit,
        multiplier: medicine.secondaryUnit.multiplier, sortOrder: 1,
        pricePerBase: price, purchasePricePerBase: purchasePrice,
        sellingPrice: medicine.secondaryUnit.sellingPrice, marginPct, bhpAmount: bhpAmount * medicine.secondaryUnit.multiplier,
        isPrimary: 0,
      });
    }
  }

  const customerUnit = (index: number) => activeCustomers[(index * 37) % activeCustomers.length];
  for (let index = 0; index < medicines.length; index++) {
    const medicine = medicines[index];
    const customer = customerUnit(index);
    if (index % 10 === 0) {
      insertCustomerPrice.run({
        id: `${medicine.id}-PRICE-CUSTOMER`, medicineId: medicine.id, customerId: customer.id,
        price: Math.round(medicine.price * 0.96), marginPct: medicine.marginPct - 4, bhpAmount: medicine.bhpAmount,
      });
    }
    if (medicine.secondaryUnit && index % 20 === 0) {
      insertUnitCustomerPrice.run({
        id: `${medicine.id}-PRICE-UNIT-CUSTOMER`, medicineId: medicine.id,
        unitId: medicine.secondaryUnit.id, customerId: customer.id,
        pricePerBase: medicine.price * 0.95,
        sellingPrice: medicine.secondaryUnit.sellingPrice * 0.95,
        marginPct: medicine.marginPct - 5, bhpAmount: medicine.bhpAmount * medicine.secondaryUnit.multiplier,
      });
    }
    if (medicine.customPrice) {
      insertCustomPrice.run({
        id: medicine.customPrice.id, medicineId: medicine.id, unitId: medicine.unitId,
        quantity: medicine.customPrice.quantity, totalPrice: medicine.customPrice.totalPrice,
        marginPct: medicine.marginPct, bhpAmount: medicine.bhpAmount,
      });
      if (index % 50 === 0) {
        insertCustomPriceCustomer.run({
          id: `${medicine.customPrice.id}-CUSTOMER`, customPriceId: medicine.customPrice.id,
          customerId: customer.id, totalPrice: Math.round(medicine.customPrice.totalPrice * 0.97),
          marginPct: medicine.marginPct - 3, bhpAmount: medicine.bhpAmount,
        });
      }
    }
  }

  const history = (input: {
    id: string; medicine: SeedMedicine; type: 'masuk' | 'keluar' | 'penyesuaian'; amount: number;
    prevStock: number; newStock: number; date: string; note: string; transactionId?: string; reversalOf?: string;
  }) => insertHistory.run({
    ...input, medicineId: input.medicine.id, medicineCode: input.medicine.code, medicineName: input.medicine.name,
    userName: actor.name, itemType: input.medicine.itemType, taxType: input.medicine.isPpn ? 'PPN' : 'NON_PPN',
    purchasePrice: input.medicine.purchasePrice, sellingPrice: input.medicine.price,
    marginPct: input.medicine.marginPct, bhpAmount: input.medicine.bhpAmount, noBatch: input.medicine.noBatch,
    unitId: input.medicine.unitId, unit: input.medicine.unit, inputQty: Math.abs(input.amount), inputMultiplier: 1,
    transactionId: input.transactionId ?? null, actorId: actor.id, reversalOf: input.reversalOf ?? null,
  });

  medicines.forEach((medicine, index) => history({
    id: `${PREFIX}-H-OPEN-${String(index + 1).padStart(5, '0')}`, medicine,
    type: 'masuk', amount: medicine.stock, prevStock: 0, newStock: medicine.stock,
    date: openingDate, note: `${PREFIX} stok awal untuk pengujian`,
  }));

  const adjusted = new Set<number>();
  for (let index = 0; index < COUNTS.stockAdjustments; index++) {
    const medicineIndex = (index * 31 + 7) % medicines.length;
    if (adjusted.has(medicineIndex)) throw new Error('Indeks penyesuaian stok uji duplikat.');
    adjusted.add(medicineIndex);
    const medicine = medicines[medicineIndex];
    const diff = index % 2 === 0 ? 3 + index % 7 : -Math.min(medicine.currentStock, 1 + index % 5);
    const previousStock = medicine.currentStock;
    medicine.currentStock += diff;
    db.prepare('UPDATE medicines SET stock=?,revision=revision+1,updated_at=? WHERE id=?')
      .run(medicine.currentStock, wibTimestamp(Date.parse(wibDateDaysFromToday(-366 - index % 20))), medicine.id);
    history({
      id: `${PREFIX}-H-ADJ-${String(index + 1).padStart(5, '0')}`, medicine,
      type: 'penyesuaian', amount: diff, prevStock: previousStock, newStock: medicine.currentStock,
      date: wibTimestamp(Date.parse(wibDateDaysFromToday(-366 - index % 20))),
      note: `${PREFIX} simulasi stok opname`,
    });
  }

  const saleable = medicines.filter(medicine => medicine.isActive && medicine.expiredDate >= wibDateDaysFromToday(0) && medicine.stock >= 100);
  if (saleable.length < COUNTS.transactions) throw new Error('Jumlah barang aktif untuk transaksi uji tidak mencukupi.');
  const customerTotals = new Map<string, { spent: number; transactions: number }>();
  const doctorTotals = new Map<string, number>();
  let transactionItemCount = 0;
  let transactionHistoryCount = 0;
  for (let index = 0; index < COUNTS.transactions; index++) {
    const id = `${PREFIX}-TRX-${String(index + 1).padStart(5, '0')}`;
    const date = makeTransactionTime(index);
    const cancelled = index % 5 === 0;
    const isPrescription = index % 3 === 0;
    const customer = index % 5 === 0 ? undefined : customers[(index * 43) % customers.length];
    const doctor = isPrescription ? activeDoctors[(index * 11) % activeDoctors.length] : undefined;
    const used = new Set<number>();
    const items: Array<{
      medicine: SeedMedicine; unit: string; unitId: string; unitMultiplier: number; qty: number; price: number;
      subtotal: number; isCustom: boolean; customQuantity: number; customPriceId?: string; customTotalPrice?: number;
      baseQuantity: number; cost: number;
    }> = [];
    for (let itemIndex = 0; itemIndex < COUNTS.itemsPerTransaction; itemIndex++) {
      let medicineIndex: number;
      do { medicineIndex = Math.floor(random() * saleable.length); } while (used.has(medicineIndex));
      used.add(medicineIndex);
      const medicine = saleable[medicineIndex];
      const useCustom = Boolean(medicine.customPrice) && itemIndex === 0 && index % 4 === 0;
      const useSecondary = !useCustom && Boolean(medicine.secondaryUnit) && random() < 0.2;
      const unit = useSecondary ? medicine.secondaryUnit! : undefined;
      const unitName = unit?.unit ?? medicine.unit;
      const unitId = unit?.id ?? medicine.unitId;
      const unitMultiplier = unit?.multiplier ?? 1;
      const customQuantity = useCustom ? medicine.customPrice!.quantity : 1;
      const quantity = useCustom ? 1 : 1 + Math.floor(random() * 3);
      const price = useCustom
        ? medicine.customPrice!.totalPrice
        : unit
          ? Math.round(unit.sellingPrice)
          : medicine.price;
      const subtotal = quantity * price;
      const baseQuantity = quantity * customQuantity * unitMultiplier;
      const cost = quantity * customQuantity * (unitMultiplier * medicine.purchasePrice + medicine.bhpAmount);
      if (medicine.currentStock < baseQuantity) throw new Error(`Stok fixture ${medicine.code} menjadi negatif saat transaksi dibuat.`);
      items.push({
        medicine, unit: unitName, unitId, unitMultiplier, qty: quantity, price, subtotal,
        isCustom: useCustom, customQuantity, customPriceId: useCustom ? medicine.customPrice!.id : undefined,
        customTotalPrice: useCustom ? price : undefined, baseQuantity, cost,
      });
    }

    const rawSubtotal = items.reduce((sum, item) => sum + item.subtotal, 0);
    const markupRate = isPrescription ? 20 : 0;
    const markupAmount = Math.round(rawSubtotal * markupRate / 100);
    const racikanFee = isPrescription && index % 12 === 0 ? 5_000 : 0;
    const subtotalWithFees = rawSubtotal + markupAmount + racikanFee;
    const ppnSubtotal = items.filter(item => item.medicine.isPpn).reduce((sum, item) => sum + item.subtotal, 0);
    const ppnBase = rawSubtotal > 0 ? Math.round(subtotalWithFees * ppnSubtotal / rawSubtotal) : 0;
    const nonPpnBase = subtotalWithFees - ppnBase;
    const ppnDpp = ppnSubtotal > 0 ? Math.round(ppnBase / 1.11) : 0;
    const ppnAmount = ppnSubtotal > 0 ? ppnBase - ppnDpp : 0;
    const dppAmount = ppnDpp + nonPpnBase;
    const totalAmount = subtotalWithFees;
    const paymentMethod = PAYMENT_METHODS[index % PAYMENT_METHODS.length];
    const paymentAmount = paymentMethod === 'Tunai' ? Math.ceil(totalAmount / 1_000) * 1_000 : totalAmount;
    const doctorName = doctor?.name ?? null;
    const customerName = customer?.name ?? null;
    const trxNo = `${PREFIX}-${date.slice(0, 10).replace(/-/g, '')}-${String(index + 1).padStart(5, '0')}`;
    const medicineSales = items.filter(item => item.medicine.itemType === 'obat').reduce((sum, item) => sum + item.subtotal, 0);
    const nonMedicineSales = rawSubtotal - medicineSales;
    const medicineCost = items.filter(item => item.medicine.itemType === 'obat').reduce((sum, item) => sum + item.cost, 0);
    const nonMedicineCost = items.reduce((sum, item) => sum + (item.medicine.itemType === 'non_obat' ? item.cost : 0), 0);
    const totalCost = medicineCost + nonMedicineCost;
    insertTransaction.run({
      id, trxNo, date, customerId: customer?.id ?? null, customerName,
      customerMemberNo: customer?.memberNo ?? null, doctorId: doctor?.id ?? null, doctorName,
      markupRate, markupAmount, racikanFee, costAmount: totalCost, medicineSales, nonMedicineSales,
      medicineCost, nonMedicineCost, cashierName: actor.name, cashierUsername: actor.username,
      totalAmount, paymentMethod, paymentAmount, changeAmount: paymentAmount - totalAmount,
      status: cancelled ? 'Dibatalkan' : 'Selesai',
      cancelReason: cancelled ? `${PREFIX} data pembatalan untuk pengujian` : null,
      cancelledBy: cancelled ? actor.name : null, cancelledAt: cancelled ? date : null,
      isPrescription: isPrescription ? 1 : 0,
      formulaMode: isPrescription ? 'default' : null,
      formulaNote: isPrescription ? `${PREFIX} simulasi resep` : null,
      prescriptionNote: isPrescription ? `${PREFIX} resep uji` : null,
      taxType: ppnAmount > 0 ? 'PPN' : 'NON_PPN', ppnRate: ppnAmount > 0 ? 11 : 0,
      dppAmount, ppnAmount,
    });
    for (const [itemIndex, item] of items.entries()) {
      transactionItemCount++;
      insertTransactionItem.run({
        transactionId: id, medicineId: item.medicine.id, medicineCode: item.medicine.code,
        medicineName: item.medicine.name, unit: item.unit, unitId: item.unitId,
        price: item.price, qty: item.qty, subtotal: item.subtotal,
        isPpn: item.medicine.isPpn ? 1 : 0, ppnRate: item.medicine.ppnRate,
        itemType: item.medicine.itemType, unitMultiplier: item.unitMultiplier,
        purchasePrice: item.medicine.purchasePrice, noBatch: item.medicine.noBatch,
        customerId: null, customerName: null, pricingMode: item.isCustom ? 'custom' : 'normal',
        customPriceId: item.customPriceId ?? null, customQuantity: item.isCustom ? item.customQuantity : 1,
        customUnit: item.isCustom ? item.unit : null, customTotalPrice: item.customTotalPrice ?? null,
        marginPct: item.medicine.marginPct, bhpAmount: item.medicine.bhpAmount,
        profitAmount: item.subtotal - item.cost,
      });

      const previousStock = item.medicine.currentStock;
      const soldStock = previousStock - item.baseQuantity;
      const saleHistoryId = `${PREFIX}-H-SALE-${String(index + 1).padStart(5, '0')}-${itemIndex + 1}`;
      item.medicine.currentStock = soldStock;
      db.prepare('UPDATE medicines SET stock=?,revision=revision+1,updated_at=? WHERE id=?').run(soldStock, date, item.medicine.id);
      history({
        id: saleHistoryId, medicine: item.medicine, type: 'keluar', amount: item.baseQuantity,
        prevStock: previousStock, newStock: soldStock, date, note: `Transaksi ${trxNo}`,
        transactionId: id,
      });
      transactionHistoryCount++;
      if (cancelled) {
        item.medicine.currentStock = previousStock;
        db.prepare('UPDATE medicines SET stock=?,revision=revision+1,updated_at=? WHERE id=?').run(previousStock, date, item.medicine.id);
        history({
          id: `${PREFIX}-H-REV-${String(index + 1).padStart(5, '0')}-${itemIndex + 1}`,
          medicine: item.medicine, type: 'masuk', amount: item.baseQuantity,
          prevStock: soldStock, newStock: previousStock, date, note: `Pembatalan ${trxNo}`,
          transactionId: id, reversalOf: saleHistoryId,
        });
        transactionHistoryCount++;
      }
    }
    if (!cancelled && customer) {
      const total = customerTotals.get(customer.id) ?? { spent: 0, transactions: 0 };
      total.spent += totalAmount;
      total.transactions++;
      customerTotals.set(customer.id, total);
    }
    if (!cancelled && isPrescription && doctor) doctorTotals.set(doctor.id, (doctorTotals.get(doctor.id) ?? 0) + 1);
  }

  const updateCustomer = db.prepare('UPDATE customers SET total_spent=?,total_transactions=? WHERE id=?');
  customerTotals.forEach((totals, customerId) => updateCustomer.run(totals.spent, totals.transactions, customerId));
  const updateDoctor = db.prepare('UPDATE doctors SET total_prescriptions=? WHERE id=?');
  doctorTotals.forEach((total, doctorId) => updateDoctor.run(total, doctorId));

  for (let index = 0; index < COUNTS.cashFlows; index++) {
    const isIncome = index % 3 === 0;
    const isCapital = isIncome && index % 6 === 0;
    const type = isIncome ? 'Pemasukan' : 'Pengeluaran';
    const category = isCapital ? 'Suntikan Modal' : isIncome ? 'Pemasukan Lain' : ['Operasional', 'Gaji Karyawan', 'Listrik & Air', 'Perlengkapan'][index % 4];
    const date = makeTransactionTime(Math.floor(index * COUNTS.transactions / COUNTS.cashFlows));
    insertCashFlow.run({
      id: `${PREFIX}-CASH-${String(index + 1).padStart(5, '0')}`, date, type, category,
      amount: 100_000 + (index * 137_119) % 4_000_000,
      note: `${PREFIX} ${type.toLowerCase()} ${String(index + 1).padStart(5, '0')}`,
      recordedBy: actor.name,
    });
  }

  const expectedChanges: Record<string, number> = {
    medicines: COUNTS.medicines + COUNTS.nonMedicines,
    customers: COUNTS.customers,
    doctors: COUNTS.doctors,
    transactions: COUNTS.transactions,
    transaction_items: transactionItemCount,
    stock_history: medicines.length + COUNTS.stockAdjustments + transactionHistoryCount,
    cash_flows: COUNTS.cashFlows,
    medicine_units: medicines.length + medicines.filter(medicine => medicine.secondaryUnit).length,
    medicine_customer_prices: medicines.filter((_, index) => index % 10 === 0).length,
    medicine_unit_customer_prices: medicines.filter((medicine, index) => medicine.secondaryUnit && index % 20 === 0).length,
    medicine_custom_prices: medicines.filter(medicine => medicine.customPrice).length,
    medicine_custom_price_customers: medicines.filter((medicine, index) => medicine.customPrice && index % 50 === 0).length,
    inventory_operations: 0,
    auth_sessions: 0,
  };
  for (const [table, increase] of Object.entries(expectedChanges)) {
    assert.equal(countRows(db, table), Number(beforeCounts[table]) + increase, `Jumlah data ${table} tidak sesuai fixture.`);
  }
  assert.equal(snapshotRows(db, 'users'), usersBefore, 'Seeder tidak boleh mengubah akun pengguna.');
  assert.equal(snapshotRows(db, 'settings'), settingsBefore, 'Seeder tidak boleh mengubah pengaturan aplikasi.');
  assert.equal((db.pragma('foreign_key_check') as unknown[]).length, 0, 'Foreign key check harus bersih setelah seeding.');
  assert.equal(String(db.pragma('integrity_check', { simple: true })), 'ok', 'SQLite integrity check harus lolos setelah seeding.');

  return {
    medicines: COUNTS.medicines,
    nonMedicines: COUNTS.nonMedicines,
    customers: COUNTS.customers,
    doctors: COUNTS.doctors,
    transactions: COUNTS.transactions,
    transactionItems: transactionItemCount,
    cashFlows: COUNTS.cashFlows,
    stockHistory: expectedChanges.stock_history,
    medicineUnits: expectedChanges.medicine_units,
  };
}

export async function seedDesktopDatabase(databasePath: string) {
  if (!path.isAbsolute(databasePath)) throw new Error('Gunakan path absolut database dari Pengaturan → Lokasi Penyimpanan Data.');
  const resolvedPath = path.resolve(databasePath);
  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) throw new Error(`File database tidak ditemukan: ${resolvedPath}`);

  const db = new Database(resolvedPath, { fileMustExist: true });
  try {
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 1000');
    db.pragma('synchronous = FULL');
    assertDatabase(db, true, true);
    if (String(db.pragma('integrity_check', { simple: true })) !== 'ok') throw new Error('Database target gagal integrity_check; seeding dibatalkan.');
    if ((db.pragma('foreign_key_check') as unknown[]).length) throw new Error('Database target memiliki foreign key yang tidak valid; seeding dibatalkan.');

    const backupPath = getBackupPath(resolvedPath);
    const backup = await createVerifiedBackup(db, backupPath);
    const previousSchemaVersion = Number(db.pragma('user_version', { simple: true }));
    const seed = db.transaction(() => {
      applySeedDesktopMigrations(db);
      applyMigrations(db);
      const actor = assertDatabase(db);
      return seedRows(db, actor);
    });
    const data = seed.immediate();
    return {
      databasePath: resolvedPath, backupPath, backupCounts: backup.counts,
      previousSchemaVersion, schemaVersion: Number(db.pragma('user_version', { simple: true })), data,
    };
  } finally {
    db.close();
  }
}

function parseDatabaseArgument(args: string[]): string {
  if (args.includes('--help') || args.includes('-h')) {
    console.log('Penggunaan: npm run seed:desktop -- --db "C:\\path\\apotek.db"');
    process.exit(0);
  }
  if (args.length !== 2 || args[0] !== '--db' || !args[1]) {
    throw new Error('Wajib memberikan path database aktif: npm run seed:desktop -- --db "C:\\path\\apotek.db"');
  }
  return args[1];
}

async function confirmDesktopClosed(): Promise<void> {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await readline.question('Pastikan aplikasi Apotek Az Zainiyah sudah ditutup. Ketik YA untuk melanjutkan: ');
    if (answer.trim().toUpperCase() !== 'YA') throw new Error('Seeder dibatalkan. Tutup aplikasi desktop sebelum menjalankan seeding.');
  } finally {
    readline.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const databasePath = parseDatabaseArgument(process.argv.slice(2));
    await confirmDesktopClosed();
    const result = await seedDesktopDatabase(databasePath);
    console.log('Seeding desktop selesai:');
    console.log(`Database : ${result.databasePath}`);
    console.log(`Skema    : ${result.previousSchemaVersion} → ${result.schemaVersion}`);
    console.log(`Backup   : ${result.backupPath}`);
    console.log(`Data     : ${JSON.stringify(result.data)}`);
  } catch (error) {
    console.error(`Seeding desktop gagal: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

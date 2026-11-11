-- ============================================================
-- SQLITE 3 DATABASE SCHEMA (DDL)
-- Sistem Informasi Apotek Az Zainiyah
-- Model Data & Tipe Data Teroptimasi untuk SQLite
-- ============================================================

PRAGMA foreign_keys = ON;
PRAGMA encoding = 'UTF-8';

-- ------------------------------------------------------------
-- 1. TABLE: settings (Pengaturan Profil & Sistem Apotek)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS settings;
CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  phone TEXT NOT NULL,
  receipt_header TEXT,
  receipt_footer TEXT,
  sia_number TEXT,
  sipa_number TEXT,
  apoteker_name TEXT,
  default_min_stock INTEGER NOT NULL DEFAULT 10,
  auto_print_receipt INTEGER NOT NULL DEFAULT 1,
  default_prescription_markup REAL NOT NULL DEFAULT 20.0,
  default_racikan_fee REAL NOT NULL DEFAULT 0.0,
  initial_capital REAL NOT NULL DEFAULT 100000000.0,
  default_ppn_rate REAL NOT NULL DEFAULT 11.0,
  default_tax_type TEXT NOT NULL DEFAULT 'PPN',
  default_ppn_included INTEGER NOT NULL DEFAULT 1,
  -- Printer thermal (desktop / Electron): nama device printer & lebar kertas
  printer_name TEXT DEFAULT '',
  paper_width TEXT DEFAULT '58mm' CHECK (paper_width IN ('58mm', '80mm')),
  margin_top_mm REAL NOT NULL DEFAULT 0,
  margin_right_mm REAL NOT NULL DEFAULT 0,
  margin_bottom_mm REAL NOT NULL DEFAULT 0,
  margin_left_mm REAL NOT NULL DEFAULT 0,
  printer_font_size REAL NOT NULL DEFAULT 7,
  printer_line_height REAL NOT NULL DEFAULT 1.2,
  printer_label_width_pct REAL NOT NULL DEFAULT 56,
  printer_column_gap_mm REAL NOT NULL DEFAULT 2,
  printer_amount_alignment TEXT NOT NULL DEFAULT 'right',
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- ------------------------------------------------------------
-- 2. TABLE: users (Pengguna System: Admin & Kasir)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS users;
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'kasir')),
  is_super_admin INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'aktif' CHECK (status IN ('aktif', 'nonaktif')),
  phone TEXT,
  created_at TEXT NOT NULL
);

-- ------------------------------------------------------------
-- 3. TABLE: medicines (Katalog Master Obat & Sediaan)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS medicines;
CREATE TABLE medicines (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  price REAL NOT NULL DEFAULT 0,
  purchase_price REAL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0,
  min_stock INTEGER NOT NULL DEFAULT 10,
  unit TEXT NOT NULL,
  unit_multiplier INTEGER DEFAULT 1,
  expired_date TEXT NOT NULL,
  no_batch TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  location TEXT,
  item_type TEXT DEFAULT 'obat' CHECK (item_type IN ('obat', 'non_obat')),
  margin_pct REAL DEFAULT 0,
  bhp_amount REAL DEFAULT 0,
  ppn_rate REAL DEFAULT 11,
  is_ppn_included INTEGER DEFAULT 1,
  purchase_price_non_ppn REAL DEFAULT 0,
  purchase_price_inc_ppn REAL DEFAULT 0,
  price_non_ppn REAL DEFAULT 0,
  price_inc_ppn REAL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revision INTEGER NOT NULL DEFAULT 1
);

-- ------------------------------------------------------------
-- 4. TABLE: customers (Data Pelanggan / Pasien Member)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS customers;
CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  member_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  address TEXT,
  status TEXT NOT NULL DEFAULT 'Aktif',
  total_spent REAL NOT NULL DEFAULT 0,
  total_transactions INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- ------------------------------------------------------------
-- 5. TABLE: doctors (Data Dokter Mitra / Penulis Resep)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS doctors;
CREATE TABLE doctors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Aktif',
  total_prescriptions INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- ------------------------------------------------------------
-- 6. TABLE: transactions (Header Transaksi Penjualan)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS transactions;
CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  trx_no TEXT NOT NULL UNIQUE,
  date TEXT NOT NULL,
  customer_id TEXT,
  customer_name TEXT,
  customer_member_no TEXT,
  doctor_id TEXT,
  doctor_name TEXT,
  prescription_markup_rate REAL DEFAULT 0,
  prescription_markup_amount REAL DEFAULT 0,
  prescription_racikan_fee REAL DEFAULT 0,
  cost_amount REAL DEFAULT 0,
  obat_total_amount REAL DEFAULT 0,
  non_obat_total_amount REAL DEFAULT 0,
  obat_cost_amount REAL DEFAULT 0,
  non_obat_cost_amount REAL DEFAULT 0,
  cashier_name TEXT NOT NULL,
  cashier_username TEXT NOT NULL,
  total_amount REAL NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('Tunai', 'QRIS', 'Transfer')),
  payment_amount REAL NOT NULL DEFAULT 0,
  change_amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'Selesai' CHECK (status IN ('Selesai', 'Dibatalkan')),
  cancel_reason TEXT,
  cancelled_by TEXT,
  cancelled_at TEXT,
  is_prescription INTEGER NOT NULL DEFAULT 0,
  prescription_formula_mode TEXT,
  prescription_formula_note TEXT,
  prescription_note TEXT,
  tax_type TEXT DEFAULT 'PPN',
  ppn_rate REAL DEFAULT 11,
  dpp_amount REAL DEFAULT 0,
  ppn_amount REAL DEFAULT 0,
  is_ppn_included INTEGER DEFAULT 1,
  operation_id TEXT,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
  FOREIGN KEY (doctor_id) REFERENCES doctors(id) ON DELETE SET NULL
);

-- ------------------------------------------------------------
-- 7. TABLE: transaction_items (Rincian Item Obat per Transaksi)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS transaction_items;
CREATE TABLE transaction_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id TEXT NOT NULL,
  medicine_id TEXT NOT NULL,
  medicine_code TEXT NOT NULL,
  medicine_name TEXT NOT NULL,
  unit TEXT NOT NULL,
  price REAL NOT NULL,
  qty INTEGER NOT NULL,
  subtotal REAL NOT NULL,
  is_ppn INTEGER DEFAULT 1,
  ppn_rate REAL DEFAULT 11,
  item_type TEXT DEFAULT 'obat' CHECK (item_type IN ('obat', 'non_obat')),
  unit_multiplier INTEGER DEFAULT 1,
  purchase_price REAL DEFAULT 0,
  no_batch TEXT,
  customer_id TEXT,
  customer_name TEXT,
  price_source TEXT DEFAULT 'normal' CHECK (price_source IN ('normal', 'customer')),
  unit_id TEXT,
  pricing_mode TEXT NOT NULL DEFAULT 'legacy' CHECK (pricing_mode IN ('normal', 'custom', 'legacy')),
  custom_price_id TEXT,
  custom_quantity INTEGER DEFAULT 1,
  custom_unit TEXT,
  custom_total_price REAL,
  margin_pct REAL DEFAULT 0,
  bhp_amount REAL DEFAULT 0,
  profit_amount REAL DEFAULT 0,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE,
  FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE RESTRICT
);

-- ------------------------------------------------------------
-- 8. TABLE: stock_history (Log Mutasi Stok Masuk, Keluar, & Penyesuaian)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS stock_history;
CREATE TABLE stock_history (
  id TEXT PRIMARY KEY,
  medicine_id TEXT NOT NULL,
  medicine_code TEXT NOT NULL,
  medicine_name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('masuk', 'keluar', 'penyesuaian')),
  amount INTEGER NOT NULL,
  prev_stock INTEGER NOT NULL,
  new_stock INTEGER NOT NULL,
  date TEXT NOT NULL,
  note TEXT,
  user_name TEXT NOT NULL,
  item_type TEXT DEFAULT 'obat' CHECK (item_type IN ('obat', 'non_obat')),
  tax_type TEXT DEFAULT 'PPN',
  purchase_price REAL DEFAULT 0,
  selling_price REAL DEFAULT 0,
  ppn_amount REAL DEFAULT 0,
  margin_pct REAL DEFAULT 0,
  bhp_amount REAL DEFAULT 0,
  no_batch TEXT,
  input_unit_id TEXT,
  input_unit TEXT,
  input_qty INTEGER,
  input_multiplier INTEGER,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  operation_id TEXT,
  transaction_id TEXT,
  actor_user_id TEXT,
  reversal_of TEXT,
  FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE CASCADE
);

CREATE TABLE inventory_operations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  reference TEXT,
  committed_at TEXT NOT NULL,
  result_json TEXT NOT NULL,
  FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE RESTRICT
);

CREATE TABLE auth_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE transaction_counters (
  day TEXT PRIMARY KEY,
  last_number INTEGER NOT NULL CHECK (last_number >= 0)
);

CREATE INDEX IF NOT EXISTS idx_stock_history_updated ON stock_history(updated_at DESC, date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_stock_history_medicine ON stock_history(medicine_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at);

-- ------------------------------------------------------------
-- 9. TABLE: cash_flows (Arus Kas Masuk & Keluar Non-Penjualan)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS cash_flows;
CREATE TABLE cash_flows (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('Pemasukan', 'Pengeluaran')),
  category TEXT NOT NULL,
  amount REAL NOT NULL,
  note TEXT,
  recorded_by TEXT NOT NULL
);

-- ------------------------------------------------------------
-- 10. TABLE: medicine_customer_prices (Harga Jual Spesifik per Customer)
-- ------------------------------------------------------------
DROP TABLE IF EXISTS medicine_customer_prices;
CREATE TABLE medicine_customer_prices (
  id TEXT PRIMARY KEY,
  medicine_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  price REAL NOT NULL DEFAULT 0,
  margin_pct REAL NOT NULL DEFAULT 0,
  bhp_amount REAL NOT NULL DEFAULT 0,
  inherit_parent INTEGER NOT NULL DEFAULT 1,
  UNIQUE(medicine_id, customer_id),
  FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
);

-- ------------------------------------------------------------
-- 11. TABLE: medicine_units (Konfigurasi multi-satuan)
-- ------------------------------------------------------------
CREATE TABLE medicine_units (
  id TEXT PRIMARY KEY,
  medicine_id TEXT NOT NULL,
  unit TEXT NOT NULL,
  multiplier_to_base INTEGER NOT NULL DEFAULT 1 CHECK (multiplier_to_base >= 1),
  sort_order INTEGER NOT NULL DEFAULT 0,
  price_per_base REAL NOT NULL DEFAULT 0,
  purchase_price_per_base REAL DEFAULT 0,
  selling_price REAL NOT NULL DEFAULT 0,
  margin_pct REAL NOT NULL DEFAULT 0,
  bhp_amount REAL NOT NULL DEFAULT 0,
  is_primary INTEGER NOT NULL DEFAULT 0,
  UNIQUE(medicine_id, unit),
  UNIQUE(medicine_id, sort_order),
  FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE CASCADE
);

CREATE TABLE medicine_unit_customer_prices (
  id TEXT PRIMARY KEY,
  medicine_id TEXT NOT NULL,
  medicine_unit_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  price_per_base REAL NOT NULL DEFAULT 0,
  selling_price REAL NOT NULL DEFAULT 0,
  margin_pct REAL NOT NULL DEFAULT 0,
  bhp_amount REAL NOT NULL DEFAULT 0,
  inherit_parent INTEGER NOT NULL DEFAULT 1,
  UNIQUE(medicine_unit_id, customer_id),
  FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE CASCADE,
  FOREIGN KEY (medicine_unit_id) REFERENCES medicine_units(id) ON DELETE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
);

-- ------------------------------------------------------------
-- 12. TABLE: medicine_custom_prices (Harga Paket Custom)
-- ------------------------------------------------------------
CREATE TABLE medicine_custom_prices (
  id TEXT PRIMARY KEY,
  medicine_id TEXT NOT NULL,
  unit_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  total_price REAL NOT NULL CHECK (total_price >= 0),
  margin_pct REAL NOT NULL DEFAULT 0,
  bhp_amount REAL NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(medicine_id, unit_id, quantity),
  FOREIGN KEY (medicine_id) REFERENCES medicines(id) ON DELETE CASCADE,
  FOREIGN KEY (unit_id) REFERENCES medicine_units(id) ON DELETE CASCADE
);

CREATE TABLE medicine_custom_price_customers (
  id TEXT PRIMARY KEY,
  custom_price_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  total_price REAL NOT NULL CHECK (total_price >= 0),
  margin_pct REAL NOT NULL DEFAULT 0,
  bhp_amount REAL NOT NULL DEFAULT 0,
  inherit_parent INTEGER NOT NULL DEFAULT 1,
  UNIQUE(custom_price_id, customer_id),
  FOREIGN KEY (custom_price_id) REFERENCES medicine_custom_prices(id) ON DELETE CASCADE,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
);
-- ------------------------------------------------------------
-- INDEXES FOR MAXIMUM QUERY PERFORMANCE
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_medicines_code ON medicines(code);
CREATE INDEX IF NOT EXISTS idx_medicines_category ON medicines(category);
CREATE INDEX IF NOT EXISTS idx_medicines_expired ON medicines(expired_date);
CREATE INDEX IF NOT EXISTS idx_transactions_trx_no ON transactions(trx_no);
CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_transactions_customer_date ON transactions(customer_id,date DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_doctor_date ON transactions(doctor_id,date DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_status_wib_date ON transactions(status,date(date,'+7 hours'),date DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_tax_type ON transactions(tax_type);
CREATE INDEX IF NOT EXISTS idx_transaction_items_trx ON transaction_items(transaction_id);
CREATE INDEX IF NOT EXISTS idx_transaction_items_medicine ON transaction_items(medicine_id,transaction_id);
CREATE INDEX IF NOT EXISTS idx_stock_history_med ON stock_history(medicine_id);
CREATE INDEX IF NOT EXISTS idx_stock_history_type_updated ON stock_history(type,updated_at DESC,date DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_stock_history_wib_date ON stock_history(date(date,'+7 hours'),updated_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_cash_flows_date ON cash_flows(date);
CREATE INDEX IF NOT EXISTS idx_cash_flows_wib_date ON cash_flows(date(date,'+7 hours'),date DESC,id DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_medicine ON medicine_customer_prices(medicine_id);
CREATE INDEX IF NOT EXISTS idx_mcp_customer ON medicine_customer_prices(customer_id);
CREATE INDEX IF NOT EXISTS idx_medicine_units_medicine ON medicine_units(medicine_id);
CREATE INDEX IF NOT EXISTS idx_medicine_unit_customer_prices_unit ON medicine_unit_customer_prices(medicine_unit_id);
CREATE INDEX IF NOT EXISTS idx_medicine_unit_customer_prices_customer ON medicine_unit_customer_prices(customer_id);
CREATE INDEX IF NOT EXISTS idx_medicine_custom_prices_medicine ON medicine_custom_prices(medicine_id);
CREATE INDEX IF NOT EXISTS idx_medicine_custom_price_customers_price ON medicine_custom_price_customers(custom_price_id);
CREATE INDEX IF NOT EXISTS idx_medicine_custom_price_customers_customer ON medicine_custom_price_customers(customer_id);

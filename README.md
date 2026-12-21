# Sistem Kasir Apotek Az Zainiyah

Aplikasi kasir & operasional apotek. Satu codebase untuk **dua mode**:

| Mode | Cara menjalankan | Database |
| ---- | ---------------- | -------- |
| **Web** | `npm run dev` (frontend) + `npm run dev:server` (API, port 3001) | `./apotek.db` |
| **Desktop (Electron / Windows .exe)** | `npm run electron:dev` (dev) atau `npm run electron:dist` (produksi) | Default `%APPDATA%/apotek-azzainiyah/apotek.db`, dapat dipindahkan dari Pengaturan ke folder lain |

Keduanya memakai API + SQLite yang sama (`src/server/app.ts`), jadi tidak ada
fork code — perubahan di satu mode otomatis berlaku di mode lain.

---

## 1. Mode Web (cara lama — tetap berfungsi penuh)

```bash
npm install
npm run dev:all        # Vite (3000) + API server (3001) sekaligus
```

Atau manual:

```bash
npm run dev            # terminal 1: frontend di http://localhost:3000
npm run dev:server     # terminal 2: API + SQLite di http://localhost:3001
```

```bash
npm run lint           # typecheck seluruh proyek
npm run build          # build frontend ke dist/
npx tsx server.test.ts # tes properti (P4–P7, P10)
```

## 2. Mode Desktop (Electron → Windows .exe)

### Menjalankan saat pengembangan

```bash
npm run electron:dev
```

Menjalankan Vite dev server + kompilasi main process + membuka jendela Electron.

### Membangun installer Windows

```bash
npm run electron:dist
```

Hasilnya di folder `release/`:

- `Apotek Az Zainiyah-Setup-1.0.0.exe` — installer NSIS (tidak butuh admin)
- `win-unpacked/ApotekAzZainiyah.exe` — versi portable (bisa di-copy langsung)

Detail teknis:

- Main process (`electron/main.ts`) menjalankan API Express + SQLite **di dalam
  proses** dan memuat build frontend (`dist/`) lewat `file://`.
- `better-sqlite3` v13 memakai prebuild N-API yang kompatibel dengan Node **dan**
  Electron, sehingga `npmRebuild: false` — tidak perlu Python/MSVC saat build.
- `sqlite/schema.sql` ikut dibundel lewat `extraResources`.

## 3. Printer Thermal & Cetak Otomatis

Di menu **Pengaturan → Printer Thermal & Cetak Otomatis** (khusus admin):

- **Lebar kertas** — pilih `58mm` atau `80mm` sesuai printer thermal.
- **Pilih printer** — daftar printer Windows (kosongkan = printer default sistem).
- **Auto Print** — struk langsung dicetak otomatis setelah transaksi POS selesai.
- **Test Printer** — mencetak struk uji untuk memastikan konfigurasi benar.

Pengaturan ini disimpan di tabel `settings` database, jadi bertahan antar-version.

### Lokasi penyimpanan data desktop

Admin dapat membuka **Pengaturan → Lokasi Penyimpanan Data → Pindahkan Data ke Folder Lain**
untuk memilih folder pada partisi lain, misalnya `D:\DataApotek`. Aplikasi akan
memverifikasi hasil copy SQLite, menyimpan backup database lama dengan suffix
timestamp, lalu memakai lokasi baru setelah reload. File pointer lokasi disimpan
sebagai metadata kecil di `%APPDATA%/apotek-azzainiyah/storage-location.json`;
database lama tidak dihapus.

Pada mode web, fitur printer menampilkan catatan bahwa fungsinya hanya tersedia
di aplikasi desktop (struk web tetap dicetak lewat dialog browser).

## 4. Upgrade Aman (tidak merusak SQLite)

Database **tidak pernah disimpan di folder aplikasi**. Lokasi default adalah
`%APPDATA%/apotek-azzainiyah/apotek.db`, tetapi dapat dipindahkan ke folder custom
melalui Pengaturan. Mengganti installer versi baru tidak menyentuh database
aktif maupun backup.

Skema dimigrasikan **secara aditif** saat aplikasi dinyalakan
(`applyMigrations` di `src/server/app.ts`):

- `CREATE TABLE IF NOT EXISTS` (tanpa `DROP`) — tabel lama tetap utuh.
- Migrasi versi dicatat di `PRAGMA user_version`.
- Perubahan ke depan cukup menambah entri di array `MIGRATIONS` (mis. kolom baru
  lewat `ALTER TABLE ... ADD COLUMN`); nomor skema mengikuti jumlah entri.

Cara melakukan rilis versi berikutnya:

1. Naikkan `version` di `package.json` (mis. `1.0.0` → `1.1.0`).
2. Bila skema berubah: tambah migration baru di `src/server/app.ts` + perbarui
   `sqlite/schema.sql` untuk database baru.
3. `npm run electron:dist` → installer baru. Data lama otomatis di-upgrade
   saat user membuka aplikasi, tanpa kehilangan satu pun baris.

## 5. Konsistensi stok dan pemeriksaan

- Penjualan, penerimaan, koreksi, stok awal, dan pembatalan menulis stok, transaksi,
  dan riwayat dalam satu transaksi SQLite. Setiap tindakan membawa `operationId`
  sehingga retry dengan ID dan payload yang sama tidak menggandakan stok.
- Writer memakai `BEGIN IMMEDIATE`, batas tunggu lock, dan retry terbatas untuk
  `SQLITE_BUSY`; hasil sukses baru dikirim setelah commit.
- POS memuat katalog inti tanpa relasi harga; detail satu barang diminta ketika
  dipilih atau discan. Indeks barcode dan teks pencarian dibuat sekali, katalog
  menampilkan maksimal 30 kartu, dan scan diproses berurutan.
- Dashboard tidak mengunduh seluruh transaksi atau riwayat saat login. Daftar
  transaksi, stok masuk/opname, detail riwayat barang, dan arus kas mengambil
  halaman langsung dari SQLite. Laporan dan ekspor membaca snapshot konsisten
  hanya untuk rentang tanggal yang dipilih; neraca memakai agregasi SQLite.
- Riwayat penjualan customer/dokter juga difilter dan dipaginasi di server;
  endpoint daftar lama tanpa batas ditutup. Detail hingga 100 barang dapat
  dimuat batch dalam maksimal tujuh query.
- Pemindahan dan backup database desktop memakai SQLite backup API agar isi WAL
  ikut dalam snapshot.

Pemeriksaan proyek:

```bash
npm run lint
npm run test:storage
npm run test:multi-unit
npm run test:unit-sync
npm run test:pos-autocomplete
npm run test:report-pdf
npm run test:inventory-operations
npm run test:inventory-crash
npm run test:api-idempotency
npm run test:medicine-search-performance
npm run test:catalog-data-volume
npm run test:seed-desktop
```

## 6. Data uji desktop Windows

Seeder menambahkan **15.000 obat dan 1.000 barang non-obat** ke database yang dipilih,
beserta 1.500 customer, 150 dokter, 3.000 transaksi, 9.000 item transaksi, 1.000 arus
kas, multi-satuan, harga khusus, dan riwayat stok. Nama barang memakai label uji; akun,
password, pengaturan, dan konfigurasi printer tidak diubah.

1. Saat aplikasi masih terbuka, buka **Pengaturan → Lokasi Penyimpanan Data** dan salin path database.
2. Keluar dari aplikasi desktop sepenuhnya.
3. Dari root repo jalankan:

   ```powershell
   npm run seed:desktop -- --db "C:\path\yang-terlihat-di-pengaturan\apotek.db"
   ```

4. Saat diminta, ketik `YA` untuk mengonfirmasi aplikasi telah ditutup. Seeder membuat backup SQLite di sebelah database, memverifikasinya, lalu menulis fixture dalam satu transaksi. Simpan path backup yang dicetak di terminal.
5. Buka desktop kembali. Coba katalog dengan kode `SEED15K-O-00002`, POS, data customer/dokter `Pelanggan Uji` / `Dokter Uji`, stok masuk dan opname, transaksi dan pembatalan, laporan, serta arus kas.

Seeder mendukung database skema 63 sampai versi aplikasi saat ini. Setelah backup terverifikasi, seeder menjalankan migrasi aplikasi yang tertunda dan memastikan tabel pendukung operasi (`inventory_operations`, `auth_sessions`, `transaction_counters`) ada sebelum menulis fixture; migrasi dan fixture berada dalam satu transaksi. Skema di bawah versi 63, database yang lebih baru, atau database yang sudah berisi kode `SEED15K` ditolak. Jika migrasi atau pengisian gagal, semuanya dibatalkan dan backup tetap tersedia. Akun dan pengaturan tidak diubah.

Untuk kembali ke kondisi sebelum seeding, tutup aplikasi sepenuhnya lalu jalankan dengan path backup yang dicetak oleh seeder:

```powershell
npm run restore:desktop -- --db "C:\path\apotek.db" --backup "C:\path\apotek.db.backup-TIMESTAMP"
```

Ketik `YA` saat diminta. Perintah ini membuat backup keselamatan dari database saat ini lalu memulihkan snapshot awal melalui SQLite backup API. Jika snapshot awal memakai skema lama yang didukung, migrasi aplikasi dijalankan kembali agar database siap dibuka. Perubahan setelah seeding ikut hilang dari database aktif.

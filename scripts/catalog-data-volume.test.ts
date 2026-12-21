import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createServerApp } from '../src/server/app.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apotek-catalog-volume-'));
const serverApp = createServerApp({ dbPath: path.join(tempDir, 'volume.db') });
const { db, app } = serverApp;
const server = app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

async function request(route: string, body?: Record<string, unknown>, token = '') {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(baseUrl + route, {
    method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { response, json: await response.json() as { data?: any; error?: string } };
}

try {
  const bootstrap = await request('/api/auth/bootstrap', { name: 'Perf Admin', username: 'perf-admin', password: 'performance-password-123' });
  assert.equal(bootstrap.response.ok, true, bootstrap.json.error);
  const token = bootstrap.json.data.token as string;
  const medicines: Array<{ id: string; code: string; name: string }> = [];
  const insertMedicine = db.prepare(`INSERT INTO medicines (id,code,name,category,price,stock,min_stock,unit,expired_date,is_active)
    VALUES (@id,@code,@name,'Obat Bebas',1000,100,5,'Tablet','2035-01-01',1)`);
  const insertHistory = db.prepare(`INSERT INTO stock_history (id,medicine_id,medicine_code,medicine_name,type,amount,prev_stock,new_stock,date,note,user_name)
    VALUES (@id,@medicineId,@code,@name,@type,1,0,1,@date,'volume fixture','perf test')`);
  const seed = db.transaction(() => {
    for (let i = 0; i < 10_000; i++) {
      const medicine = { id: `volume-med-${i}`, code: `00${String(i).padStart(6, '0')}`, name: `Volume Medicine ${i}` };
      medicines.push(medicine);
      insertMedicine.run(medicine);
    }
    for (let i = 0; i < 100_000; i++) {
      const medicine = medicines[i % medicines.length];
      insertHistory.run({
        id: `volume-history-${i}`, medicineId: medicine.id, code: medicine.code, name: medicine.name,
        type: i % 2 === 0 ? 'masuk' : 'keluar', date: `2026-01-${String((i % 28) + 1).padStart(2, '0')} 12:00:00`,
      });
    }
  });
  seed.immediate();

  const reportDate = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const reportTimestamp = `${reportDate}T10:00:00.000+07:00`;
  const insertTransaction = db.prepare(`INSERT INTO transactions (id,trx_no,date,cashier_name,cashier_username,total_amount,payment_method,payment_amount,change_amount)
    VALUES (@id,@trxNo,@date,'Perf Admin','perf-admin',1000,'Tunai',1000,0)`);
  const insertTransactionItem = db.prepare(`INSERT INTO transaction_items (transaction_id,medicine_id,medicine_code,medicine_name,unit,price,qty,subtotal)
    VALUES (@transactionId,@medicineId,@code,@name,'Tablet',1000,1,1000)`);
  const seedTransactions = db.transaction(() => {
    for (let index = 0; index < 10_000; index++) {
      const medicine = medicines[index];
      const id = `volume-transaction-${index}`;
      insertTransaction.run({ id, trxNo: `VOL-${String(index).padStart(6, '0')}`, date: reportTimestamp });
      insertTransactionItem.run({ transactionId: id, medicineId: medicine.id, code: medicine.code, name: medicine.name });
    }
  });
  seedTransactions.immediate();

  const catalogStarted = performance.now();
  const catalog = await request('/api/medicines/catalog', undefined, token);
  const catalogElapsed = performance.now() - catalogStarted;
  assert.equal(catalog.response.ok, true, catalog.json.error);
  assert.equal(catalog.json.data.length, 10_000);
  assert.equal(catalog.json.data[0].units, undefined, 'catalog excludes unit/customer price relations');

  const historyStarted = performance.now();
  const history = await request('/api/stock_history/page?type=masuk&page=1&pageSize=20', undefined, token);
  const historyElapsed = performance.now() - historyStarted;
  assert.equal(history.response.ok, true, history.json.error);
  assert.equal(history.json.data.rows.length, 20);
  assert.equal(history.json.data.total, 50_000);

  const reportStarted = performance.now();
  const report = await request(`/api/reports/snapshot?from=${reportDate}&to=${reportDate}&history=0&status=Selesai`, undefined, token);
  const reportElapsed = performance.now() - reportStarted;
  assert.equal(report.response.ok, true, report.json.error);
  assert.equal(report.json.data.transactions.length, 10_000);
  assert.equal(report.json.data.transactions[0].items.length, 1);
  assert.ok(reportElapsed < 1500, `10k transaction report snapshot took ${reportElapsed.toFixed(1)}ms`);

  console.log(`10k catalog: ${catalogElapsed.toFixed(1)}ms; 100k history first page: ${historyElapsed.toFixed(1)}ms; 10k report snapshot: ${reportElapsed.toFixed(1)}ms ✓`);
} finally {
  await new Promise<void>(resolve => server.close(() => resolve()));
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}

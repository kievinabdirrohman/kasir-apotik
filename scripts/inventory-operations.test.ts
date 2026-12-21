import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServerApp } from '../src/server/app.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apotek-inventory-'));
const dbPath = path.join(tempDir, 'inventory.db');
const primary = createServerApp({ dbPath });
const secondary = createServerApp({ dbPath });

async function listen(app: typeof primary.app): Promise<{ server: ReturnType<typeof app.listen>; baseUrl: string }> {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', () => resolve()));
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

const first = await listen(primary.app);
const second = await listen(secondary.app);
let token = '';

async function raw(baseUrl: string, pathname: string, body?: Record<string, unknown>, auth = token) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (auth) headers.set('Authorization', `Bearer ${auth}`);
  const response = await fetch(baseUrl + pathname, {
    method: body ? 'POST' : 'GET', headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { response, json: await response.json() as { success: boolean; data?: any; error?: string; code?: string } };
}

async function send(baseUrl: string, pathname: string, body: Record<string, unknown>, method = 'POST', auth = token) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (auth) headers.set('Authorization', `Bearer ${auth}`);
  const response = await fetch(baseUrl + pathname, { method, headers, body: JSON.stringify(body) });
  return { response, json: await response.json() as { success: boolean; data?: any; error?: string; code?: string } };
}

async function stock(): Promise<number> {
  return (primary.db.prepare('SELECT stock FROM medicines WHERE id=?').get('race-med') as { stock: number }).stock;
}

try {
  const unauthenticated = await raw(first.baseUrl, '/api/medicines', undefined, '');
  assert.equal(unauthenticated.response.status, 401);

  const bootstrap = await send(first.baseUrl, '/api/auth/bootstrap', {
    name: 'Inventory Admin', username: 'inventory-admin', password: 'inventory-password-123',
  });
  assert.equal(bootstrap.response.ok, true, bootstrap.json.error);
  token = bootstrap.json.data.token;
  for (const index of ['idx_transactions_customer_date', 'idx_transactions_doctor_date', 'idx_transaction_items_medicine']) {
    assert.ok(primary.db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?").get(index), `${index} should be installed by schema migration`);
  }

  const medicine = await send(first.baseUrl, '/api/medicines', {
    operationId: randomUUID(), id: 'race-med', code: 'RACE-001', name: 'Concurrency Test',
    category: 'Obat Bebas', price: 1000, purchasePrice: 500, stock: 100, minStock: 0,
    unit: 'Pcs', unitMultiplier: 1, expiredDate: '2035-01-01', isActive: true,
    units: [{ id: 'race-unit', unit: 'Pcs', multiplierToBase: 1, pricePerBase: 1000, purchasePricePerBase: 500, isPrimary: true }],
  });
  assert.equal(medicine.response.ok, true, medicine.json.error);

  const insertBatchMedicine = primary.db.prepare(`INSERT INTO medicines (id,code,name,category,price,stock,min_stock,unit,expired_date,is_active)
    VALUES (@id,@code,@name,'Obat Bebas',1000,0,0,'Pcs','2035-01-01',1)`);
  for (let index = 0; index < 99; index++) {
    insertBatchMedicine.run({ id: `batch-med-${index}`, code: `BATCH-${index}`, name: `Batch medicine ${index}` });
  }

  const catalog = await raw(first.baseUrl, '/api/medicines/catalog');
  assert.equal(catalog.response.ok, true, catalog.json.error);
  const catalogMedicine = catalog.json.data.find((row: { id: string }) => row.id === 'race-med');
  assert.equal(catalogMedicine.units, undefined, 'POS catalog omits relational price details');
  assert.equal(catalogMedicine.stock, 100);
  const medicineDetails = await raw(first.baseUrl, '/api/medicines/race-med');
  assert.equal(medicineDetails.response.ok, true, medicineDetails.json.error);
  assert.equal(medicineDetails.json.data.units.length, 1, 'selected medicine detail loads its units');
  let detailQueryCount = 0;
  const originalPrepare = primary.db.prepare.bind(primary.db);
  const instrumentedDb = primary.db as unknown as { prepare: (...args: unknown[]) => unknown };
  instrumentedDb.prepare = (...args: unknown[]) => {
    detailQueryCount++;
    return originalPrepare(...args as [string]);
  };
  const batchedDetails = await send(first.baseUrl, '/api/medicines/details', {
    ids: ['race-med', ...Array.from({ length: 99 }, (_, index) => `batch-med-${index}`)],
  });
  instrumentedDb.prepare = originalPrepare;
  assert.equal(batchedDetails.response.ok, true, batchedDetails.json.error);
  assert.equal(batchedDetails.json.data.length, 100);
  assert.ok(detailQueryCount <= 7, `100 medicine details must use at most 7 SQL queries, got ${detailQueryCount}`);
  const oversizedDetails = await send(first.baseUrl, '/api/medicines/details', {
    ids: Array.from({ length: 101 }, (_, index) => `batch-med-${index}`),
  });
  assert.equal(oversizedDetails.response.status, 400);

  const unsafeImport = await send(first.baseUrl, '/api/reset', {
    operationId: randomUUID(), settings: {}, medicines: [], customers: [], doctors: [],
    transactions: [], stockHistory: [], cashFlows: [],
  });
  assert.equal(unsafeImport.response.status, 409, 'legacy import cannot overwrite a populated database');
  assert.equal(unsafeImport.json.code, 'IMPORT_REQUIRES_EMPTY_DATABASE');
  assert.equal(await stock(), 100);

  const dashboard = await raw(first.baseUrl, `/api/dashboard/summary?from=${new Date().toISOString().slice(0, 10)}`);
  assert.equal(dashboard.response.ok, true, dashboard.json.error);
  assert.equal(Array.isArray(dashboard.json.data.daily), true);

  const purchaseOperation = randomUUID();
  const purchase = { operationId: purchaseOperation, reference: { supplier: 'PBF Test', invoiceNo: 'INV-001' }, items: [
    { medicineId: 'race-med', amount: 12, note: 'Penerimaan uji baris 1' },
    { medicineId: 'race-med', amount: 8, note: 'Penerimaan uji baris 2' },
  ] };
  assert.equal((await send(first.baseUrl, '/api/inventory/receipts', purchase)).response.ok, true);
  assert.equal((await send(second.baseUrl, '/api/inventory/receipts', purchase)).response.ok, true);
  assert.equal(await stock(), 120, 'replay must not add stock twice');

  const duplicateInvoice = await raw(second.baseUrl, '/api/inventory/receipts/check?supplier=PBF%20Test&invoiceNo=INV-001');
  assert.equal(duplicateInvoice.json.data.duplicate, true);

  const stockHistoryPage = await raw(first.baseUrl, '/api/stock_history/page?type=masuk&page=1&pageSize=1&search=Penerimaan');
  assert.equal(stockHistoryPage.response.ok, true, stockHistoryPage.json.error);
  assert.equal(stockHistoryPage.json.data.total, 2, 'repeated medicine lines are both recorded while their quantities accumulate');
  assert.equal(stockHistoryPage.json.data.rows.length, 1);
  assert.equal((await raw(first.baseUrl, '/api/stock_history')).response.status, 410, 'unbounded stock history reads are retired');
  assert.equal((await raw(first.baseUrl, '/api/transactions')).response.status, 410, 'unbounded transaction reads are retired');
  assert.equal((await raw(first.baseUrl, '/api/cash_flows')).response.status, 410, 'unbounded cash-flow reads are retired');

  const idempotencyConflict = await send(second.baseUrl, '/api/inventory/receipts', {
    ...purchase, items: [{ medicineId: 'race-med', amount: 21, note: 'payload berbeda' }],
  });
  assert.equal(idempotencyConflict.response.status, 409);
  assert.equal(idempotencyConflict.json.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(await stock(), 120);

  const concurrentReplayId = randomUUID();
  const concurrentReplay = { operationId: concurrentReplayId, items: [{ medicineId: 'race-med', amount: 7, note: 'Replay paralel' }] };
  const parallelSameOperation = await Promise.all([
    send(first.baseUrl, '/api/inventory/receipts', concurrentReplay),
    send(second.baseUrl, '/api/inventory/receipts', concurrentReplay),
  ]);
  assert.deepEqual(parallelSameOperation.map(result => result.response.status), [200, 200]);
  assert.equal(await stock(), 127, 'parallel replay across two SQLite connections applies once');

  const parallelReceipts = await Promise.all([
    send(first.baseUrl, '/api/inventory/receipts', { operationId: randomUUID(), items: [{ medicineId: 'race-med', amount: 20, note: 'Beli A' }] }),
    send(second.baseUrl, '/api/inventory/receipts', { operationId: randomUUID(), items: [{ medicineId: 'race-med', amount: 10, note: 'Beli B' }] }),
  ]);
  assert.deepEqual(parallelReceipts.map(result => result.response.status), [200, 200]);
  assert.equal(await stock(), 157, 'concurrent purchases are both included');

  const lockStockBefore = await stock();
  const lockRetryOperation = { operationId: randomUUID(), items: [{ medicineId: 'race-med', amount: 3, note: 'Retry setelah lock' }] };
  primary.db.exec('BEGIN IMMEDIATE');
  const lockTimeout = await send(second.baseUrl, '/api/inventory/receipts', lockRetryOperation);
  assert.equal(lockTimeout.response.status, 503);
  assert.equal(lockTimeout.json.code, 'DATABASE_BUSY');
  assert.equal(await stock(), lockStockBefore, 'busy timeout leaves stock and operation journal untouched');
  primary.db.exec('ROLLBACK');
  const afterLockReleased = await send(first.baseUrl, '/api/inventory/receipts', lockRetryOperation);
  assert.equal(afterLockReleased.response.ok, true, afterLockReleased.json.error);
  assert.equal(await stock(), lockStockBefore + 3, 'retry with the same operation ID applies once after lock release');

  const staleRevision = (primary.db.prepare('SELECT revision FROM medicines WHERE id=?').get('race-med') as { revision: number }).revision - 1;
  const staleAdjustment = await send(first.baseUrl, '/api/inventory/adjustments', {
    operationId: randomUUID(), items: [{ medicineId: 'race-med', newStock: 5, expectedRevision: staleRevision, note: 'Opname stale' }],
  });
  assert.equal(staleAdjustment.response.status, 409);
  assert.equal(staleAdjustment.json.code, 'STALE_REVISION');
  assert.equal(await stock(), lockStockBefore + 3);

  const beforeBulkRollback = await stock();
  const failedBulk = await send(first.baseUrl, '/api/inventory/receipts', {
    operationId: randomUUID(), items: [
      { medicineId: 'race-med', amount: 8, note: 'harus rollback' },
      { medicineId: 'zzz-missing-med', amount: 2, note: 'item gagal' },
    ],
  });
  assert.equal(failedBulk.response.status, 404);
  assert.equal(await stock(), beforeBulkRollback, 'bulk failure rolls back earlier items');

  primary.db.exec(`CREATE TRIGGER injected_history_failure BEFORE INSERT ON stock_history
    WHEN NEW.note='force rollback' BEGIN SELECT RAISE(ABORT,'injected history failure'); END`);
  const rollbackOperation = randomUUID();
  const failedJournal = await send(first.baseUrl, '/api/inventory/receipts', {
    operationId: rollbackOperation, items: [{ medicineId: 'race-med', amount: 5, note: 'force rollback' }],
  });
  assert.equal(failedJournal.response.status, 500);
  assert.equal(await stock(), beforeBulkRollback, 'stock update rolls back when journal insert fails');
  assert.equal((primary.db.prepare('SELECT COUNT(*) AS count FROM inventory_operations WHERE id=?').get(rollbackOperation) as { count: number }).count, 0);
  primary.db.exec('DROP TRIGGER injected_history_failure');

  const currentRevision = (primary.db.prepare('SELECT revision FROM medicines WHERE id=?').get('race-med') as { revision: number }).revision;
  const setTestStock = await send(first.baseUrl, '/api/inventory/adjustments', {
    operationId: randomUUID(), items: [{ medicineId: 'race-med', newStock: 10, expectedRevision: currentRevision, note: 'Stok awal uji race sale' }],
  });
  assert.equal(setTestStock.response.ok, true, setTestStock.json.error);

  const customer = await send(first.baseUrl, '/api/customers', {
    id: 'report-customer', memberNo: 'MBR-REPORT', name: 'Report Customer', phone: '081234567890',
    address: '', status: 'Aktif', totalSpent: 0, totalTransactions: 0, createdAt: new Date().toISOString(),
  });
  assert.equal(customer.response.ok, true, customer.json.error);
  const doctor = await send(first.baseUrl, '/api/doctors', {
    id: 'report-doctor', name: 'Report Doctor', phone: '081234567891', status: 'Aktif',
    totalPrescriptions: 0, createdAt: new Date().toISOString(),
  });
  assert.equal(doctor.response.ok, true, doctor.json.error);

  const salePayload = (operationId: string) => ({
    operationId, totalAmount: 7000, paymentAmount: 7000, paymentMethod: 'Tunai', isPrescription: true,
    customerId: 'report-customer', doctorId: 'report-doctor',
    taxType: 'NON_PPN', ppnRate: 0, isPpnIncluded: false,
    items: [{ medicineId: 'race-med', medicineCode: 'RACE-001', medicineName: 'Concurrency Test',
      unit: 'Pcs', unitId: 'race-unit', unitMultiplier: 1, price: 1000, qty: 7, subtotal: 7000,
      purchasePrice: 500, priceSource: 'normal', pricingMode: 'normal', isPpn: false, marginPct: 0, bhpAmount: 0 }],
  });
  const parallelSales = await Promise.all([
    send(first.baseUrl, '/api/transactions', salePayload(randomUUID())),
    send(second.baseUrl, '/api/transactions', salePayload(randomUUID())),
  ]);
  assert.equal(parallelSales.filter(result => result.response.ok).length, 1, 'only one sale may consume the available stock');
  assert.equal(parallelSales.filter(result => result.response.status === 409).length, 1);
  assert.equal(await stock(), 3, 'stock cannot become negative');

  const committedSale = parallelSales.find(result => result.response.ok)!.json.data;
  const transactionPage = await raw(first.baseUrl, '/api/transactions/page?page=1&pageSize=1&status=Selesai');
  assert.equal(transactionPage.response.ok, true, transactionPage.json.error);
  assert.equal(transactionPage.json.data.total, 1);
  assert.equal(transactionPage.json.data.rows[0].items.length, 1);
  assert.equal(transactionPage.json.data.summary.prescription_sales, 7000);
  assert.equal(transactionPage.json.data.summary.prescription_count, 1);
  const customerHistory = await raw(first.baseUrl, '/api/transactions/page?customerId=report-customer&page=1&pageSize=10');
  assert.equal(customerHistory.json.data.total, 1, 'customer history filter is applied before paging');
  const doctorHistory = await raw(first.baseUrl, '/api/transactions/page?doctorId=report-doctor&page=1&pageSize=10');
  assert.equal(doctorHistory.json.data.total, 1, 'doctor history filter is applied before paging');
  const initialFinanceSummary = await raw(first.baseUrl, '/api/finances/summary');
  assert.equal(initialFinanceSummary.response.ok, true, initialFinanceSummary.json.error);
  assert.equal(initialFinanceSummary.json.data.lifetime.sales_obat, 7000);
  assert.equal(initialFinanceSummary.json.data.lifetime.hpp_obat, 3500);
  const financeDate = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const cashFlow = await send(first.baseUrl, '/api/cash_flows', {
    type: 'Pemasukan', category: 'Operasional', amount: 1200, note: 'Uji filter laporan',
    date: `${financeDate}T10:00:00.000+07:00`, recordedBy: 'Inventory Admin',
  });
  assert.equal(cashFlow.response.ok, true, cashFlow.json.error);
  assert.equal(cashFlow.json.data.recordedBy, 'Inventory Admin', 'cash flow actor is read from the authenticated session');
  const cashFlowPage = await raw(first.baseUrl, `/api/cash_flows/page?from=${financeDate}&to=${financeDate}&type=Pemasukan&search=filter&page=1&pageSize=20`);
  assert.equal(cashFlowPage.response.ok, true, cashFlowPage.json.error);
  assert.equal(cashFlowPage.json.data.total, 1);
  assert.equal(cashFlowPage.json.data.rows[0].id, cashFlow.json.data.id);
  assert.equal(cashFlowPage.json.data.summary.income, 1200);
  const invalidCashFlowPage = await raw(first.baseUrl, '/api/cash_flows/page?from=2026-02-30');
  assert.equal(invalidCashFlowPage.response.status, 400);
  const updatedFinanceSummary = await raw(first.baseUrl, '/api/finances/summary');
  assert.equal(updatedFinanceSummary.json.data.lifetime.income, 1200);
  const reportPeriodSnapshot = await raw(first.baseUrl, `/api/reports/snapshot?from=${financeDate}&to=${financeDate}&history=0`);
  assert.equal(reportPeriodSnapshot.response.ok, true, reportPeriodSnapshot.json.error);
  assert.equal(reportPeriodSnapshot.json.data.transactions.some((row: { id: string }) => row.id === committedSale.id), true);
  assert.equal(reportPeriodSnapshot.json.data.stockHistory.length, 0);
  assert.equal(reportPeriodSnapshot.json.data.cashFlows.some((row: { id: string }) => row.id === cashFlow.json.data.id), true);
  const reportDate = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const reportSnapshot = await raw(first.baseUrl, `/api/reports/snapshot?from=${reportDate}&to=${reportDate}`);
  assert.equal(reportSnapshot.response.ok, true, reportSnapshot.json.error);
  assert.equal(reportSnapshot.json.data.transactions.some((row: { id: string }) => row.id === committedSale.id), true);
  assert.equal(reportSnapshot.json.data.stockHistory.some((row: { transactionId: string }) => row.transactionId === committedSale.id), true);
  const invalidSnapshot = await raw(first.baseUrl, '/api/reports/snapshot?from=2026-02-30&to=2026-02-30');
  assert.equal(invalidSnapshot.response.status, 400);
  const cancellation = await Promise.all([
    send(first.baseUrl, `/api/transactions/${committedSale.id}/cancel`, { operationId: randomUUID(), cancel_reason: 'race test' }, 'PUT'),
    send(second.baseUrl, `/api/transactions/${committedSale.id}/cancel`, { operationId: randomUUID(), cancel_reason: 'race test' }, 'PUT'),
  ]);
  assert.deepEqual(cancellation.map(result => result.response.status), [200, 200]);
  assert.equal(await stock(), 10, 'concurrent cancellation restores stock once');
  assert.equal((primary.db.prepare("SELECT COUNT(*) AS count FROM stock_history WHERE transaction_id=? AND reversal_of IS NOT NULL").get(committedSale.id) as { count: number }).count, 1);
  assert.equal((primary.db.prepare('SELECT total_transactions FROM customers WHERE id=?').get('report-customer') as { total_transactions: number }).total_transactions, 0);
  assert.equal((primary.db.prepare('SELECT total_prescriptions FROM doctors WHERE id=?').get('report-doctor') as { total_prescriptions: number }).total_prescriptions, 0);
  const completedSnapshot = await raw(first.baseUrl, `/api/reports/snapshot?from=${reportDate}&to=${reportDate}&history=0&status=Selesai`);
  assert.equal(completedSnapshot.response.ok, true, completedSnapshot.json.error);
  assert.equal(completedSnapshot.json.data.transactions.some((row: { id: string }) => row.id === committedSale.id), false, 'status-filtered report snapshot excludes canceled transactions');
  assert.equal((await raw(first.baseUrl, `/api/reports/snapshot?from=${reportDate}&to=${reportDate}&status=invalid`)).response.status, 400);
  const mixedInventoryRace = await Promise.all([
    send(first.baseUrl, '/api/inventory/receipts', { operationId: randomUUID(), items: [{ medicineId: 'race-med', amount: 6, note: 'Beli bersamaan jual' }] }),
    send(second.baseUrl, '/api/transactions', salePayload(randomUUID())),
  ]);
  assert.deepEqual(mixedInventoryRace.map(result => result.response.status), [200, 200]);
  assert.equal(await stock(), 9, 'concurrent purchase and sale preserve the net stock delta');

  const cashier = await send(first.baseUrl, '/api/users', {
    name: 'Cashier', username: 'test-cashier', password: 'cashier-password-123', role: 'kasir', status: 'aktif', createdAt: new Date().toISOString(),
  });
  assert.equal(cashier.response.ok, true, cashier.json.error);
  const cashierLogin = await send(first.baseUrl, '/api/auth/login', { username: 'test-cashier', password: 'cashier-password-123' }, 'POST', '');
  assert.equal(cashierLogin.response.ok, true);
  const cashierToken = cashierLogin.json.data.token as string;
  const cashierAdjustment = await send(first.baseUrl, '/api/inventory/adjustments', {
    operationId: randomUUID(), items: [{ medicineId: 'race-med', newStock: 1, expectedRevision: currentRevision, note: 'role test' }],
  }, 'POST', cashierToken);
  assert.equal(cashierAdjustment.response.status, 403);
  const cashierReceipt = await sendWithToken(first.baseUrl, '/api/inventory/receipts', {
    operationId: randomUUID(), items: [{ medicineId: 'race-med', amount: 1, note: 'Kasir boleh terima' }],
  }, cashierToken);
  assert.equal(cashierReceipt.response.status, 200);
  const deleteAuditedCashier = await send(first.baseUrl, `/api/users/${cashier.json.data.id}`, {}, 'DELETE');
  assert.equal(deleteAuditedCashier.response.ok, true, deleteAuditedCashier.json.error);
  assert.equal((primary.db.prepare('SELECT status FROM users WHERE id=?').get(cashier.json.data.id) as { status: string }).status, 'nonaktif');
  assert.equal((primary.db.prepare('SELECT COUNT(*) AS count FROM auth_sessions WHERE user_id=?').get(cashier.json.data.id) as { count: number }).count, 0);

  console.log('Inventory operation concurrency/rollback: passed ✓');
} finally {
  await Promise.all([first.server, second.server].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  primary.db.close();
  secondary.db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}

async function sendWithToken(baseUrl: string, pathname: string, body: Record<string, unknown>, authToken: string) {
  const response = await fetch(baseUrl + pathname, {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${authToken}` },
    body: JSON.stringify(body),
  });
  return { response, json: await response.json() as { success: boolean; data?: any; error?: string; code?: string } };
}

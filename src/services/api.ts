import type {
  Medicine,
  Customer,
  Doctor,
  User,
  Transaction,
  StockHistory,
  CashFlow,
  PharmacySettings,
  MedicineCustomerPrice,
  MedicineCustomPrice,
} from '../types';

let cachedBaseUrl: string | null = null;
const TOKEN_KEY = 'apotek_auth_token';
const PENDING_PREFIX = 'apotek_pending_inventory:';

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) { super(message); this.status = status; this.code = code; }
}

function sessionStore(): Storage | null {
  return typeof window === 'undefined' ? null : window.sessionStorage;
}

export function setAuthSession(token: string, user: User): void {
  sessionStore()?.setItem(TOKEN_KEY, token);
  sessionStore()?.setItem('apotek_active_user', JSON.stringify(user));
}

export function clearAuthSession(): void {
  sessionStore()?.removeItem(TOKEN_KEY);
  sessionStore()?.removeItem('apotek_active_user');
}

/**
 * Resolve the API base URL once:
 *  - Desktop (Electron): the in-process server started by electron/main.ts
 *  - Web: VITE_API_URL, falling back to the standalone dev server
 */
async function getBaseUrl(): Promise<string> {
  if (cachedBaseUrl) return cachedBaseUrl;
  const desktopApi = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (desktopApi?.getApiBase) {
    cachedBaseUrl = await desktopApi.getApiBase();
    return cachedBaseUrl;
  }
  cachedBaseUrl = import.meta.env.VITE_API_URL || 'http://localhost:3001';
  return cachedBaseUrl;
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const baseUrl = await getBaseUrl();
  let res: Response;
  try {
    const headers = new Headers(options?.headers);
    const token = sessionStore()?.getItem(TOKEN_KEY);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    res = await fetch(baseUrl + path, { ...options, headers });
  } catch {
    throw new Error(`Server tidak dapat dijangkau di ${baseUrl}. Pastikan server berjalan dengan: tsx server.ts`);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/api/auth/login') clearAuthSession();
    throw new ApiError(typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`, res.status, typeof body?.code === 'string' ? body.code : undefined);
  }
  const body = await res.json();
  return body.data as T;
}

export function getAuthStatus(): Promise<{ needsBootstrap: boolean }> { return apiFetch('/api/auth/status'); }

export async function loginUser(username: string, password: string): Promise<{ user: User; token: string }> {
  return apiFetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
}

export async function bootstrapAdmin(name: string, username: string, password: string): Promise<{ user: User; token: string }> {
  return apiFetch('/api/auth/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, username, password }) });
}

export function getCurrentUser(): Promise<{ user: User }> { return apiFetch('/api/auth/me'); }
export function logoutUser(): Promise<void> { return apiFetch('/api/auth/logout', { method: 'POST' }); }
export function updateProfileApi(profile: { name: string; username: string; phone?: string; currentPassword?: string; newPassword?: string }): Promise<User> {
  return apiFetch('/api/auth/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(profile) });
}

type PendingInventoryOperation = { key: string; path: string; method: string; operationId: string; payload: Record<string, unknown> };
function currentUserId(): string {
  try {
    const user = JSON.parse(sessionStore()?.getItem('apotek_active_user') || 'null') as { id?: unknown } | null;
    return typeof user?.id === 'string' ? user.id : 'anonymous';
  } catch { return 'anonymous'; }
}
function pendingStoragePrefix(): string { return `${PENDING_PREFIX}${currentUserId()}:`; }
function pendingStorageKey(key: string): string { return pendingStoragePrefix() + key; }
function readPending(key: string): PendingInventoryOperation | null {
  try { return JSON.parse(sessionStore()?.getItem(pendingStorageKey(key)) || 'null') as PendingInventoryOperation | null; } catch { return null; }
}
async function operationResult(operationId: string): Promise<unknown | null> {
  try {
    const result = await apiFetch<{ result: unknown }>(`/api/inventory/operations/${encodeURIComponent(operationId)}`);
    return result.result;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}
async function sendPendingOperation(operation: PendingInventoryOperation): Promise<any> {
  const payload = { ...operation.payload, operationId: operation.operationId };
  try {
    return await apiFetch<any>(operation.path, { method: operation.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) throw error;
    const committed = await operationResult(operation.operationId);
    if (committed) return committed;
    // Replaying the same UUID and frozen payload is safe even if the original request is still finishing.
    return apiFetch<any>(operation.path, { method: operation.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  }
}
export async function createInventoryOperation<T>(path: string, payload: Record<string, unknown>, key: string, method = 'POST'): Promise<T> {
  const store = sessionStore();
  const previous = readPending(key);
  const operation: PendingInventoryOperation = { key, path, method, operationId: crypto.randomUUID(), payload };
  if (previous && (previous.path !== path || previous.method !== method || JSON.stringify(previous.payload) !== JSON.stringify(payload))) {
    try {
      await sendPendingOperation(previous);
      store?.removeItem(pendingStorageKey(key));
      throw new ApiError('Operasi sebelumnya sudah selesai. Periksa hasilnya, lalu kirim tindakan baru.', 409, 'PREVIOUS_OPERATION_RESOLVED');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PREVIOUS_OPERATION_RESOLVED') throw error;
      if (error instanceof ApiError && error.status < 500) store?.removeItem(pendingStorageKey(key));
      else throw new ApiError('Hasil operasi sebelumnya belum diketahui. Periksa operasinya sebelum mengirim tindakan baru.', 0, 'RESULT_UNKNOWN');
    }
  }
  const active = previous ?? operation;
  store?.setItem(pendingStorageKey(key), JSON.stringify(active));
  try {
    const result = await sendPendingOperation(active);
    store?.removeItem(pendingStorageKey(key));
    return result as T;
  } catch (error) {
    if (error instanceof ApiError && error.status < 500 && error.code !== 'RESULT_UNKNOWN') store?.removeItem(pendingStorageKey(key));
    throw error;
  }
}

export async function resumePendingInventoryOperations(): Promise<void> {
  const store = sessionStore();
  if (!store) return;
  const pending: PendingInventoryOperation[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (!key?.startsWith(pendingStoragePrefix())) continue;
    try { pending.push(JSON.parse(store.getItem(key) || 'null') as PendingInventoryOperation); } catch { store.removeItem(key); }
  }
  for (const operation of pending) {
    try {
      await sendPendingOperation(operation);
      store.removeItem(pendingStorageKey(operation.key));
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) store.removeItem(pendingStorageKey(operation.key));
    }
  }
}

// ── Medicines ──────────────────────────────────────────────────────────────

export function getMedicines(): Promise<Medicine[]> {
  return apiFetch<Medicine[]>('/api/medicines');
}

export function getMedicineCatalog(): Promise<Medicine[]> {
  return apiFetch<Medicine[]>('/api/medicines/catalog');
}

export async function getMedicineDetailsBatch(ids: string[]): Promise<Medicine[]> {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  const result: Medicine[] = [];
  for (let offset = 0; offset < uniqueIds.length; offset += 100) {
    const rows = await apiFetch<Medicine[]>('/api/medicines/details', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: uniqueIds.slice(offset, offset + 100) }),
    });
    result.push(...rows);
  }
  return result;
}

export async function getMedicineDetails(id: string): Promise<Medicine> {
  const medicine = (await getMedicineDetailsBatch([id]))[0];
  if (!medicine) throw new ApiError('Obat tidak ditemukan', 404);
  return medicine;
}

export function addMedicine(m: Omit<Medicine, 'id'>): Promise<Medicine> {
  return createInventoryOperation<Medicine>('/api/medicines', m as Record<string, unknown>, `medicine-create:${m.code}`);
}

export function updateMedicine(id: string, m: Partial<Medicine>): Promise<Medicine> {
  const { revision, ...fields } = m;
  return createInventoryOperation<Medicine>(`/api/medicines/${id}`, { ...fields, expectedRevision: revision }, `medicine-update:${id}`, 'PUT');
}

export interface InventoryOperationResult {
  operationId: string;
  committedAt: string;
  movements: Array<{ medicineId: string; amount: number; prevStock: number; newStock: number; revision?: number; stockHistoryId?: string }>;
}

export function receiveInventory(items: Array<Record<string, unknown>>, key = 'receipt', reference?: unknown): Promise<InventoryOperationResult> {
  return createInventoryOperation('/api/inventory/receipts', { items, ...(reference === undefined ? {} : { reference }) }, key);
}

export function adjustInventory(items: Array<Record<string, unknown>>, key = 'adjustment'): Promise<InventoryOperationResult> {
  return createInventoryOperation('/api/inventory/adjustments', { items }, key);
}

export function checkReceiptReference(supplier: string, invoiceNo: string): Promise<{ duplicate: boolean; operations: Array<{ operationId: string; committedAt: string }> }> {
  const query = new URLSearchParams({ supplier, invoiceNo });
  return apiFetch(`/api/inventory/receipts/check?${query.toString()}`);
}

export function deleteMedicine(id: string): Promise<void> {
  return apiFetch<void>('/api/medicines/' + id, { method: 'DELETE' });
}

// ── Customers ──────────────────────────────────────────────────────────────

export function getCustomers(): Promise<Customer[]> {
  return apiFetch<Customer[]>('/api/customers');
}

export function addCustomer(c: Omit<Customer, 'id'>): Promise<Customer> {
  return apiFetch<Customer>('/api/customers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(c),
  });
}

export function updateCustomer(id: string, c: Partial<Customer>): Promise<Customer> {
  return apiFetch<Customer>('/api/customers/' + id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(c),
  });
}

export function deleteCustomer(id: string): Promise<void> {
  return apiFetch<void>('/api/customers/' + id, { method: 'DELETE' });
}

// ── Doctors ────────────────────────────────────────────────────────────────

export function getDoctors(): Promise<Doctor[]> {
  return apiFetch<Doctor[]>('/api/doctors');
}

export function addDoctor(d: Omit<Doctor, 'id'>): Promise<Doctor> {
  return apiFetch<Doctor>('/api/doctors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(d),
  });
}

export function updateDoctor(id: string, d: Partial<Doctor>): Promise<Doctor> {
  return apiFetch<Doctor>('/api/doctors/' + id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(d),
  });
}

export function deleteDoctor(id: string): Promise<void> {
  return apiFetch<void>('/api/doctors/' + id, { method: 'DELETE' });
}

// ── Users ──────────────────────────────────────────────────────────────────

export function getUsers(): Promise<User[]> {
  return apiFetch<User[]>('/api/users');
}

export function addUser(u: Omit<User, 'id'>): Promise<User> {
  return apiFetch<User>('/api/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(u),
  });
}

export function updateUser(id: string, u: Partial<User>): Promise<User> {
  return apiFetch<User>('/api/users/' + id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(u),
  });
}

export function deleteUser(id: string): Promise<void> {
  return apiFetch<void>('/api/users/' + id, { method: 'DELETE' });
}

// ── Transactions ───────────────────────────────────────────────────────────

export interface TransactionPage {
  rows: Transaction[];
  total: number;
  page: number;
  pageSize: number;
  summary: { total_sales: number; prescription_sales: number; total_ppn: number; total_non_ppn: number; completed_count: number; prescription_count: number; cancelled_count: number };
  cashiers: string[];
}

export function getTransactionPage(filters: Record<string, string | number>): Promise<TransactionPage> {
  const query = new URLSearchParams(Object.entries(filters).map(([key, value]) => [key, String(value)]));
  return apiFetch<TransactionPage>(`/api/transactions/page?${query.toString()}`);
}

export async function getTransactionRange(filters: Record<string, string | number>): Promise<Transaction[]> {
  const pageSize = 100;
  const firstPage = await getTransactionPage({ ...filters, page: 1, pageSize });
  const rows = [...firstPage.rows];
  const pages = Math.ceil(firstPage.total / pageSize);
  for (let page = 2; page <= pages; page++) {
    const next = await getTransactionPage({ ...filters, page, pageSize });
    rows.push(...next.rows);
  }
  return rows;
}

export interface ReportDataSnapshot {
  from: string;
  to: string;
  asOf: string;
  transactions: Transaction[];
  stockHistory: StockHistory[];
  cashFlows: CashFlow[];
}

export function getReportDataSnapshot(from: string, to: string, includeStockHistory = true): Promise<ReportDataSnapshot> {
  const query = new URLSearchParams({ from, to, history: includeStockHistory ? '1' : '0' });
  return apiFetch<ReportDataSnapshot>(`/api/reports/snapshot?${query.toString()}`);
}

export interface FinanceSummary {
  lifetime: {
    sales_obat: number;
    sales_non_obat: number;
    hpp_obat: number;
    hpp_non_obat: number;
    expenses: number;
    income: number;
    additional_capital: number;
  };
  asOf: string;
}

export function getFinanceSummary(): Promise<FinanceSummary> {
  return apiFetch<FinanceSummary>('/api/finances/summary');
}

export interface CashFlowPage {
  rows: CashFlow[];
  total: number;
  page: number;
  pageSize: number;
  summary: { income: number; expenses: number; net: number };
}

export function getCashFlowPage(filters: Record<string, string | number>): Promise<CashFlowPage> {
  const query = new URLSearchParams(Object.entries(filters).map(([key, value]) => [key, String(value)]));
  return apiFetch<CashFlowPage>(`/api/cash_flows/page?${query.toString()}`);
}

export interface DashboardSummary {
  transaction_count: number;
  completed_count: number;
  prescription_count: number;
  daily: Array<{ day: string; transactions_count: number; revenue: number; items_count: number }>;
  hourly: Array<{ hour: string; transactions_count: number; revenue: number; items_count: number }>;
  recent: Transaction[];
}

export function getDashboardSummary(from: string): Promise<DashboardSummary> {
  return apiFetch<DashboardSummary>(`/api/dashboard/summary?from=${encodeURIComponent(from)}`);
}

export function createTransaction(t: Omit<Transaction, 'id'>): Promise<Transaction> {
  return createInventoryOperation<Transaction>('/api/transactions', t as unknown as Record<string, unknown>, 'pos-sale');
}

export function cancelTransaction(
  id: string,
  payload: { cancel_reason: string; cancelled_by: string },
): Promise<Transaction> {
  return createInventoryOperation<Transaction>(`/api/transactions/${id}/cancel`, payload as unknown as Record<string, unknown>, `transaction-cancel:${id}`, 'PUT');
}

// ── Stock History ──────────────────────────────────────────────────────────

export interface StockHistoryPage {
  rows: StockHistory[];
  total: number;
  page: number;
  pageSize: number;
  summary: { total: number; ppn_count: number; non_ppn_count: number; ppn_qty: number; non_ppn_qty: number; ppn_hpp: number; non_ppn_hpp: number; ppn_input: number };
}

export function getStockHistoryPage(filters: Record<string, string | number>): Promise<StockHistoryPage> {
  const query = new URLSearchParams(Object.entries(filters).map(([key, value]) => [key, String(value)]));
  return apiFetch<StockHistoryPage>(`/api/stock_history/page?${query.toString()}`);
}

// ── Cash Flows ─────────────────────────────────────────────────────────────

export function addCashFlow(cf: Omit<CashFlow, 'id'>): Promise<CashFlow> {
  return apiFetch<CashFlow>('/api/cash_flows', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cf),
  });
}

export function updateCashFlow(id: string, cf: Partial<CashFlow>): Promise<CashFlow> {
  return apiFetch<CashFlow>('/api/cash_flows/' + id, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cf),
  });
}

export function deleteCashFlow(id: string): Promise<void> {
  return apiFetch<void>('/api/cash_flows/' + id, { method: 'DELETE' });
}

// ── Settings ───────────────────────────────────────────────────────────────

export function getSettings(): Promise<PharmacySettings> {
  return apiFetch<PharmacySettings>('/api/settings');
}

export function updateSettings(s: Partial<PharmacySettings>): Promise<PharmacySettings> {
  return apiFetch<PharmacySettings>('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(s),
  });
}

// ── Medicine Customer Prices ────────────────────────────────────────────

export function getMedicineCustomerPrices(medicineId?: string): Promise<MedicineCustomerPrice[]> {
  const qs = medicineId ? `?medicine_id=${medicineId}` : '';
  return apiFetch<MedicineCustomerPrice[]>('/api/medicine_customer_prices' + qs);
}

export interface CustomerPriceSyncSummary {
  customersProcessed: number;
  normalInserted: number;
  unitInserted: number;
  customInserted: number;
  totalInserted: number;
}

export function syncCustomerPrices(): Promise<CustomerPriceSyncSummary> {
  return apiFetch<CustomerPriceSyncSummary>('/api/medicine_customer_prices/sync', { method: 'POST' });
}

export function addMedicineCustomerPrice(p: Omit<MedicineCustomerPrice, 'id'>): Promise<MedicineCustomerPrice> {
  return apiFetch<MedicineCustomerPrice>('/api/medicine_customer_prices', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(p),
  });
}

export function deleteMedicineCustomerPrice(id: string): Promise<void> {
  return apiFetch<void>('/api/medicine_customer_prices/' + id, { method: 'DELETE' });
}

export function deleteMedicineCustomerPricesByMedicine(medicineId: string): Promise<void> {
  return apiFetch<void>('/api/medicine_customer_prices/by-medicine/' + medicineId, { method: 'DELETE' });
}

export function getMedicineCustomPrices(medicineId?: string): Promise<MedicineCustomPrice[]> {
  const qs = medicineId ? `?medicine_id=${medicineId}` : '';
  return apiFetch<MedicineCustomPrice[]>('/api/medicine_custom_prices' + qs);
}

export function addMedicineCustomPrice(price: Omit<MedicineCustomPrice, 'id'> & { customerIds?: string[]; customerPrice?: number; applyAll?: boolean }): Promise<MedicineCustomPrice> {
  return apiFetch<MedicineCustomPrice>('/api/medicine_custom_prices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(price) });
}

export function updateMedicineCustomPrice(id: string, price: Partial<MedicineCustomPrice> & { customerIds?: string[]; customerPrice?: number; applyAll?: boolean }): Promise<MedicineCustomPrice> {
  return apiFetch<MedicineCustomPrice>('/api/medicine_custom_prices/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(price) });
}

export function deleteMedicineCustomPrice(id: string): Promise<void> {
  return apiFetch<void>('/api/medicine_custom_prices/' + id, { method: 'DELETE' });
}

// ── App Init ───────────────────────────────────────────────────────────────

export async function initializeApp(): Promise<{
  medicines: Medicine[];
  customers: Customer[];
  doctors: Doctor[];
  users: User[];
  cashFlows: CashFlow[];
  settings: PharmacySettings;
  medicineCustomerPrices: MedicineCustomerPrice[];
}> {
  const [medicines, customers, doctors, users, cashFlows, settings, medicineCustomerPrices] =
    await Promise.all([
      getMedicineCatalog(),
      getCustomers(),
      getDoctors(),
      getUsers(),
      Promise.resolve([] as CashFlow[]),
      getSettings(),
      Promise.resolve([] as MedicineCustomerPrice[]),
    ]);
  return { medicines, customers, doctors, users, cashFlows, settings, medicineCustomerPrices };
}

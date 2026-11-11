import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServerApp } from '../src/server/app.js';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apotek-crash-'));
const dbPath = path.join(tempDir, 'crash.db');
const workerPath = path.join(process.cwd(), 'scripts/inventory-crash-worker.ts');

async function startHost() {
  const { app, db } = createServerApp({ dbPath });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address() as { port: number };
  return { db, server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function closeHost(host: Awaited<ReturnType<typeof startHost>>) {
  const closed = new Promise<void>(resolve => host.server.close(() => resolve()));
  host.server.closeAllConnections();
  await closed;
  host.db.close();
}

async function post(baseUrl: string, pathname: string, body: Record<string, unknown>, token = '') {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(baseUrl + pathname, { method: 'POST', headers, body: JSON.stringify(body) });
  return { response, json: await response.json() as { success: boolean; data?: any; error?: string } };
}

function startCrashWorker(mode: 'before-commit' | 'after-commit', operationId: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', workerPath, mode, dbPath, operationId], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  const ready = new Promise<number>((resolve, reject) => {
    let stdout = '';
    const timeout = setTimeout(() => reject(new Error(`crash worker did not start: ${stderr}`)), 10000);
    child.stdout.on('data', chunk => {
      stdout += String(chunk);
      const match = stdout.match(/READY:(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(Number(match[1]));
      }
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      reject(new Error(`crash worker exited before ready (${code ?? signal}): ${stderr}`));
    });
  });
  const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal, stderr }));
  return { child, ready, exited };
}

async function expectCrash(worker: ReturnType<typeof startCrashWorker>) {
  const timeout = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`crash worker ${worker.child.pid} did not exit`)), 10000);
    timer.unref();
  });
  const result = await Promise.race([worker.exited, timeout]);
  assert.equal(result.code, 86, `unexpected worker exit: ${result.signal}; ${result.stderr}`);
}

async function sendAndExpectCrash(port: number, token: string, operation: Record<string, unknown>) {
  const response = await fetch(`http://127.0.0.1:${port}/api/inventory/receipts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(operation),
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  assert.equal(response, null, 'worker must die before returning an HTTP response');
}

let host: Awaited<ReturnType<typeof startHost>> | null = await startHost();
const workers: ReturnType<typeof startCrashWorker>[] = [];
let token = '';
try {
  const bootstrap = await post(host.baseUrl, '/api/auth/bootstrap', {
    name: 'Crash Test Admin', username: 'crash-admin', password: 'crash-password-123',
  });
  assert.equal(bootstrap.response.ok, true, bootstrap.json.error);
  token = bootstrap.json.data!.token;
  const medicine = await post(host.baseUrl, '/api/medicines', {
    operationId: randomUUID(), id: 'crash-med', code: 'CRASH-001', name: 'Crash Test',
    category: 'Obat Bebas', price: 1000, purchasePrice: 500, stock: 10, minStock: 0,
    unit: 'Pcs', unitMultiplier: 1, expiredDate: '2035-01-01', isActive: true,
    units: [{ id: 'crash-unit', unit: 'Pcs', multiplierToBase: 1, pricePerBase: 1000, purchasePricePerBase: 500, isPrimary: true }],
  }, token);
  assert.equal(medicine.response.ok, true, medicine.json.error);

  const beforeCommit = { operationId: randomUUID(), items: [{ medicineId: 'crash-med', amount: 5, note: 'kill before commit' }] };
  const firstWorker = startCrashWorker('before-commit', beforeCommit.operationId);
  workers.push(firstWorker);
  const firstPort = await firstWorker.ready;
  await sendAndExpectCrash(firstPort, token, beforeCommit);
  await expectCrash(firstWorker);
  await closeHost(host);
  host = null;
  host = await startHost();
  assert.equal((host.db.prepare('SELECT stock FROM medicines WHERE id=?').get('crash-med') as { stock: number }).stock, 10,
    'a process exit inside the write transaction rolls back stock');
  assert.equal((host.db.prepare('SELECT COUNT(*) AS count FROM inventory_operations WHERE id=?').get(beforeCommit.operationId) as { count: number }).count, 0,
    'an uncommitted operation is not journaled as successful');
  host.db.exec('DROP TRIGGER crash_inventory_before_commit');
  const retriedBeforeCommit = await post(host.baseUrl, '/api/inventory/receipts', beforeCommit, token);
  assert.equal(retriedBeforeCommit.response.ok, true, retriedBeforeCommit.json.error);
  assert.equal((host.db.prepare('SELECT stock FROM medicines WHERE id=?').get('crash-med') as { stock: number }).stock, 15);

  const afterCommit = { operationId: randomUUID(), items: [{ medicineId: 'crash-med', amount: 3, note: 'kill after commit' }] };
  const secondWorker = startCrashWorker('after-commit', afterCommit.operationId);
  workers.push(secondWorker);
  const secondPort = await secondWorker.ready;
  await sendAndExpectCrash(secondPort, token, afterCommit);
  await expectCrash(secondWorker);
  await closeHost(host);
  host = null;
  host = await startHost();
  const stockAfterRecovery = (host.db.prepare('SELECT stock FROM medicines WHERE id=?').get('crash-med') as { stock: number }).stock;
  assert.equal(stockAfterRecovery, 18, 'committed stock survives a process exit before the response');
  assert.equal((host.db.prepare('SELECT COUNT(*) AS count FROM inventory_operations WHERE id=?').get(afterCommit.operationId) as { count: number }).count, 1);
  const retriedAfterCommit = await post(host.baseUrl, '/api/inventory/receipts', afterCommit, token);
  assert.equal(retriedAfterCommit.response.ok, true, retriedAfterCommit.json.error);
  assert.equal((host.db.prepare('SELECT stock FROM medicines WHERE id=?').get('crash-med') as { stock: number }).stock, stockAfterRecovery,
    'same-ID retry after restart returns the committed result without applying stock twice');

  console.log('Inventory crash recovery before/after commit: passed ✓');
} finally {
  for (const worker of workers) {
    if (worker.child.exitCode === null && worker.child.signalCode === null) worker.child.kill();
  }
  if (host) await closeHost(host).catch(() => undefined);
  fs.rmSync(tempDir, { recursive: true, force: true });
}

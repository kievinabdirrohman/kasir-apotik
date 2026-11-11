import assert from 'node:assert/strict';
import { createInventoryOperation, resumePendingInventoryOperations } from '../src/services/api.js';

class MemoryStorage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  key(index: number) { return Array.from(this.values.keys())[index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
  removeItem(key: string) { this.values.delete(key); }
}

const storage = new MemoryStorage();
storage.setItem('apotek_active_user', JSON.stringify({ id: 'user-a' }));
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  sessionStorage: storage,
  electronAPI: { getApiBase: async () => 'http://apotek.test' },
} });

let failPosts = true;
let networkCalls = 0;
const postedBodies: Array<Record<string, unknown>> = [];
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url.includes('/api/inventory/operations/')) {
    return new Response(JSON.stringify({ success: false, error: 'not found' }), { status: 404 });
  }
  networkCalls++;
  postedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
  if (failPosts) throw new Error('offline');
  return new Response(JSON.stringify({ success: true, data: { operationId: 'committed-old' } }), { status: 200 });
};

const originalPayload = { items: [{ medicineId: 'med-a', amount: 4 }] };
await assert.rejects(createInventoryOperation('/api/inventory/receipts', originalPayload, 'receipt'), /Server tidak dapat dijangkau/);
const queuedKey = storage.key(1) ?? storage.key(0);
assert.ok(queuedKey?.startsWith('apotek_pending_inventory:user-a:'));
const queued = JSON.parse(storage.getItem(queuedKey!)!) as { operationId: string; payload: Record<string, unknown> };

failPosts = false;
await assert.rejects(
  createInventoryOperation('/api/inventory/receipts', { items: [{ medicineId: 'med-a', amount: 9 }] }, 'receipt'),
  error => (error as { code?: string }).code === 'PREVIOUS_OPERATION_RESOLVED',
);
assert.equal(storage.getItem(queuedKey!), null, 'resolved previous operation is cleared');
assert.ok(postedBodies.some(body => body.operationId === queued.operationId && JSON.stringify(body.items) === JSON.stringify(originalPayload.items)));
assert.equal(postedBodies.some(body => JSON.stringify(body.items) === JSON.stringify([{ medicineId: 'med-a', amount: 9 }])), false, 'changed payload is never silently replaced by prior result');

storage.setItem('apotek_active_user', JSON.stringify({ id: 'user-b' }));
storage.setItem('apotek_pending_inventory:user-a:receipt', JSON.stringify({ key: 'receipt', path: '/api/inventory/receipts', method: 'POST', operationId: 'old-user-op', payload: originalPayload }));
const beforeResume = networkCalls;
await resumePendingInventoryOperations();
assert.equal(networkCalls, beforeResume, 'a different logged-in user must not replay another user\'s pending operation');

console.log('Client pending operation recovery test passed.');

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import type { Medicine } from '../src/types.js';
import { buildMedicineLookup, buildMedicineSearchIndex, searchMedicineCatalog } from '../src/utils/medicineSearch.js';

const medicines: Medicine[] = Array.from({ length: 10_000 }, (_, index) => ({
  id: `medicine-${index}`,
  code: `00${String(index).padStart(6, '0')}`,
  name: `Sediaan Apotek ${index}`,
  category: index % 2 ? 'Obat Bebas' : 'Obat Keras',
  price: 1000 + index,
  stock: index % 100,
  minStock: 5,
  unit: 'Tablet',
  expiredDate: '2035-01-01',
  isActive: index % 10 !== 0,
  isPpnIncluded: index % 2 === 0,
  ppnRate: 11,
}));

const index = buildMedicineSearchIndex(medicines);
const lookup = buildMedicineLookup(medicines);
assert.equal(lookup.get('00000001')?.id, 'medicine-1', 'barcode lookup preserves leading zeroes');
assert.equal(lookup.has('medicine-0'), false, 'inactive products are not scannable');

const durations: number[] = [];
for (let run = 0; run < 100; run++) {
  const started = performance.now();
  const results = searchMedicineCatalog(index, `00${String(run * 97).padStart(6, '0')}`, 'all', 'all');
  durations.push(performance.now() - started);
  assert.ok(results.length <= 1);
}
durations.sort((a, b) => a - b);
const p95 = durations[Math.floor(durations.length * 0.95)];
assert.ok(p95 < 100, `10k item catalog P95 search took ${p95.toFixed(2)}ms`);
assert.equal(index.length, 10_000);
console.log(`10k medicine search P95: ${p95.toFixed(2)}ms ✓`);

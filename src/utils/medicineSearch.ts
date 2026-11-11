import type { Medicine } from '../types';

export type MedicineSearchEntry = { medicine: Medicine; text: string };

export function buildMedicineSearchIndex(medicines: Medicine[]): MedicineSearchEntry[] {
  return medicines.map(medicine => ({
    medicine,
    text: `${medicine.name} ${medicine.code} ${medicine.location || ''}`.toLocaleLowerCase(),
  }));
}

export function buildMedicineLookup(medicines: Medicine[]): Map<string, Medicine> {
  const exact = new Map<string, Medicine>();
  medicines.forEach(medicine => {
    if (!medicine.isActive) return;
    [medicine.code, medicine.id, medicine.name].forEach(value => {
      const key = String(value ?? '').trim().toLocaleLowerCase();
      if (key && !exact.has(key)) exact.set(key, medicine);
    });
  });
  return exact;
}

export function searchMedicineCatalog(
  index: MedicineSearchEntry[],
  searchTerm: string,
  category: string,
  tax: 'all' | 'ppn' | 'non_ppn',
): Medicine[] {
  const needle = searchTerm.trim().toLocaleLowerCase();
  return index.filter(({ medicine, text }) => {
    if (!medicine.isActive || (needle && !text.includes(needle))) return false;
    if (category !== 'all' && medicine.category !== category) return false;
    const isPpn = (medicine.isPpnIncluded ?? true) && (medicine.ppnRate ?? 11) > 0;
    return tax === 'all' || (tax === 'ppn' ? isPpn : !isPpn);
  }).map(entry => entry.medicine);
}

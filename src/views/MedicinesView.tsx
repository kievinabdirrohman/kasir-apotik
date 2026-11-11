import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { Medicine, MedicineCategory, MedicineCustomPriceCustomer } from '../types';
import { PaginationControls } from '../components/PaginationControls';
import { MedicineUnitEditor, type EditableMedicineUnit, type EditableCustomPrice } from '../components/MedicineUnitEditor';
import { MedicinePriceSummary } from '../components/MedicinePriceSummary';
import { SyncCustomerPricesButton } from '../components/SyncCustomerPricesButton';
import { InlineNotice } from '../components/InlineNotice';
import { getMedicineDetails, getStockHistoryPage, type StockHistoryPage } from '../services/api';
import { formatRupiah, getExpiredStatus, getDaysUntilExpired, formatDate, formatStockDisplay } from '../utils/formatters';
import { AVAILABLE_UNITS, getMedicineUnits, markupPctFromPrice, normalizeMedicineUnits, purchasePricePerBaseFromPackage, synchronizePrimaryUnit, synchronizeUnitPurchasePrices } from '../utils/unitConversion';
import {
  Pill,
  Search,
  Plus,
  Edit2,
  Trash2,
  AlertTriangle,
  History,
  X,
  Receipt,
  Coins,
  Tag,
  Percent,
  Calculator,
  Info,
  BadgePercent,
  CheckCircle2,
  RotateCcw,
  Archive,
  ShieldCheck,
  PackagePlus,
  ShoppingBag,
} from 'lucide-react';

export const MedicinesView: React.FC = () => {
  const {
    medicines,
    addMedicine,
    updateMedicine,
    deleteMedicine,
    restoreMedicine,
    currentUser,
    setActiveTab,
    customers,
    addCustomer,
  } = useApp();

  // Search & Filter state
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [stockFilter, setStockFilter] = useState<string>('all'); // 'all' | 'low' | 'normal'
  const [expiredFilter, setExpiredFilter] = useState<string>('all'); // 'all' | 'expired' | '30' | '60' | '90' | '120' | '150' | '180'
  const [statusFilter, setStatusFilter] = useState<string>('active'); // 'active' | 'inactive' | 'all'
  const [taxFilter, setTaxFilter] = useState<string>('all'); // 'all' | 'ppn' | 'non_ppn'
  const [itemTypeFilter, setItemTypeFilter] = useState<'all' | 'obat' | 'non_obat'>('all');

  // Price Display Toggle in Table ('both' | 'inc' | 'non')
  const [priceDisplayMode, setPriceDisplayMode] = useState<'both' | 'inc' | 'non'>('both');

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const ITEMS_PER_PAGE = 10;

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, categoryFilter, stockFilter, expiredFilter, statusFilter, taxFilter, itemTypeFilter]);

  // Modal State
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingMedicine, setEditingMedicine] = useState<Medicine | null>(null);

  // Delete & Restore Confirmation Modal State
  const [deletingMedicine, setDeletingMedicine] = useState<Medicine | null>(null);
  const [restoringMedicine, setRestoringMedicine] = useState<Medicine | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveOutcomeUnknown, setSaveOutcomeUnknown] = useState(false);
  const saveLockRef = useRef(false);
  const frozenSaveRef = useRef<{ medicineId?: string; data: Omit<Medicine, 'id'> } | null>(null);
  const [isConfirmingMasterAction, setIsConfirmingMasterAction] = useState(false);
  const masterActionLockRef = useRef(false);

  // Stock History Modal State
  const [selectedHistoryMed, setSelectedHistoryMed] = useState<Medicine | null>(null);

  // Stock history modal pagination
  const [historyPage, setHistoryPage] = useState(1);
  const HISTORY_ITEMS_PER_PAGE = 10;
  const [medicineHistory, setMedicineHistory] = useState<StockHistoryPage | null>(null);
  const [medicineHistoryError, setMedicineHistoryError] = useState<string | null>(null);

  const openHistoryModal = (med: Medicine) => {
    setHistoryPage(1);
    setMedicineHistory(null);
    setMedicineHistoryError(null);
    setSelectedHistoryMed(med);
  };

  useEffect(() => {
    if (!selectedHistoryMed) return;
    let active = true;
    setMedicineHistory(null);
    setMedicineHistoryError(null);
    getStockHistoryPage({ medicineId: selectedHistoryMed.id, page: historyPage, pageSize: HISTORY_ITEMS_PER_PAGE })
      .then(data => { if (active) setMedicineHistory(data); })
      .catch(error => { if (active) setMedicineHistoryError(error instanceof Error ? error.message : String(error)); });
    return () => { active = false; };
  }, [selectedHistoryMed?.id, historyPage]);

  // General Form Fields
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [itemType, setItemType] = useState<'obat' | 'non_obat'>('obat');
  const [category, setCategory] = useState<MedicineCategory>('Obat Bebas');
  const [stock, setStock] = useState<number>(0);
  const [stockAdjustmentNote, setStockAdjustmentNote] = useState('');
  const [minStock, setMinStock] = useState<number>(10);
  const [unit, setUnit] = useState('Strip');
  const [unitRows, setUnitRows] = useState<EditableMedicineUnit[]>([]);
  const [customPrices, setCustomPrices] = useState<EditableCustomPrice[]>([]);
  const [normalCustomerPrices, setNormalCustomerPrices] = useState<MedicineCustomPriceCustomer[]>([]);
  const [expiredDate, setExpiredDate] = useState('');
  const [location, setLocation] = useState('');
  const [isActive, setIsActive] = useState(true);

  // Margin & BHP Auto Pricing
  const [bhpAmount, setBhpAmount] = useState<number>(0);
  const [marginPct, setMarginPct] = useState<number>(0);

  // PPN & Pricing States
  const [ppnRate, setPpnRate] = useState<number>(11);
  const [isPpnIncluded, setIsPpnIncluded] = useState<boolean>(true);

  // HPP Modal Inputs
  const [purchasePriceNonPpn, setPurchasePriceNonPpn] = useState<number>(0);
  const [purchasePriceIncPpn, setPurchasePriceIncPpn] = useState<number>(0);

  // Harga Jual Inputs
  const [priceNonPpn, setPriceNonPpn] = useState<number>(0);
  const [priceIncPpn, setPriceIncPpn] = useState<number>(0);

  const categories: MedicineCategory[] = [
    'Obat Bebas',
    'Obat Bebas Terbatas',
    'Obat Keras',
    'Jamu & Herbal',
    'Alat Kesehatan',
    'Suplemen & Vitamin',
    'Barang Umum',
    'Perawatan & Kosmetik',
    'Makanan & Minuman',
    'Lainnya',
  ];

  // Helper Math Converters for PPN
  const calcIncFromNon = (nonVal: number, rate: number) => Math.round(nonVal * (1 + rate / 100));
  const calcNonFromInc = (incVal: number, rate: number) => Math.round(incVal / (1 + rate / 100));

  const syncUnitHpp = (packageHpp: number) => {
    setUnitRows(rows => synchronizeUnitPurchasePrices(
      rows,
      purchasePricePerBaseFromPackage(packageHpp, rows[0]),
    ));
  };

  // Live Input Handlers for PPN Auto-Calculations
  const handlePpnRateChange = (newRate: number) => {
    setPpnRate(newRate);
    const newPurInc = calcIncFromNon(purchasePriceNonPpn, newRate);
    setPurchasePriceIncPpn(newPurInc);
    syncUnitHpp(newPurInc);

    const newPriceInc = calcIncFromNon(priceNonPpn, newRate);
    setPriceIncPpn(newPriceInc);
  };

  const handlePurchaseNonPpnChange = (val: number) => {
    setPurchasePriceNonPpn(val);
    const inc = calcIncFromNon(val, ppnRate);
    setPurchasePriceIncPpn(inc);
    syncUnitHpp(isPpnIncluded ? inc : val);
  };

  const handlePurchaseIncPpnChange = (val: number) => {
    setPurchasePriceIncPpn(val);
    setPurchasePriceNonPpn(calcNonFromInc(val, ppnRate));
    syncUnitHpp(isPpnIncluded ? val : calcNonFromInc(val, ppnRate));
  };

  const handlePriceNonPpnChange = (val: number, syncMargin = true) => {
    setPriceNonPpn(val);
    setPriceIncPpn(calcIncFromNon(val, ppnRate));
    if (editingMedicine && syncMargin) setMarginPct(Math.max(0, markupPctFromPrice(val, Number(purchasePriceNonPpn || 0) + Number(bhpAmount || 0))));
  };

  const handlePriceIncPpnChange = (val: number, syncMargin = true) => {
    setPriceIncPpn(val);
    setPriceNonPpn(calcNonFromInc(val, ppnRate));
    if (editingMedicine && syncMargin) setMarginPct(Math.max(0, markupPctFromPrice(val, Number(purchasePriceIncPpn || 0) + Number(bhpAmount || 0))));
  };

  const quickAddCustomer = async () => {
    const customerName = window.prompt('Nama customer baru:')?.trim();
    const phone = window.prompt('Nomor HP customer:')?.trim();
    if (customerName && phone) await addCustomer({ name: customerName, phone, status: 'Aktif' });
  };

  const openAddModal = () => {
    frozenSaveRef.current = null;
    setSaveOutcomeUnknown(false);
    setAlertMessage(null);
    setEditingMedicine(null);
    const count = medicines.length + 1;
    setCode(`OBT-${String(count).padStart(3, '0')}`);
    setName('');
    setItemType('obat');
    setCategory('Obat Bebas');
    setBhpAmount(0);
    setMarginPct(0);

    const rate = 11;
    setPpnRate(rate);
    setIsPpnIncluded(true);

    const purInc = 0;
    const purNon = calcNonFromInc(purInc, rate);
    setPurchasePriceIncPpn(purInc);
    setPurchasePriceNonPpn(purNon);

    const pInc = 12000;
    const pNon = calcNonFromInc(pInc, rate);
    setPriceIncPpn(pInc);
    setPriceNonPpn(pNon);

    setStock(10);
    setStockAdjustmentNote('');
    setMinStock(10);
    setUnit('Pcs');
    setUnitRows([{ unit: 'Pcs', multiplierToBase: 1, sortOrder: 0, purchasePricePerBase: 0, isPrimary: true }]);
    setCustomPrices([]);
    setNormalCustomerPrices([]);

    const nextYear = new Date();
    nextYear.setFullYear(nextYear.getFullYear() + 1);
    setExpiredDate(nextYear.toISOString().split('T')[0]);
    setLocation('Rak A1');
    setIsActive(true);
    setIsFormOpen(true);
  };

  const editRequestRef = useRef(0);
  const openEditModal = async (catalogMedicine: Medicine) => {
    frozenSaveRef.current = null;
    setSaveOutcomeUnknown(false);
    const requestId = ++editRequestRef.current;
    let med = catalogMedicine;
    if (!Array.isArray(med.units)) {
      try { med = await getMedicineDetails(med.id); }
      catch (error) {
        if (requestId === editRequestRef.current) setAlertMessage(`Gagal memuat detail barang: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      if (requestId !== editRequestRef.current) return;
    }
    setAlertMessage(null);
    setEditingMedicine(med);
    setCode(med.code);
    setName(med.name);
    setItemType(med.itemType || 'obat');
    setCategory(med.category);
    setBhpAmount(med.bhpAmount || 0);
    setMarginPct(med.marginPct ?? 0);

    const incPpn = med.isPpnIncluded ?? true;
    const rate = incPpn ? (med.ppnRate ?? 11) : 0;
    setPpnRate(rate);
    setIsPpnIncluded(incPpn);

    if (!incPpn) {
      const p = med.priceNonPpn || med.price || 0;
      setPriceIncPpn(p);
      setPriceNonPpn(p);
      const pur = med.purchasePriceNonPpn || med.purchasePrice || 0;
      setPurchasePriceIncPpn(pur);
      setPurchasePriceNonPpn(pur);
    } else {
      const pInc = med.priceIncPpn || med.price || 0;
      const pNon = med.priceNonPpn || calcNonFromInc(pInc, rate);
      setPriceIncPpn(pInc);
      setPriceNonPpn(pNon);

      const purInc = med.purchasePriceIncPpn || med.purchasePrice || 0;
      const purNon = med.purchasePriceNonPpn || calcNonFromInc(purInc, rate);
      setPurchasePriceIncPpn(purInc);
      setPurchasePriceNonPpn(purNon);
    }

    setStock(med.stock);
    setStockAdjustmentNote('');
    setMinStock(med.minStock);
    setUnit(med.unit);
    setUnitRows(getMedicineUnits(med).map(item => ({ ...item })));
    setCustomPrices((med.customPrices || []).map(price => ({ ...price, customerPrices: (price.customerPrices || []).map(customer => ({ ...customer })) })));
    setNormalCustomerPrices((med.normalCustomerPrices ?? []).map(price => ({ ...price })));
    setExpiredDate(med.expiredDate);
    setLocation(med.location || '');
    setIsActive(med.isActive);
    setIsFormOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveLockRef.current) return;
    if (!code.trim() || !name.trim() || priceIncPpn < 0 || priceNonPpn < 0) {
      setAlertMessage('Mohon isi kode, nama obat, dan harga yang valid.');
      return;
    }
    setAlertMessage(null);

    const isPpn = isPpnIncluded;
    const rate = isPpn ? Number(ppnRate) : 0;
    const finalPrice = isPpn ? Number(priceIncPpn) : Number(priceNonPpn);
    const finalPurchase = isPpn ? Number(purchasePriceIncPpn) : Number(purchasePriceNonPpn);
    const effectivePurchase = editingMedicine ? finalPurchase : 0;

    const sourceUnits = normalizeMedicineUnits(unitRows.length ? unitRows : [{ unit: unit, multiplierToBase: unit === 'Lusin' ? 12 : 1, sortOrder: 0, purchasePricePerBase: 0, isPrimary: true }]);
    const primaryUnit = sourceUnits[0];
    const canonicalHpp = editingMedicine
      ? purchasePricePerBaseFromPackage(effectivePurchase, primaryUnit)
      : 0;
    const configuredUnits = synchronizeUnitPurchasePrices(sourceUnits, canonicalHpp).map((row, index) => ({
      ...row,
      multiplierToBase: Number(row.multiplierToBase) || 1,
      id: row.id || `unit-${Date.now()}-${index}`,
      medicineId: editingMedicine?.id || '',
      sortOrder: index,
      ...(editingMedicine && index === 0 ? { sellingPrice: finalPrice, marginPct: Number(marginPct), bhpAmount: Number(bhpAmount) } : {}),
    }));
    const unitIds = new Map<string, string>();
    configuredUnits.forEach(row => {
      const id = row.id || row.unit;
      unitIds.set(id, id);
      unitIds.set(row.unit, id);
    });
    const configuredCustomPrices = customPrices.map((price, index) => ({
      ...price,
      medicineId: editingMedicine?.id,
      unitId: unitIds.get(price.unitId) || unitIds.get(price.unitName || '') || price.unitId,
      sortOrder: index,
    }));

    const medData: Omit<Medicine, 'id'> = {
      code,
      name,
      itemType,
      category,
      price: finalPrice,
      purchasePrice: effectivePurchase,
      marginPct: editingMedicine ? Number(marginPct) : 0,
      bhpAmount: editingMedicine ? Number(bhpAmount) : 0,
      unitMultiplier: Number(primaryUnit?.multiplierToBase) || (primaryUnit?.unit === 'Lusin' ? 12 : 1),
      stock: Number(stock),
      minStock: Number(minStock),
      unit: primaryUnit?.unit || unit,
      expiredDate,
      location,
      isActive,
      ppnRate: rate,
      isPpnIncluded: isPpn,
      purchasePriceNonPpn: isPpn ? Number(purchasePriceNonPpn) : effectivePurchase,
      purchasePriceIncPpn: isPpn ? Number(purchasePriceIncPpn) : effectivePurchase,
      priceNonPpn: isPpn ? Number(priceNonPpn) : finalPrice,
      priceIncPpn: isPpn ? Number(priceIncPpn) : finalPrice,
      units: configuredUnits,
      customPrices: configuredCustomPrices,
      normalCustomerPrices,
    };

    const frozen = frozenSaveRef.current;
    const data = frozen?.data ?? medData;
    const medicineId = frozen?.medicineId ?? editingMedicine?.id;
    saveLockRef.current = true;
    setIsSaving(true);
    setAlertMessage(null);
    try {
      if (medicineId) await updateMedicine(medicineId, data, stockAdjustmentNote);
      else await addMedicine(data);
      frozenSaveRef.current = null;
      setSaveOutcomeUnknown(false);
      setIsFormOpen(false);
    } catch (error) {
      const result = error as { status?: number; code?: string };
      const unknown = result.code === 'RESULT_UNKNOWN' || result.status === 0 || (result.status ?? 0) >= 500;
      if (unknown) {
        frozenSaveRef.current = { medicineId, data };
        setSaveOutcomeUnknown(true);
      } else {
        frozenSaveRef.current = null;
        setSaveOutcomeUnknown(false);
      }
      setAlertMessage(`${unknown ? 'Hasil penyimpanan belum diketahui. Periksa dan coba lagi dengan data yang sama. ' : 'Gagal menyimpan barang. '}${error instanceof Error ? error.message : String(error)}`);
    } finally {
      saveLockRef.current = false;
      setIsSaving(false);
    }
  };

  const handleDelete = (med: Medicine) => {
    if (currentUser.role !== 'admin') {
      setAlertMessage('Penghapusan data obat hanya dapat dilakukan oleh akun Admin.');
      return;
    }
    setDeletingMedicine(med);
  };

  const confirmDelete = async () => {
    if (!deletingMedicine || masterActionLockRef.current) return;
    masterActionLockRef.current = true;
    setIsConfirmingMasterAction(true);
    try {
      await deleteMedicine(deletingMedicine.id);
      setDeletingMedicine(null);
      setAlertMessage(null);
    } catch (error) {
      setAlertMessage(`Gagal mengarsipkan barang: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      masterActionLockRef.current = false;
      setIsConfirmingMasterAction(false);
    }
  };

  const handleRestore = (med: Medicine) => {
    if (currentUser.role !== 'admin') {
      setAlertMessage('Pemulihan obat hanya dapat dilakukan oleh akun Admin.');
      return;
    }
    setRestoringMedicine(med);
  };

  const confirmRestore = async () => {
    if (!restoringMedicine || masterActionLockRef.current) return;
    masterActionLockRef.current = true;
    setIsConfirmingMasterAction(true);
    try {
      await restoreMedicine(restoringMedicine.id);
      setRestoringMedicine(null);
      setAlertMessage(null);
    } catch (error) {
      setAlertMessage(`Gagal memulihkan barang: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      masterActionLockRef.current = false;
      setIsConfirmingMasterAction(false);
    }
  };

  // Filter Logic
  const filteredMedicines = medicines.filter(med => {
    const matchesSearch =
      med.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      med.code.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (med.location && med.location.toLowerCase().includes(searchTerm.toLowerCase()));

    const matchesCategory = categoryFilter === 'all' || med.category === categoryFilter;
    const matchesStock = stockFilter === 'all' || (stockFilter === 'low' && med.stock <= med.minStock);

    const matchesStatus =
      statusFilter === 'all' ||
      (statusFilter === 'active' && med.isActive) ||
      (statusFilter === 'inactive' && !med.isActive);

    const days = getDaysUntilExpired(med.expiredDate);
    let matchesExpired = true;
    if (expiredFilter === 'expired') {
      matchesExpired = days < 0;
    } else if (expiredFilter === '30') {
      matchesExpired = days >= 0 && days <= 30;
    } else if (expiredFilter === '60') {
      matchesExpired = days >= 0 && days <= 60;
    } else if (expiredFilter === '90') {
      matchesExpired = days >= 0 && days <= 90;
    } else if (expiredFilter === '120') {
      matchesExpired = days >= 0 && days <= 120;
    } else if (expiredFilter === '150') {
      matchesExpired = days >= 0 && days <= 150;
    } else if (expiredFilter === '180') {
      matchesExpired = days >= 0 && days <= 180;
    }

    const isMedPpn = (med.isPpnIncluded ?? true) && (med.ppnRate ?? 11) > 0;

    const matchesTax =
      taxFilter === 'all' ||
      (taxFilter === 'ppn' && isMedPpn) ||
      (taxFilter === 'non_ppn' && !isMedPpn);

    const matchesItemType =
      itemTypeFilter === 'all' ||
      (itemTypeFilter === 'obat' ? (med.itemType || 'obat') === 'obat' : med.itemType === 'non_obat');

    return matchesSearch && matchesCategory && matchesStock && matchesStatus && matchesExpired && matchesTax && matchesItemType;
  });

  const paginatedMedicines = filteredMedicines.slice(
    (currentPage - 1) * ITEMS_PER_PAGE,
    currentPage * ITEMS_PER_PAGE
  );

  return (
    <div className="space-y-6 pb-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            Katalog & Stok Obat
            <span className="bg-emerald-100 text-emerald-800 text-xs px-2.5 py-0.5 rounded-full font-bold flex items-center gap-1">
              <Receipt className="w-3.5 h-3.5" /> PPN 11% Supported
            </span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Pengelolaan data sediaan farmasi, konversi otomatis Harga Non-PPN & Harga (+PPN 11%), serta pantauan stok & kadaluwarsa.
          </p>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-start gap-2 self-start sm:self-auto">
          <SyncCustomerPricesButton />
          <button
            onClick={openAddModal}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs px-4 py-2.5 rounded-xl shadow-xs flex items-center gap-2 transition-colors"
          >
            <Plus className="w-4 h-4" />
            Tambah Obat Baru (+ Atur PPN)
          </button>
        </div>
      </div>

      {alertMessage && !isFormOpen && (
        <InlineNotice
          message={alertMessage}
          onDismiss={() => setAlertMessage(null)}
        />
      )}

      {/* PPN & Pricing Info Banner */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-gradient-to-br from-slate-900 to-slate-800 text-white p-3.5 rounded-2xl border border-slate-700 shadow-2xs flex items-center justify-between">
          <div>
            <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Total Sediaan Obat</span>
            <span className="text-xl font-extrabold text-white mt-0.5 block">{medicines.length} Item</span>
          </div>
          <div className="p-2.5 bg-emerald-500/20 text-emerald-400 rounded-xl">
            <Pill className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-2xs flex items-center justify-between">
          <div>
            <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">Sistem Pajak PPN</span>
            <span className="text-sm font-extrabold text-slate-900 mt-0.5 block flex items-center gap-1.5">
              Tarif PPN Standar 11%
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            </span>
            <span className="text-[10px] text-emerald-700 font-medium block">Konversi Otomatis DPP & Inc. PPN</span>
          </div>
          <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl">
            <Percent className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-2xs flex items-center justify-between">
          <div>
            <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider block">Mode Tampilan Harga Jual</span>
            <span className="text-xs font-bold text-slate-900 mt-1 block">
              {priceDisplayMode === 'both' ? 'Dua-Duanya (+PPN & Non-PPN)' : priceDisplayMode === 'inc' ? 'Fokus Harga + PPN 11%' : 'Fokus Harga Non-PPN (DPP)'}
            </span>
            <span className="text-[10px] text-slate-400">Kasir memakai harga final ter-set</span>
          </div>
          <div className="p-2.5 bg-amber-50 text-amber-600 rounded-xl">
            <Calculator className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="bg-white rounded-2xl p-4 border border-slate-100 shadow-xs space-y-4">
        {/* Classification Tabs (Obat vs Non-Obat) */}
        <div className="flex flex-wrap items-center justify-between border-b border-slate-100 pb-3 gap-3">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setItemTypeFilter('obat')}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition-all ${
                itemTypeFilter === 'obat'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <Pill className="w-4 h-4" />
              Sediaan Obat ({medicines.filter(m => (m.itemType || 'obat') === 'obat').length})
            </button>
            <button
              onClick={() => setItemTypeFilter('non_obat')}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold flex items-center gap-2 transition-all ${
                itemTypeFilter === 'non_obat'
                  ? 'bg-purple-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <Tag className="w-4 h-4" />
              Barang Non-Obat ({medicines.filter(m => m.itemType === 'non_obat').length})
            </button>
            <button
              onClick={() => setItemTypeFilter('all')}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all ${
                itemTypeFilter === 'all'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              Semua Katalog ({medicines.length})
            </button>
          </div>

          <div className="text-[11px] font-bold text-slate-500">
            Menampilkan: <span className="text-slate-900 font-extrabold">{filteredMedicines.length}</span> item
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          {/* Search bar */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Cari nama, kode, rak..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            />
          </div>

          {/* Category Filter */}
          <div>
            <select
              value={categoryFilter}
              onChange={e => setCategoryFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            >
              <option key="all" value="all">Semua Kategori</option>
              {categories.map(cat => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          {/* Tax / PPN Status Filter */}
          <div>
            <select
              value={taxFilter}
              onChange={e => {
                const val = e.target.value;
                setTaxFilter(val);
                if (val === 'ppn') setPriceDisplayMode('inc');
                else if (val === 'non_ppn') setPriceDisplayMode('non');
                else if (val === 'all') setPriceDisplayMode('both');
              }}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 font-bold text-slate-800"
            >
              <option value="all">🌐 Semua Pajak (PPN &amp; Non-PPN)</option>
              <option value="ppn">🏷️ Filter Khusus Obat PPN 11%</option>
              <option value="non_ppn">📄 Filter Khusus Obat Non-PPN</option>
            </select>
          </div>

          {/* Stock Filter */}
          <div>
            <select
              value={stockFilter}
              onChange={e => setStockFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            >
              <option value="all">Semua Status Stok</option>
              <option value="low">⚠️ Stok Menipis (&le; Min Stok)</option>
            </select>
          </div>

          {/* Expired Filter */}
          <div>
            <select
              value={expiredFilter}
              onChange={e => setExpiredFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 font-medium"
            >
              <option value="all">Semua Masa Kadaluwarsa</option>
              <option value="expired">🔴 Sudah Expired</option>
              <option value="30">🟠 Expired &lt; 30 Hari (1 Bln)</option>
              <option value="60">🟡 Expired &lt; 60 Hari (2 Bln)</option>
              <option value="90">🟡 Expired &lt; 90 Hari (3 Bln)</option>
              <option value="120">🔵 Expired &lt; 120 Hari (4 Bln)</option>
              <option value="150">🔵 Expired &lt; 150 Hari (5 Bln)</option>
              <option value="180">🔵 Expired &lt; 180 Hari (6 Bulan)</option>
            </select>
          </div>

          {/* Status Filter (Aktif vs Terhapus/Arsip) */}
          <div>
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 font-bold text-slate-800"
            >
              <option value="active">🟢 Katalog Aktif</option>
              <option value="inactive">📁 Terhapus / Non-Aktif (Arsip)</option>
              <option value="all">📋 Semua Status Produk</option>
            </select>
          </div>
        </div>

        {/* PRICE DISPLAY MODE SELECTOR TOGGLE BAR */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2.5 border-t border-slate-100 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-slate-500 font-bold flex items-center gap-1.5 text-[11px]">
              <Receipt className="w-3.5 h-3.5 text-emerald-600" /> Filter Kelompok Pajak:
            </span>
            <div className="flex items-center bg-slate-100 p-1 rounded-xl font-bold text-[11px] gap-1">
              <button
                onClick={() => {
                  setPriceDisplayMode('both');
                  setTaxFilter('all');
                }}
                className={`px-3 py-1 rounded-lg transition-all ${
                  taxFilter === 'all'
                    ? 'bg-slate-800 text-white shadow-2xs font-extrabold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Semua Pajak ({medicines.length})
              </button>
              <button
                onClick={() => {
                  setPriceDisplayMode('inc');
                  setTaxFilter('ppn');
                }}
                className={`px-3 py-1 rounded-lg transition-all ${
                  taxFilter === 'ppn'
                    ? 'bg-blue-700 text-white shadow-2xs font-extrabold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Filter Khusus Obat + PPN 11% ({medicines.filter(m => (m.isPpnIncluded ?? true) && (m.ppnRate ?? 11) > 0).length})
              </button>
              <button
                onClick={() => {
                  setPriceDisplayMode('non');
                  setTaxFilter('non_ppn');
                }}
                className={`px-3 py-1 rounded-lg transition-all ${
                  taxFilter === 'non_ppn'
                    ? 'bg-amber-700 text-white shadow-2xs font-extrabold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Filter Khusus Obat Non-PPN ({medicines.filter(m => !((m.isPpnIncluded ?? true) && (m.ppnRate ?? 11) > 0)).length})
              </button>
            </div>
          </div>

          {/* Quick Filters */}
          <div className="flex items-center gap-2 text-[11px] flex-wrap">
            <span className="text-slate-400 font-medium">Quick Filter:</span>
            <button
              onClick={() => {
                setStockFilter('low');
                setExpiredFilter('all');
              }}
              className={`px-2.5 py-1 rounded-lg border font-semibold transition-colors ${
                stockFilter === 'low'
                  ? 'bg-orange-600 text-white border-orange-600'
                  : 'bg-orange-50 text-orange-700 border-orange-200 hover:bg-orange-100'
              }`}
            >
              Stok Menipis
            </button>
            <button
              onClick={() => {
                setExpiredFilter('expired');
                setStockFilter('all');
              }}
              className={`px-2.5 py-1 rounded-lg border font-semibold transition-colors ${
                expiredFilter === 'expired'
                  ? 'bg-rose-600 text-white border-rose-600'
                  : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
              }`}
            >
              Sudah Expired
            </button>
            <button
              onClick={() => {
                setExpiredFilter('180');
                setStockFilter('all');
              }}
              className={`px-2.5 py-1 rounded-lg border font-semibold transition-colors ${
                expiredFilter === '180'
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
              }`}
            >
              Exp &lt; 6 Bulan
            </button>
            {(categoryFilter !== 'all' || stockFilter !== 'all' || expiredFilter !== 'all' || statusFilter !== 'active' || taxFilter !== 'all' || searchTerm) && (
              <button
                onClick={() => {
                  setCategoryFilter('all');
                  setStockFilter('all');
                  setExpiredFilter('all');
                  setStatusFilter('active');
                  setTaxFilter('all');
                  setPriceDisplayMode('both');
                  setSearchTerm('');
                }}
                className="text-slate-500 hover:text-slate-800 underline ml-2 font-bold"
              >
                Reset Filter
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Medicines Data Display */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-xs overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-100 flex items-center justify-between">
          <span className="text-xs font-bold text-slate-700">
            Daftar Sediaan ({filteredMedicines.length} Item)
          </span>
          <span className="text-[11px] text-slate-500">
            Rincian Harga Beli (HPP) & Harga Jual tersedia dalam skema Non-PPN & Include PPN
          </span>
        </div>

        {/* Mobile Card List Layout */}
        <div className="lg:hidden p-3 space-y-3 bg-slate-50/50">
          {paginatedMedicines.length === 0 ? (
            <div className="py-8 text-center text-slate-400 text-xs bg-white rounded-xl border border-slate-100">
              Tidak ada obat yang cocok dengan kriteria pencarian.
            </div>
          ) : (
            paginatedMedicines.map(med => {
              const expStatus = getExpiredStatus(med.expiredDate);
              const isLowStock = med.stock <= med.minStock;

              const rate = med.ppnRate ?? 11;
              const pInc = med.priceIncPpn || med.price || 0;
              const pNon = med.priceNonPpn || Math.round(pInc / (1 + rate / 100));
              const purInc = med.purchasePriceIncPpn || med.purchasePrice || 0;
              const purNon = med.purchasePriceNonPpn || Math.round(purInc / (1 + rate / 100));
              return (
                <div
                  key={med.id}
                  className="bg-white p-3.5 rounded-xl border border-slate-200/80 shadow-2xs space-y-2.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2">
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono font-bold text-slate-900 text-[11px] bg-slate-100 px-1.5 py-0.5 rounded">
                          {med.code}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-medium text-[10px]">
                          {med.category}
                        </span>
                        {med.location && (
                          <span className="text-[10px] text-slate-500">📍 {med.location}</span>
                        )}
                      </div>
                      <h4 className="font-bold text-slate-900 text-sm mt-1">{med.name}</h4>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                        med.isActive
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {med.isActive ? 'Aktif' : 'Nonaktif'}
                    </span>
                  </div>

                  {/* Price breakdown block */}
                  <div className="grid grid-cols-2 gap-2 text-[11px] bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                    <div>
                      <span className="text-slate-400 block text-[10px] font-bold">Harga Jual Obat:</span>
                      <div className="font-extrabold text-emerald-700 text-xs">{formatRupiah(pInc)}</div>
                      <span className="inline-block text-[9px] font-bold text-emerald-800 bg-emerald-100/90 px-1 rounded">
                        Inc. PPN {rate}%
                      </span>
                      <div className="text-[10px] text-slate-600 font-medium mt-0.5">
                        Non-PPN (DPP): <strong className="text-slate-800 font-bold">{formatRupiah(pNon)}</strong>
                      </div>
                      {purInc > 0 && (
                        <div className="text-[9px] text-slate-400 mt-1 border-t border-slate-200/60 pt-0.5">
                          Modal: {formatRupiah(purInc)} (+PPN) / {formatRupiah(purNon)} (DPP)
                        </div>
                      )}
                    </div>

                    <div>
                      <span className="text-slate-400 block text-[10px] font-bold">Stok Tersedia:</span>
                      <div className="flex items-center gap-1 mt-0.5">
                        <span className={`font-bold ${isLowStock ? 'text-rose-600' : 'text-slate-900'}`}>
                          {formatStockDisplay(med.stock, med.unit, med.unitMultiplier, med.units)}
                        </span>
                        <span className="text-[9px] text-slate-400">(Min: {med.minStock})</span>
                      </div>
                      {isLowStock && (
                        <span className="inline-flex items-center gap-1 text-[9px] font-bold text-rose-700 bg-rose-50 px-1 py-0.2 rounded border border-rose-200 mt-0.5">
                          <AlertTriangle className="w-2.5 h-2.5" /> Menipis
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="rounded-xl border border-indigo-100 bg-white p-2.5">
                    <span className="mb-1.5 block text-[10px] font-extrabold uppercase tracking-wide text-indigo-700">Semua Harga Aktif</span>
                    <MedicinePriceSummary medicine={med} customers={customers} excludePrimaryNormal />
                  </div>

                  <div className="flex items-center justify-between pt-1 text-[11px]">
                    <div>
                      <span className="text-slate-400 text-[10px] mr-1">Exp:</span>
                      <span className="font-medium text-slate-800">{formatDate(med.expiredDate)}</span>
                      <span className={`ml-1 px-1.5 py-0.2 rounded text-[9px] font-bold border ${expStatus.badgeColor}`}>
                        {expStatus.label}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => openHistoryModal(med)}
                        className="p-1.5 text-slate-600 hover:text-indigo-600 bg-slate-100 hover:bg-indigo-50 rounded-lg transition-colors flex items-center gap-1 text-[10px] font-semibold"
                        title="Riwayat Perubahan Stok"
                      >
                        <History className="w-3.5 h-3.5" />
                        Log
                      </button>
                      <button
                        onClick={() => openEditModal(med)}
                        className="p-1.5 text-slate-600 hover:text-emerald-600 bg-slate-100 hover:bg-emerald-50 rounded-lg transition-colors flex items-center gap-1 text-[10px] font-semibold"
                        title="Edit Obat & PPN"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        Edit
                      </button>
                      {med.isActive ? (
                        <button
                          onClick={() => handleDelete(med)}
                          className={`p-1.5 rounded-lg transition-colors flex items-center gap-1 text-[10px] font-semibold ${
                            currentUser.role === 'admin'
                              ? 'text-rose-600 bg-rose-50 hover:bg-rose-100'
                              : 'text-slate-300 cursor-not-allowed opacity-50 bg-slate-50'
                          }`}
                          title={
                            currentUser.role === 'admin'
                              ? 'Hapus Obat (Aman untuk laporan)'
                              : 'Hanya Admin yang dapat menghapus'
                          }
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Hapus
                        </button>
                      ) : (
                        <button
                          onClick={() => handleRestore(med)}
                          className={`p-1.5 rounded-lg transition-colors flex items-center gap-1 text-[10px] font-semibold ${
                            currentUser.role === 'admin'
                              ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                              : 'text-slate-300 cursor-not-allowed opacity-50 bg-slate-50'
                          }`}
                          title="Pulihkan ke Katalog Aktif"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Restore
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table Layout */}
        <div className="hidden lg:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-100/70 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[10px]">
                <th className="py-3 px-4">Kode / Sediaan</th>
                <th className="py-3 px-4">Kategori & Lokasi</th>
                <th className="py-3 px-4">
                  <div className="flex items-center gap-1.5">
                    <span>Harga Beli (HPP)</span>
                    {priceDisplayMode === 'inc' && (
                      <span className="text-[9px] bg-blue-100 text-blue-900 font-extrabold px-1.5 py-0.5 rounded border border-blue-300">
                        +PPN 11%
                      </span>
                    )}
                    {priceDisplayMode === 'non' && (
                      <span className="text-[9px] bg-amber-100 text-amber-900 font-extrabold px-1.5 py-0.5 rounded border border-amber-300">
                        DPP Non-PPN
                      </span>
                    )}
                    {priceDisplayMode === 'both' && (
                      <span className="text-[9px] bg-slate-200 text-slate-800 font-extrabold px-1.5 py-0.5 rounded">
                        Semua Skema
                      </span>
                    )}
                  </div>
                </th>
                <th className="py-3 px-4">
                  <div className="flex items-center gap-1.5">
                    <span>Harga Jual Obat</span>
                    {priceDisplayMode === 'inc' && (
                      <span className="text-[9px] bg-emerald-100 text-emerald-900 font-extrabold px-1.5 py-0.5 rounded border border-emerald-300">
                        +PPN 11%
                      </span>
                    )}
                    {priceDisplayMode === 'non' && (
                      <span className="text-[9px] bg-amber-100 text-amber-900 font-extrabold px-1.5 py-0.5 rounded border border-amber-300">
                        DPP Non-PPN
                      </span>
                    )}
                    {priceDisplayMode === 'both' && (
                      <span className="text-[9px] bg-slate-200 text-slate-800 font-extrabold px-1.5 py-0.5 rounded">
                        Semua Skema
                      </span>
                    )}
                  </div>
                </th>
                <th className="py-3 px-4">Stok (Min)</th>
                <th className="py-3 px-4">Tanggal Expired</th>
                <th className="py-3 px-4 text-center">Status</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedMedicines.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400">
                    Tidak ada obat yang cocok dengan kriteria pencarian.
                  </td>
                </tr>
              ) : (
                paginatedMedicines.map(med => {
                  const expStatus = getExpiredStatus(med.expiredDate);
                  const isLowStock = med.stock <= med.minStock;

                  const isPpn = med.isPpnIncluded ?? true;
                  const rate = isPpn ? (med.ppnRate ?? 11) : 0;
                  let pInc: number;
                  let pNon: number;
                  let purInc: number;
                  let purNon: number;

                  if (!isPpn) {
                    pNon = med.priceNonPpn || med.price || 0;
                    pInc = pNon;
                    purNon = med.purchasePriceNonPpn || med.purchasePrice || 0;
                    purInc = purNon;
                  } else {
                    pInc = med.priceIncPpn || med.price || 0;
                    pNon = med.priceNonPpn || Math.round(pInc / (1 + (rate > 0 ? rate : 11) / 100));
                    purInc = med.purchasePriceIncPpn || med.purchasePrice || 0;
                    purNon = med.purchasePriceNonPpn || Math.round(purInc / (1 + (rate > 0 ? rate : 11) / 100));
                  }

                  return (
                    <tr key={med.id} className="hover:bg-slate-50/80 transition-colors">
                      {/* Code & Name */}
                      <td className="py-3 px-4">
                        <div className="font-mono font-bold text-slate-900 text-[11px]">{med.code}</div>
                        <div className="font-semibold text-slate-900 text-xs">{med.name}</div>
                        <div className="text-[10px] text-slate-500">Satuan: {med.unit}{med.unit === 'Lusin' ? ' (12 pcs)' : ''}</div>
                      </td>

                      {/* Category & Location & Tax Badge */}
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="inline-block px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 font-medium text-[10px]">
                            {med.category}
                          </span>
                          {isPpn ? (
                            <span className="inline-flex items-center gap-1 text-[9px] font-extrabold text-blue-800 bg-blue-50 border border-blue-200 px-1.5 py-0.2 rounded-md">
                              🏷️ PPN {rate}%
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[9px] font-extrabold text-amber-900 bg-amber-50 border border-amber-300 px-1.5 py-0.2 rounded-md">
                              📄 Non-PPN
                            </span>
                          )}
                        </div>
                        {med.location && (
                          <div className="text-[10px] text-slate-500 mt-1">📍 {med.location}</div>
                        )}
                      </td>

                      {/* HPP Modal Beli (Non-PPN vs Inc. PPN) */}
                      <td className="py-3 px-4">
                        {!isPpn ? (
                          <div>
                            <div className="font-bold text-slate-900 text-xs">{formatRupiah(purNon)}</div>
                            <div className="text-[9px] text-amber-800 font-bold bg-amber-50 border border-amber-200 inline-block px-1.5 py-0.2 rounded mt-0.5">
                              HPP Non-PPN (Bebas PPN)
                            </div>
                          </div>
                        ) : (
                          <>
                            {priceDisplayMode === 'both' && (
                              <div className="space-y-0.5">
                                <div className="font-bold text-slate-900 text-xs">{formatRupiah(purInc)}</div>
                                <div className="text-[9px] font-semibold text-slate-500">
                                  (+PPN {rate}%): <span className="font-bold text-slate-700">{formatRupiah(purInc)}</span>
                                </div>
                                <div className="text-[9px] text-slate-500">
                                  DPP (Non-PPN): <span className="font-bold text-slate-700">{formatRupiah(purNon)}</span>
                                </div>
                              </div>
                            )}
                            {priceDisplayMode === 'inc' && (
                              <div>
                                <div className="font-bold text-slate-900">{formatRupiah(purInc)}</div>
                                <div className="text-[9px] text-emerald-700 font-semibold">+PPN {rate}%</div>
                              </div>
                            )}
                            {priceDisplayMode === 'non' && (
                              <div>
                                <div className="font-bold text-slate-900">{formatRupiah(purNon)}</div>
                                <div className="text-[9px] text-slate-500 font-medium">DPP Tanpa PPN</div>
                              </div>
                            )}
                          </>
                        )}
                      </td>

                      {/* Harga Jual Obat (Non-PPN vs Inc. PPN) */}
                      <td className="py-3 px-4">
                        {!isPpn ? (
                          <div>
                            <div className="font-extrabold text-slate-900 text-xs">{formatRupiah(pNon)}</div>
                            <div className="text-[9px] font-bold text-amber-800 bg-amber-50 border border-amber-200 inline-block px-1.5 py-0.2 rounded mt-0.5">
                              Harga Non-PPN
                            </div>
                          </div>
                        ) : (
                          <>
                            {priceDisplayMode === 'both' && (
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-extrabold text-emerald-700 text-xs">{formatRupiah(pInc)}</span>
                                  <span className="text-[9px] font-bold bg-emerald-100 text-emerald-800 px-1 py-0.2 rounded">
                                    Inc PPN {rate}%
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-600 font-medium">
                                  Harga DPP (Non-PPN): <strong className="text-slate-800 font-bold">{formatRupiah(pNon)}</strong>
                                </div>
                              </div>
                            )}

                            {priceDisplayMode === 'inc' && (
                              <div>
                                <div className="font-extrabold text-emerald-700 text-xs">{formatRupiah(pInc)}</div>
                                <div className="text-[9px] font-bold text-emerald-800 bg-emerald-100 inline-block px-1 rounded mt-0.5">
                                  Termasuk PPN {rate}%
                                </div>
                              </div>
                            )}

                            {priceDisplayMode === 'non' && (
                              <div>
                                <div className="font-extrabold text-indigo-900 text-xs">{formatRupiah(pNon)}</div>
                                <div className="text-[9px] font-semibold text-slate-500">Harga DPP (Tanpa PPN)</div>
                              </div>
                            )}
                          </>
                        )}
                        <div className="mt-2 border-t border-slate-100 pt-2">
                          <div className="mb-1 text-[9px] font-extrabold uppercase tracking-wide text-indigo-700">Semua Harga Aktif</div>
                          <MedicinePriceSummary medicine={med} customers={customers} excludePrimaryNormal />
                        </div>
                      </td>

                      {/* Stock */}
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`font-bold text-sm ${
                              isLowStock ? 'text-rose-600' : 'text-slate-900'
                            }`}
                          >
                            {formatStockDisplay(med.stock, med.unit, med.unitMultiplier, med.units)}
                          </span>
                          <span className="text-[10px] text-slate-500">
                            (Min: {med.minStock})
                          </span>
                        </div>
                        {isLowStock && (
                          <span className="inline-flex items-center gap-1 text-[9px] font-bold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded mt-0.5 border border-rose-200">
                            <AlertTriangle className="w-3 h-3" /> Stok Menipis
                          </span>
                        )}
                      </td>

                      {/* Expired Date */}
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-800">{formatDate(med.expiredDate)}</div>
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold border mt-0.5 ${expStatus.badgeColor}`}
                        >
                          {expStatus.label}
                        </span>
                      </td>

                      {/* Status */}
                      <td className="py-3 px-4 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            med.isActive
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                              : 'bg-slate-200 text-slate-700 border border-slate-300'
                          }`}
                        >
                          {med.isActive ? '🟢 Aktif' : '📁 Non-Aktif (Terhapus)'}
                        </span>
                        {!med.isActive && (
                          <div className="text-[9px] text-slate-500 font-medium mt-0.5">
                            Laporan Penjualan Aman
                          </div>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() => openHistoryModal(med)}
                            className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
                            title="Riwayat Perubahan Stok"
                          >
                            <History className="w-4 h-4" />
                          </button>

                          <button
                            onClick={() => openEditModal(med)}
                            className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                            title="Edit Obat & Pengaturan PPN"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>

                          {med.isActive ? (
                            <button
                              onClick={() => handleDelete(med)}
                              className={`p-1.5 rounded-lg transition-colors ${
                                currentUser.role === 'admin'
                                  ? 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                                  : 'text-slate-300 cursor-not-allowed opacity-50'
                              }`}
                              title={
                                currentUser.role === 'admin'
                                  ? 'Hapus Obat (Aman untuk Laporan Penjualan)'
                                  : 'Hanya Admin yang dapat menghapus'
                              }
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          ) : (
                            <button
                              onClick={() => handleRestore(med)}
                              className={`p-1.5 rounded-lg transition-colors ${
                                currentUser.role === 'admin'
                                  ? 'text-emerald-600 hover:text-emerald-800 hover:bg-emerald-50'
                                  : 'text-slate-300 cursor-not-allowed opacity-50'
                              }`}
                              title="Pulihkan (Restore) Obat ke Katalog Aktif"
                            >
                              <RotateCcw className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <PaginationControls
          currentPage={currentPage}
          totalPages={Math.ceil(filteredMedicines.length / ITEMS_PER_PAGE)}
          onPageChange={setCurrentPage}
          totalItems={filteredMedicines.length}
          itemsPerPage={ITEMS_PER_PAGE}
        />
      </div>

      {/* Add / Edit Medicine Modal with StockInView layout */}
      {isFormOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-none w-full border border-slate-200 shadow-2xl p-6 space-y-5 animate-fade-in my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <div className={`p-2.5 rounded-2xl text-white ${itemType === 'obat' ? 'bg-emerald-600' : 'bg-purple-600'}`}>
                  {itemType === 'obat' ? <PackagePlus className="w-5 h-5" /> : <ShoppingBag className="w-5 h-5" />}
                </div>
                <div>
                  <h3 className="text-lg font-extrabold text-slate-900">
                    {editingMedicine
                      ? `Edit ${itemType === 'obat' ? 'Sediaan Obat' : 'Barang Non-Obat'}`
                      : `Tambah ${itemType === 'obat' ? 'Obat Baru' : 'Barang Non-Obat Baru'}`}
                  </h3>
                  <p className="text-sm text-slate-500">
                    {editingMedicine
                      ? 'Penetapan harga jual otomatis berbasis Modal, BHP (Bahan Habis Pakai), dan Persentase Margin.'
                      : 'Atur data produk dan penetapan harga jual kasir.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                disabled={isSaving || saveOutcomeUnknown}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-xl hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4 text-sm">
              <fieldset disabled={isSaving || saveOutcomeUnknown} className="min-w-0 space-y-4 border-0 p-0 m-0">
              {alertMessage && (
                <InlineNotice
                  message={alertMessage}
                  onDismiss={() => setAlertMessage(null)}
                />
              )}
              {/* Item Type Selector Switcher (Hanya Bisa Dipilih Saat Tambah Item Baru) */}
              {!editingMedicine ? (
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex items-center justify-between gap-3">
                  <span className="font-bold text-slate-700">Tipe / Klasifikasi Produk:</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setItemType('obat');
                        if (['Barang Umum', 'Perawatan & Kosmetik', 'Makanan & Minuman', 'Lainnya'].includes(category)) {
                          setCategory('Obat Bebas');
                        }
                      }}
                      className={`px-3 py-1.5 rounded-lg text-sm font-extrabold flex items-center gap-1.5 transition-all cursor-pointer ${
                        itemType === 'obat'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'bg-white text-slate-600 border border-slate-200'
                      }`}
                    >
                      <Pill className="w-3.5 h-3.5" />
                      Obat
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setItemType('non_obat');
                        if (['Obat Bebas', 'Obat Bebas Terbatas', 'Obat Keras', 'Jamu & Herbal', 'Suplemen & Vitamin', 'Alat Kesehatan'].includes(category)) {
                          setCategory('Barang Umum');
                        }
                      }}
                      className={`px-3 py-1.5 rounded-lg text-sm font-extrabold flex items-center gap-1.5 transition-all cursor-pointer ${
                        itemType === 'non_obat'
                          ? 'bg-purple-600 text-white shadow-xs'
                          : 'bg-white text-slate-600 border border-slate-200'
                      }`}
                    >
                      <Tag className="w-3.5 h-3.5" />
                      Non-Obat
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 flex items-center justify-between gap-3">
                  <span className="font-bold text-slate-700">Tipe / Klasifikasi Produk:</span>
                  <span className={`px-3 py-1 rounded-lg text-sm font-extrabold flex items-center gap-1.5 ${
                    itemType === 'obat' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-purple-100 text-purple-800 border border-purple-300'
                  }`}>
                    {itemType === 'obat' ? <Pill className="w-3.5 h-3.5" /> : <Tag className="w-3.5 h-3.5" />}
                    {itemType === 'obat' ? 'Sediaan Obat' : 'Barang Non-Obat'} (Terkunci)
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Kode Item *</label>
                  <input
                    type="text"
                    required
                    value={code}
                    onChange={e => setCode(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 font-mono font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Nama Item *</label>
                  <input
                    type="text"
                    required
                    placeholder={itemType === 'obat' ? 'cth. Amoxicillin 500mg' : 'cth. Sabun Cuci Tangan'}
                    value={name}
                    onChange={e => setName(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Kategori</label>
                  <select
                    value={category}
                    onChange={e => setCategory(e.target.value as MedicineCategory)}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    {itemType === 'obat' ? (
                      <>
                        <option value="Obat Bebas">Obat Bebas</option>
                        <option value="Obat Bebas Terbatas">Obat Bebas Terbatas</option>
                        <option value="Obat Keras">Obat Keras</option>
                        <option value="Jamu & Herbal">Jamu & Herbal</option>
                        <option value="Suplemen & Vitamin">Suplemen & Vitamin</option>
                        <option value="Alat Kesehatan">Alat Kesehatan</option>
                      </>
                    ) : (
                      <>
                        <option value="Barang Umum">Barang Umum</option>
                        <option value="Perawatan & Kosmetik">Perawatan & Kosmetik</option>
                        <option value="Makanan & Minuman">Makanan & Minuman</option>
                        <option value="Lainnya">Lainnya</option>
                      </>
                    )}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Satuan</label>
                  <select
                    value={unit}
                    onChange={e => {
                      const nextUnit = e.target.value;
                      setUnit(nextUnit);
                      setUnitRows(rows => synchronizePrimaryUnit(rows, nextUnit));
                    }}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    {AVAILABLE_UNITS.map(option => <option key={option} value={option}>{option}</option>)}
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Lokasi Rak</label>
                  <input
                    type="text"
                    value={location}
                    onChange={e => setLocation(e.target.value)}
                    placeholder="cth. Rak A1"
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block font-bold text-slate-700">
                      {editingMedicine ? 'Stok Fisik (Satuan Dasar) *' : 'Stok Awal (Satuan Dasar) *'}
                    </label>
                    {editingMedicine && (
                       <span className="text-xs text-slate-500 font-medium">
                        Awal: <strong className="text-slate-800 font-bold">{editingMedicine.stock}</strong> Pcs dasar
                      </span>
                    )}
                  </div>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={stock}
                    onChange={e => {
                      const val = e.target.value;
                      setStock(val === '' ? 0 : Math.max(0, parseInt(val, 10) || 0));
                    }}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <p className="mt-1 text-xs text-slate-500">Stok selalu disimpan dan dihitung dalam satuan dasar (Pcs dasar).</p>
                  {editingMedicine && (() => {
                    const diff = stock - editingMedicine.stock;
                    if (diff === 0) {
                      return (
                        <p className="text-xs text-slate-500 mt-1 flex items-center gap-1 font-medium">
                          <Info className="w-3 h-3 text-slate-400 shrink-0" />
                          Stok tidak berubah (0 selisih).
                        </p>
                      );
                    }
                    if (diff > 0) {
                      return (
                        <p className="text-xs text-emerald-700 mt-1 flex items-center gap-1 font-bold">
                          <span className="inline-block px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 text-xs font-extrabold">
                            +{diff} Pcs dasar
                          </span>
                          Penambahan stok dicatat ke riwayat.
                        </p>
                      );
                    }
                    return (
                      <p className="text-xs text-rose-700 mt-1 flex items-center gap-1 font-bold">
                        <span className="inline-block px-1.5 py-0.2 rounded bg-rose-100 text-rose-800 text-xs font-extrabold">
                            {diff} Pcs dasar
                        </span>
                        Pengurangan stok dicatat ke riwayat.
                      </p>
                    );
                  })()}
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Stok Minimum Alert</label>
                  <input
                    type="number"
                    min="0"
                    value={minStock}
                    onChange={e => setMinStock(Number(e.target.value))}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Tanggal Expired</label>
                  <input
                    type="date"
                    value={expiredDate}
                    onChange={e => setExpiredDate(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>

              {/* STOCK ADJUSTMENT REASON FIELD - Tampil bila stok diubah saat mode Edit */}
              {editingMedicine && stock !== editingMedicine.stock && (
                <div className="bg-amber-50/80 border border-amber-200 p-3.5 rounded-2xl space-y-1.5 animate-in fade-in duration-200 shadow-2xs">
                  <label className="block text-sm font-bold text-amber-900 flex items-center gap-1.5">
                    <History className="w-3.5 h-3.5 text-amber-700" />
                    Catatan / Alasan Penyesuaian Stok (Opsional)
                  </label>
                  <input
                    type="text"
                    value={stockAdjustmentNote}
                    onChange={e => setStockAdjustmentNote(e.target.value)}
                    placeholder={`cth. Koreksi fisik rak ${location || 'A1'} / opnam manual`}
                    className="w-full border border-amber-300 bg-white rounded-xl px-3 py-2 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                  <p className="text-xs text-amber-700 font-medium">
                    Perubahan selisih stok (<strong>{editingMedicine.stock}</strong> → <strong>{stock}</strong>) otomatis disimpan ke log riwayat mutasi stok.
                  </p>
                </div>
              )}

              {/* AUTOMATIC PRICING & MARGIN SECTION - Hanya Tampil Saat Edit Item */}
              {editingMedicine && (
                <div className="bg-slate-50 border border-slate-200 p-4 rounded-2xl space-y-3">
                  <h4 className="font-extrabold text-slate-800 text-sm flex items-center gap-2">
                    <Calculator className="w-4 h-4 text-emerald-600" />
                    Kalkulasi Otomatis Harga Jual (Harga Beli + BHP + Margin)
                  </h4>

                   <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Harga Beli / Modal (Rp) *</label>
                      <input
                        type="number"
                        min="0"
                        required
                        value={isPpnIncluded ? purchasePriceIncPpn : purchasePriceNonPpn}
                        onChange={e => {
                          const val = Number(e.target.value);
                          if (isPpnIncluded) {
                            handlePurchaseIncPpnChange(val);
                          } else {
                            handlePurchaseNonPpnChange(val);
                          }
                        }}
                        className="w-full border border-slate-200 bg-white rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                     </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Margin harga normal (%)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.5"
                        value={marginPct}
                        onChange={e => {
                          const margin = Math.max(0, Number(e.target.value) || 0);
                          setMarginPct(margin);
                          const hpp = Number((isPpnIncluded ? purchasePriceIncPpn : purchasePriceNonPpn) || 0);
                          const price = Math.round((hpp + Number(bhpAmount || 0)) * (1 + margin / 100));
                          if (isPpnIncluded) handlePriceIncPpnChange(price, false);
                          else handlePriceNonPpnChange(price, false);
                        }}
                        placeholder="0"
                        className="w-full border border-slate-200 bg-white rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>

                   <div>
                      <label className="block font-bold text-slate-700 mb-1">Bahan Habis Pakai / BHP (Rp)</label>
                      <input
                        type="number"
                        min="0"
                        value={bhpAmount}
                        onChange={e => {
                          const val = Math.max(0, Number(e.target.value) || 0);
                          setBhpAmount(val);
                          const hpp = Number((isPpnIncluded ? purchasePriceIncPpn : purchasePriceNonPpn) || 0);
                          const price = Math.round((hpp + val) * (1 + Number(marginPct || 0) / 100));
                          if (isPpnIncluded) handlePriceIncPpnChange(price, false);
                          else handlePriceNonPpnChange(price, false);
                        }}
                        placeholder="0"
                        className="w-full border border-slate-200 bg-white rounded-xl px-3 py-2 font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>

                  </div>

                  {/* DYNAMIC PRICE RESULT DISPLAY WITH APPLY ACTION BUTTON */}
                  {(() => {
                    const hpp = Number((isPpnIncluded ? purchasePriceIncPpn : purchasePriceNonPpn) || 0);
                    const bhp = Number(bhpAmount || 0);
                    const margin = Number(marginPct || 0);
                    const totalHpp = hpp + bhp;
                    const computedSellingPrice = Math.round(totalHpp * (1 + margin / 100));

                    const handleApplyCalculatedPrice = () => {
                      if (isPpnIncluded) {
                        handlePriceIncPpnChange(computedSellingPrice, false);
                      } else {
                        handlePriceNonPpnChange(computedSellingPrice, false);
                      }
                    };

                    return (
                      <div className="bg-emerald-900 text-white p-3.5 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-3 font-mono shadow-xs">
                        <div>
                           <span className="text-xs text-emerald-300 font-sans block">Simulasi Formula Harga Jual:</span>
                          <span className="text-sm font-semibold text-emerald-100">
                            Total HPP ({formatRupiah(hpp)} + BHP {formatRupiah(bhp)}) = <strong className="text-white">{formatRupiah(totalHpp)}</strong>
                          </span>
                        </div>
                        <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
                          <div className="text-right">
                             <span className="text-xs text-emerald-300 font-sans block">Harga Kalkulasi (+{margin}% Margin):</span>
                            <span className="text-base font-extrabold text-amber-300">{formatRupiah(computedSellingPrice)}</span>
                          </div>
                          <button
                            type="button"
                            onClick={handleApplyCalculatedPrice}
                            className="px-3 py-2 bg-amber-400 hover:bg-amber-300 text-emerald-950 font-extrabold rounded-xl text-sm font-sans transition-all shadow-md flex items-center gap-1.5 shrink-0 cursor-pointer active:scale-95"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            Terapkan Ke Harga Jual
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* PPN DETAILS & OVERRIDE */}
              <div className="p-3.5 rounded-2xl bg-slate-900 text-white space-y-3 shadow-md border border-slate-800">
                <div className="flex items-center justify-between border-b border-slate-700/80 pb-2">
                  <div className="flex items-center gap-2">
                    <div className="p-1 rounded bg-emerald-500/20 text-emerald-400">
                      <Receipt className="w-3.5 h-3.5" />
                    </div>
                    <span className="font-extrabold text-sm text-white">Detail Skema PPN & Harga Jual Kasir</span>
                  </div>

                  <div className="flex items-center gap-1 bg-slate-800 p-1 rounded-lg border border-slate-700">
                    <button
                      type="button"
                      onClick={() => {
                        setIsPpnIncluded(true);
                        const rate = ppnRate > 0 ? ppnRate : 11;
                        handlePpnRateChange(rate);
                      }}
                       className={`px-2 py-0.5 rounded text-xs font-extrabold transition-colors ${
                        isPpnIncluded ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      🏷️ Faktur PPN 11%
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsPpnIncluded(false);
                        handlePpnRateChange(0);
                      }}
                       className={`px-2 py-0.5 rounded text-xs font-extrabold transition-colors ${
                        !isPpnIncluded ? 'bg-amber-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      📄 Non-PPN
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                     <label className="block text-xs font-semibold text-slate-300 mb-1">
                      Harga Jual Non-PPN (DPP)
                    </label>
                    <div className="relative">
                       <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">Rp</span>
                      <input
                        type="number"
                        min="0"
                        value={priceNonPpn}
                        onChange={e => handlePriceNonPpnChange(Number(e.target.value))}
                        className="w-full pl-7 pr-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 font-bold text-sm focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>

                  <div>
                     <label className="block text-xs font-bold text-indigo-300 mb-1">
                      Harga Jual + PPN ({ppnRate || 11}%)
                    </label>
                    <div className="relative">
                       <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-indigo-300 font-bold text-xs">Rp</span>
                      <input
                        type="number"
                        min="0"
                        value={priceIncPpn}
                        onChange={e => handlePriceIncPpnChange(Number(e.target.value))}
                        className="w-full pl-7 pr-2 py-1.5 rounded-lg bg-slate-900 border border-indigo-500/50 text-indigo-200 font-extrabold text-sm focus:outline-none focus:border-indigo-400"
                      />
                    </div>
                  </div>
               </div>
              </div>

              <MedicineUnitEditor
                units={unitRows}
                customPrices={customPrices}
                normalCustomerPrices={normalCustomerPrices}
                customers={customers}
                onAddCustomer={quickAddCustomer}
                enableMarginPricing={Boolean(editingMedicine)}
                normalPrice={isPpnIncluded ? priceIncPpn : priceNonPpn}
                normalMarginPct={marginPct}
                normalBhpAmount={bhpAmount}
                purchasePricePerBase={purchasePricePerBaseFromPackage(
                  isPpnIncluded ? purchasePriceIncPpn : purchasePriceNonPpn,
                  unitRows[0],
                )}
                 onChange={rows => {
                  const normalizedRows = normalizeMedicineUnits(rows);
                  const primary = normalizedRows[0];
                  const packageHpp = isPpnIncluded ? purchasePriceIncPpn : purchasePriceNonPpn;
                  setUnitRows(synchronizeUnitPurchasePrices(normalizedRows, purchasePricePerBaseFromPackage(packageHpp, primary)));
                  if (primary) {
                    setUnit(primary.unit);
                  }
                }}
                onCustomPricesChange={setCustomPrices}
                onNormalCustomerPricesChange={setNormalCustomerPrices}
              />

              </fieldset>

              <div className="flex items-center gap-3 pt-2 justify-between">
                <label className="flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isActive}
                    disabled={isSaving || saveOutcomeUnknown}
                    onChange={e => setIsActive(e.target.checked)}
                    className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>Status Aktif (Dapat dijual)</span>
                </label>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setIsFormOpen(false)}
                    disabled={isSaving || saveOutcomeUnknown}
                    className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-sm transition-colors"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    aria-busy={isSaving}
                    className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-wait text-white font-extrabold rounded-xl text-sm transition-all shadow-md flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {isSaving ? 'Menyimpan...' : saveOutcomeUnknown ? 'Periksa & Coba Lagi' : editingMedicine ? 'Simpan Perubahan' : 'Simpan Item Baru'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stock History Modal */}
      {selectedHistoryMed && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4 text-center sm:p-6">
            <div className="bg-white rounded-2xl shadow-xl max-w-2xl w-full border border-slate-100 overflow-hidden text-left my-auto animate-in fade-in duration-200">
              <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div>
                <h3 className="font-bold text-sm">
                  Riwayat Mutasi Stok {selectedHistoryMed.itemType === 'non_obat' ? 'Barang Non-Obat' : 'Obat'}
                </h3>
                <p className="text-xs text-slate-400">
                  {selectedHistoryMed.name} ({selectedHistoryMed.code})
                </p>
              </div>
              <button
                onClick={() => setSelectedHistoryMed(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 max-h-[60vh] overflow-y-auto">
              {(() => {
                const totalHistory = medicineHistory?.total ?? 0;
                const totalHistoryPages = Math.ceil(totalHistory / HISTORY_ITEMS_PER_PAGE);

                if (medicineHistoryError) return <p className="text-center text-rose-600 py-6 text-xs">{medicineHistoryError}</p>;
                if (!medicineHistory) return <p className="text-center text-slate-400 py-6 text-xs">Memuat riwayat stok...</p>;
                if (totalHistory === 0) {
                  return (
                    <p className="text-center text-slate-400 py-6 text-xs">
                      Belum ada log pergerakan stok untuk {selectedHistoryMed.itemType === 'non_obat' ? 'barang non-obat' : 'obat'} ini.
                    </p>
                  );
                }

                return (
                  <>
                    {medicineHistory.rows.length === 0 ? null : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-500 font-bold uppercase text-[10px]">
                          <th className="py-2">Tanggal</th>
                          <th className="py-2">Jenis</th>
                          <th className="py-2">Sebelum</th>
                          <th className="py-2">Jumlah</th>
                          <th className="py-2">Sesudah</th>
                          <th className="py-2">Keterangan</th>
                          <th className="py-2">Petugas</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {medicineHistory.rows.map((sh, idx) => (
                          <tr key={`${sh.id}-${idx}`} className="hover:bg-slate-50">
                            <td className="py-2 text-slate-500">{sh.date}</td>
                            <td className="py-2">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                  sh.type === 'masuk'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : sh.type === 'keluar'
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-blue-100 text-blue-800'
                                }`}
                              >
                                {sh.type.toUpperCase()}
                              </span>
                            </td>
                            <td className="py-2 font-mono">{sh.prevStock}</td>
                            <td
                              className={`py-2 font-mono font-bold ${
                                sh.amount > 0 ? 'text-emerald-600' : 'text-rose-600'
                              }`}
                            >
                              {sh.inputQty !== undefined && sh.inputUnit ? `${sh.amount > 0 ? '+' : ''}${sh.inputQty} ${sh.inputUnit} (${sh.amount} Pcs dasar)` : (sh.amount > 0 ? `+${sh.amount} Pcs dasar` : `${sh.amount} Pcs dasar`)}
                            </td>
                            <td className="py-2 font-mono font-bold text-slate-900">{sh.newStock}</td>
                            <td className="py-2 text-slate-600">{sh.note}</td>
                            <td className="py-2 text-slate-500">{sh.user}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    )}

                    <PaginationControls
                      currentPage={historyPage}
                      totalPages={totalHistoryPages}
                      onPageChange={setHistoryPage}
                      totalItems={totalHistory}
                      itemsPerPage={HISTORY_ITEMS_PER_PAGE}
                    />
                  </>
                );
              })()}
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-100 text-right">
              <button
                onClick={() => setSelectedHistoryMed(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-white font-semibold text-xs"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* Custom Delete Confirmation Modal */}
      {deletingMedicine && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4 text-center sm:p-6">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4 animate-in fade-in zoom-in-95 text-left my-auto">
              <div className="flex items-start gap-3">
              <div className="p-3 bg-rose-100 text-rose-600 rounded-2xl shrink-0">
                <Trash2 className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="font-bold text-slate-900 text-base">Konfirmasi Hapus Produk</h3>
                <p className="text-xs text-slate-500">
                  Apakah Anda yakin ingin menghapus produk obat berikut dari katalog aktif?
                </p>
              </div>
            </div>

            <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-2">
              <div className="font-bold text-slate-900 text-sm">{deletingMedicine.name}</div>
              <div className="text-slate-500 font-mono text-[11px]">Kode: {deletingMedicine.code} | Kategori: {deletingMedicine.category}</div>
              
              <div className="border-t border-slate-200 pt-2 text-[11px] text-slate-600 space-y-1">
                <div className="flex items-start gap-1.5 text-emerald-700 font-semibold">
                  <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600 mt-0.5" />
                  <span>Riwayat Transaksi & Laporan Penjualan TETAP TERSIMPAN SANGAT AMAN.</span>
                </div>
                <div className="flex items-start gap-1.5 text-slate-600">
                  <Archive className="w-4 h-4 shrink-0 text-slate-500 mt-0.5" />
                  <span>Obat dipindahkan ke status <strong>Non-Aktif (Arsip)</strong>. Anda dapat mengaktifkannya (restore) kapan saja.</span>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                onClick={() => setDeletingMedicine(null)}
                disabled={isConfirmingMasterAction}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors"
              >
                Batal
              </button>
              <button
                onClick={confirmDelete}
                disabled={isConfirmingMasterAction}
                aria-busy={isConfirmingMasterAction}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold transition-colors flex items-center gap-1.5 shadow-sm shadow-rose-200"
              >
                <Trash2 className="w-4 h-4" />
                {isConfirmingMasterAction ? 'Mengarsipkan...' : 'Ya, Hapus Produk'}
              </button>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* Custom Restore Confirmation Modal */}
      {restoringMedicine && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4 text-center sm:p-6">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4 animate-in fade-in text-left my-auto">
              <div className="flex items-start gap-3">
              <div className="p-3 bg-emerald-100 text-emerald-600 rounded-2xl shrink-0">
                <RotateCcw className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="font-bold text-slate-900 text-base">Konfirmasi Pulihkan Produk</h3>
                <p className="text-xs text-slate-500">
                  Aktifkan kembali sediaan obat ini ke katalog aktif kasir & manajemen stok?
                </p>
              </div>
            </div>

            <div className="p-3.5 bg-emerald-50/60 rounded-xl border border-emerald-100 text-xs space-y-1">
              <div className="font-bold text-emerald-950 text-sm">{restoringMedicine.name}</div>
              <div className="text-emerald-700 font-mono text-[11px]">Kode: {restoringMedicine.code}</div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                onClick={() => setRestoringMedicine(null)}
                disabled={isConfirmingMasterAction}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors"
              >
                Batal
              </button>
              <button
                onClick={confirmRestore}
                disabled={isConfirmingMasterAction}
                aria-busy={isConfirmingMasterAction}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold transition-colors flex items-center gap-1.5"
              >
                <RotateCcw className="w-4 h-4" />
                {isConfirmingMasterAction ? 'Memulihkan...' : 'Ya, Pulihkan ke Katalog'}
              </button>
            </div>
          </div>
        </div>
      </div>
      )}

    </div>
  );
};

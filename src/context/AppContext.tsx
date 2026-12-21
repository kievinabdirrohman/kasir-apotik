import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import {
  Medicine,
  Customer,
  Doctor,
  User,
  Transaction,
  PharmacySettings,
  ActiveTab,
  TransactionItem,
  CashFlow,
} from '../types';
import {
  initialUsers,
  initialSettings,
} from '../data/initialData';
import { getDaysUntilExpired, getWIBDateTimeString, getWIBDateString, sortByUpdatedAt } from '../utils/formatters';
import { validatePasswordStrength } from '../utils/authUtils';
import { transactionItemCost } from '../utils/unitConversion';
import {
  initializeApp,
  createTransaction as apiCreateTransaction,
  cancelTransaction as apiCancelTransaction,
  receiveInventory,
  adjustInventory,
  getAuthStatus,
  loginUser,
  bootstrapAdmin as apiBootstrapAdmin,
  getCurrentUser,
  logoutUser,
  setAuthSession,
  clearAuthSession,
  updateProfileApi,
  resumePendingInventoryOperations,
  addMedicine as apiAddMedicine,
  updateMedicine as apiUpdateMedicine,
  deleteMedicine as apiDeleteMedicine,
  addCustomer as apiAddCustomer,
  updateCustomer as apiUpdateCustomer,
  deleteCustomer as apiDeleteCustomer,
  addDoctor as apiAddDoctor,
  updateDoctor as apiUpdateDoctor,
  deleteDoctor as apiDeleteDoctor,
  addUser as apiAddUser,
  updateUser as apiUpdateUser,
  deleteUser as apiDeleteUser,
  updateSettings as apiUpdateSettings,
  addCashFlow as apiAddCashFlow,
  deleteCashFlow as apiDeleteCashFlow,
  syncCustomerPrices as apiSyncCustomerPrices,
  type CustomerPriceSyncSummary,
} from '../services/api';

interface AppContextType {
  // Navigation & User Role
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  currentUser: User | null;
  setCurrentUser: (user: User | null) => void;
  users: User[];

  // Auth Actions
  login: (username: string, password: string) => Promise<{ success: boolean; message: string; user?: User }>;
  bootstrapAdmin: (name: string, username: string, password: string) => Promise<{ success: boolean; message: string; user?: User }>;
  needsBootstrap: boolean;
  logout: () => void;
  updateProfile: (data: {
    name: string;
    username: string;
    phone?: string;
    currentPassword?: string;
    newPassword?: string;
  }) => Promise<{ success: boolean; message: string }>;

  // Core Data
  medicines: Medicine[];
  customers: Customer[];
  doctors: Doctor[];
  settings: PharmacySettings;
  cashFlows: CashFlow[];

  // CashFlow Actions
  addCashFlow: (cashFlow: Omit<CashFlow, 'id' | 'date' | 'recordedBy'>) => Promise<void>;
  deleteCashFlow: (id: string) => Promise<void>;

  // Medicine Actions
  addMedicine: (medicine: Omit<Medicine, 'id'>) => Promise<Medicine>;
  updateMedicine: (id: string, medicine: Partial<Medicine>, stockMutationNote?: string) => Promise<void>;
  deleteMedicine: (id: string) => Promise<void>;
  restoreMedicine: (id: string) => Promise<void>;

  syncCustomerPrices: () => Promise<CustomerPriceSyncSummary>;

  // Stock In & Adjustment Actions
  addStock: (
    medicineId: string,
    amount: number,
    note: string,
    details?: {
      taxType?: 'PPN' | 'NON_PPN';
      purchasePrice?: number;
      sellingPrice?: number;
      ppnAmount?: number;
      marginPct?: number;
      noBatch?: string;
      expiredDate?: string;
      inputUnitId?: string;
      inputUnit?: string;
      inputQty?: number;
      inputMultiplier?: number;
      updateMedicineMaster?: boolean;
      masterPatch?: Partial<Medicine>;
      supplier?: string;
      invoiceNo?: string;
    }
  ) => Promise<void>;
  adjustStock: (medicineId: string, newStock: number, note: string, noBatch?: string) => Promise<void>;
  bulkAdjustStock: (adjustments: { medicineId: string; newStock: number; note: string; noBatch?: string; expectedRevision?: number }[]) => Promise<void>;
  bulkAddStock: (
    items: {
      medicineId: string;
      amount: number;
      note: string;
      taxType?: 'PPN' | 'NON_PPN';
      purchasePrice?: number;
      sellingPrice?: number;
      ppnAmount?: number;
      marginPct?: number;
      updateMedicineMaster?: boolean;
      supplier?: string;
      invoiceNo?: string;
    }[],
    reference?: { supplier: string; invoiceNo: string }
  ) => Promise<void>;

  // Customer Actions
  addCustomer: (customer: Omit<Customer, 'id' | 'memberNo' | 'totalSpent' | 'totalTransactions' | 'createdAt'>) => Promise<Customer>;
  updateCustomer: (id: string, customer: Partial<Customer>) => Promise<void>;
  deleteCustomer: (id: string) => Promise<void>;

  // Doctor Actions
  addDoctor: (doctor: Omit<Doctor, 'id' | 'totalPrescriptions' | 'createdAt'>) => Promise<Doctor>;
  updateDoctor: (id: string, doctor: Partial<Doctor>) => Promise<void>;
  deleteDoctor: (id: string) => Promise<void>;

  // Transaction / POS Actions
  createTransaction: (data: {
    items: TransactionItem[];
    customerId?: string;
    doctorId?: string;
    paymentMethod: 'Tunai' | 'QRIS' | 'Transfer';
    paymentAmount: number;
    isPrescription: boolean;
    prescriptionMarkupRate?: number;
    prescriptionRacikanFee?: number;
    overrideTotalAmount?: number;
    prescriptionFormulaMode?: string;
    prescriptionFormulaNote?: string;
    prescriptionNote?: string;
    taxType?: 'PPN' | 'NON_PPN';
    ppnRate?: number;
    isPpnIncluded?: boolean;
  }) => Promise<Transaction>;
  cancelTransaction: (transactionId: string, reason: string) => Promise<void>;

  // User & Settings Actions
  addUser: (user: Omit<User, 'id' | 'createdAt'> & { password?: string }) => Promise<{ success: boolean; message: string }>;
  updateUser: (id: string, user: Partial<User>) => Promise<{ success: boolean; message: string }>;
  deleteUser: (id: string) => Promise<{ success: boolean; message: string }>;
  updateSettings: (newSettings: Partial<PharmacySettings>) => Promise<void>;

  // Computed Alert Counters
  lowStockCount: number;
  expiredCount: number;
  expiring30Count: number;
  expiring60Count: number;
  expiring90Count: number;
  expiring120Count: number;
  expiring180Count: number;

  // Last completed transaction for receipt modal
  lastTransaction: Transaction | null;
  setLastTransaction: (trx: Transaction | null) => void;
  isReceiptModalOpen: boolean;
  setIsReceiptModalOpen: (open: boolean) => void;

  // Async init state
  isLoading: boolean;
  apiError: string | null;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

// Ensure old sample data in localStorage is wiped once for clean testing
if (typeof window !== 'undefined' && localStorage.getItem('apotek_clean_init_v7') !== 'true') {
  localStorage.removeItem('apotek_medicines');
  localStorage.removeItem('apotek_customers');
  localStorage.removeItem('apotek_doctors');
  localStorage.removeItem('apotek_transactions');
  localStorage.removeItem('apotek_stock_history');
  localStorage.removeItem('apotek_cash_flows');
  localStorage.removeItem('apotek_settings');
  localStorage.setItem('apotek_clean_init_v7', 'true');
}

export const AppProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');

  const [users, setUsers] = useState<User[]>(initialUsers);

  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);

  const [settings, setSettings] = useState<PharmacySettings>(initialSettings);

  const [medicines, setMedicinesState] = useState<Medicine[]>([]);
  const setMedicines = (next: React.SetStateAction<Medicine[]>) => {
    setMedicinesState(current => {
      const incoming = typeof next === 'function' ? next(current) : next;
      const previous = new Map<string, Medicine>();
      current.forEach(medicine => previous.set(medicine.id, medicine));
      return sortByUpdatedAt(incoming.map(medicine => {
        const old = previous.get(medicine.id);
        return old && Number(old.revision ?? 0) > Number(medicine.revision ?? 0) ? old : medicine;
      }));
    });
  };

  const [customers, setCustomers] = useState<Customer[]>([]);

  const [doctors, setDoctors] = useState<Doctor[]>([]);

  const [cashFlows, setCashFlows] = useState<CashFlow[]>([]);


  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [apiError, setApiError] = useState<string | null>(null);

  const [lastTransaction, setLastTransaction] = useState<Transaction | null>(null);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState<boolean>(false);

  const applyInventoryResult = (
    result: { movements?: Array<{ medicineId: string; newStock: number; revision?: number; expiredDate?: string }> },
    masterPatches: Map<string, Partial<Medicine>> = new Map(),
  ) => {
    const movements = result.movements ?? [];
    if (movements.length) {
      setMedicines(prev => {
        const changes = new Map(movements.map(movement => [movement.medicineId, movement]));
        return prev.map(medicine => {
          const movement = changes.get(medicine.id);
          if (!movement || Number(medicine.revision ?? 0) > Number(movement.revision ?? Number.MAX_SAFE_INTEGER)) return medicine;
          return {
            ...medicine,
            ...masterPatches.get(medicine.id),
            ...(movement.expiredDate === undefined ? {} : { expiredDate: movement.expiredDate }),
            stock: movement.newStock,
            revision: movement.revision ?? medicine.revision,
          };
        });
      });
    }
  };

  const loadAuthenticatedData = async () => {
    await resumePendingInventoryOperations();
    const data = await initializeApp();
    setMedicines(data.medicines);
    setCustomers(data.customers);
    setDoctors(data.doctors);
    setUsers(data.users);
    setCashFlows(data.cashFlows);
    setSettings(data.settings.name ? data.settings : initialSettings);
  };

  useEffect(() => {
    async function init() {
      try {
        const status = await getAuthStatus();
        setNeedsBootstrap(status.needsBootstrap);
        if (sessionStorage.getItem('apotek_auth_token')) {
          const session = await getCurrentUser();
          setCurrentUser(session.user);
          await loadAuthenticatedData();
        }
      } catch (err: unknown) {
        clearAuthSession();
        setCurrentUser(null);
        const status = err as { status?: number };
        if (status.status !== 401) setApiError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsLoading(false);
      }
    }
    init();
  }, []);


  // Computed Notification Counts
  const lowStockCount = medicines.filter(m => m.stock <= m.minStock && m.isActive).length;
  
  const expiredCount = medicines.filter(m => {
    const days = getDaysUntilExpired(m.expiredDate);
    return days < 0 && m.isActive;
  }).length;

  const expiring30Count = medicines.filter(m => {
    const days = getDaysUntilExpired(m.expiredDate);
    return days >= 0 && days <= 30 && m.isActive;
  }).length;

  const expiring60Count = medicines.filter(m => {
    const days = getDaysUntilExpired(m.expiredDate);
    return days > 30 && days <= 60 && m.isActive;
  }).length;

  const expiring90Count = medicines.filter(m => {
    const days = getDaysUntilExpired(m.expiredDate);
    return days > 60 && days <= 90 && m.isActive;
  }).length;

  const expiring120Count = medicines.filter(m => {
    const days = getDaysUntilExpired(m.expiredDate);
    return days > 90 && days <= 120 && m.isActive;
  }).length;

  const expiring180Count = medicines.filter(m => {
    const days = getDaysUntilExpired(m.expiredDate);
    return days > 120 && days <= 180 && m.isActive;
  }).length;

  // Medicine Actions
  const addMedicine = async (medData: Omit<Medicine, 'id'>): Promise<Medicine> => {
    const created = await apiAddMedicine(medData);
    setMedicines(prev => [created, ...prev]);
    applyInventoryResult(created as Medicine & { movements?: Array<{ medicineId: string; newStock: number; revision?: number }> });
    return created;
  };

  const updateMedicine = async (
    id: string,
    updatedFields: Partial<Medicine>,
    stockMutationNote?: string
  ): Promise<void> => {
    const target = medicines.find(m => m.id === id);
    if (!target) throw new Error('Barang tidak ditemukan');
    const { stock, ...masterFields } = updatedFields;
    const updatePayload = {
      ...masterFields,
      revision: target.revision ?? 1,
      ...(stock === undefined || Number(stock) === target.stock ? {} : {
        stockAdjustment: {
          newStock: Number(stock),
          note: stockMutationNote?.trim() || `Koreksi stok (${target.stock} → ${stock})`,
        },
      }),
    };
    const updated = await apiUpdateMedicine(id, updatePayload as Partial<Medicine>);
    setMedicines(prev => prev.map(m => (m.id === id ? updated : m)));
    applyInventoryResult(updated as Medicine & { movements?: Array<{ medicineId: string; newStock: number; revision?: number }> });
  };

  // The lightweight catalog is enough to reflect soft deletion in the master list.
  const deleteMedicine = async (id: string): Promise<void> => {
    await apiDeleteMedicine(id);
    setMedicines(prev => prev.map(medicine => medicine.id === id ? { ...medicine, isActive: false } : medicine));
  };

  const restoreMedicine = async (id: string): Promise<void> => {
    const target = medicines.find(m => m.id === id);
    if (!target) throw new Error('Barang tidak ditemukan');
    const updated = await apiUpdateMedicine(id, { isActive: true, revision: target.revision ?? 1 });
    setMedicines(prev => prev.map(m => m.id === id ? updated : m));
  };

  const syncCustomerPrices = async (): Promise<CustomerPriceSyncSummary> => {
    return apiSyncCustomerPrices();
  };

  // Stock Actions
  const addStock = async (
    medicineId: string,
    amount: number,
    note: string,
    details?: {
      taxType?: 'PPN' | 'NON_PPN';
      purchasePrice?: number;
      bhpAmount?: number;
      sellingPrice?: number;
      ppnAmount?: number;
      marginPct?: number;
      noBatch?: string;
      expiredDate?: string;
      inputUnitId?: string;
      inputUnit?: string;
      inputQty?: number;
      inputMultiplier?: number;
      updateMedicineMaster?: boolean;
      masterPatch?: Partial<Medicine>;
      supplier?: string;
      invoiceNo?: string;
    }
  ): Promise<void> => {
    const target = medicines.find(m => m.id === medicineId);
    if (!target) throw new Error('Barang tidak ditemukan');
    const purchase = details?.purchasePrice === undefined ? target.purchasePrice ?? 0 : details.purchasePrice * (details.inputMultiplier || 1);
    const sell = details?.sellingPrice ?? target.price;
    const allowMasterUpdate = details?.updateMedicineMaster && currentUser?.role === 'admin';
    const masterPatch: Partial<Medicine> = allowMasterUpdate ? {
      purchasePrice: purchase, bhpAmount: details.bhpAmount ?? target.bhpAmount,
      marginPct: details.marginPct ?? target.marginPct, price: sell,
      noBatch: details.noBatch ?? target.noBatch,
    } : {};
    if (allowMasterUpdate && details?.masterPatch) Object.assign(masterPatch, details.masterPatch);
    if (allowMasterUpdate && details.taxType && !details.masterPatch) {
      const ppn = details.taxType === 'PPN';
      Object.assign(masterPatch, {
        isPpnIncluded: ppn, ppnRate: ppn ? 11 : 0,
        purchasePriceIncPpn: ppn ? purchase : Math.round(purchase * 1.11),
        purchasePriceNonPpn: ppn ? Math.round(purchase / 1.11) : purchase,
        priceIncPpn: ppn ? sell : Math.round(sell * 1.11),
        priceNonPpn: ppn ? Math.round(sell / 1.11) : sell,
      });
    }
    const result = await receiveInventory([{
      medicineId, amount, note: note || 'Stok masuk manual', taxType: details?.taxType,
      purchasePrice: details?.purchasePrice, sellingPrice: details?.sellingPrice, ppnAmount: details?.ppnAmount,
      marginPct: details?.marginPct, bhpAmount: details?.bhpAmount, noBatch: details?.noBatch,
      expiredDate: details?.expiredDate,
      inputUnitId: details?.inputUnitId, inputQty: details?.inputQty, inputMultiplier: details?.inputMultiplier,
      ...(Object.keys(masterPatch).length ? { masterPatch, expectedRevision: target.revision ?? 1 } : {}),
    }], `receipt:${medicineId}`, details?.supplier || details?.invoiceNo ? { supplier: details.supplier || '', invoiceNo: details.invoiceNo || '' } : undefined);
    const masterPatches = new Map<string, Partial<Medicine>>();
    if (Object.keys(masterPatch).length) masterPatches.set(medicineId, masterPatch);
    applyInventoryResult(result, masterPatches);
  };

  const adjustStock = async (medicineId: string, newStock: number, note: string, noBatch?: string): Promise<void> => {
    const target = medicines.find(m => m.id === medicineId);
    if (!target) throw new Error('Barang tidak ditemukan');
    const result = await adjustInventory([{ medicineId, newStock, expectedRevision: target.revision ?? 1, note, noBatch }], `adjustment:${medicineId}`);
    applyInventoryResult(result);
  };

  const bulkAdjustStock = async (adjustments: { medicineId: string; newStock: number; note: string; noBatch?: string; expectedRevision?: number }[]): Promise<void> => {
    if (adjustments.length === 0) return;
    const payload = adjustments.map(adjustment => {
      const medicine = medicines.find(item => item.id === adjustment.medicineId);
      if (!medicine) throw new Error(`Barang ${adjustment.medicineId} tidak ditemukan`);
      return { ...adjustment, expectedRevision: adjustment.expectedRevision ?? medicine.revision ?? 1 };
    });
    const result = await adjustInventory(payload, 'adjustment-bulk');
    applyInventoryResult(result);
  };

  const bulkAddStock = async (
    items: {
      medicineId: string;
      amount: number;
      note: string;
      taxType?: 'PPN' | 'NON_PPN';
      purchasePrice?: number;
      bhpAmount?: number;
      sellingPrice?: number;
      ppnAmount?: number;
      marginPct?: number;
      noBatch?: string;
      updateMedicineMaster?: boolean;
      supplier?: string;
      invoiceNo?: string;
    }[],
    reference?: { supplier: string; invoiceNo: string }
  ): Promise<void> => {
    if (items.length === 0) return;
    const payload = items.map(item => {
      const target = medicines.find(medicine => medicine.id === item.medicineId);
      if (!target) throw new Error(`Barang ${item.medicineId} tidak ditemukan`);
      const masterPatch: Partial<Medicine> = {};
      if (item.updateMedicineMaster && currentUser?.role === 'admin') {
        const purchase = item.purchasePrice ?? target.purchasePrice ?? 0;
        const sell = item.sellingPrice ?? target.price;
        Object.assign(masterPatch, { purchasePrice: purchase, bhpAmount: item.bhpAmount ?? target.bhpAmount, marginPct: item.marginPct ?? target.marginPct, price: sell, noBatch: item.noBatch ?? target.noBatch });
        if (item.taxType) {
          const ppn = item.taxType === 'PPN';
          Object.assign(masterPatch, { isPpnIncluded: ppn, ppnRate: ppn ? 11 : 0, purchasePriceIncPpn: ppn ? purchase : Math.round(purchase * 1.11), purchasePriceNonPpn: ppn ? Math.round(purchase / 1.11) : purchase, priceIncPpn: ppn ? sell : Math.round(sell * 1.11), priceNonPpn: ppn ? Math.round(sell / 1.11) : sell });
        }
      }
      return { ...item, ...(Object.keys(masterPatch).length ? { masterPatch, expectedRevision: target.revision ?? 1 } : {}) };
    });
    const receiptReference = reference ?? (items[0]?.supplier || items[0]?.invoiceNo ? { supplier: items[0].supplier || '', invoiceNo: items[0].invoiceNo || '' } : undefined);
    const result = await receiveInventory(payload, 'receipt-bulk', receiptReference);
    const masterPatches = new Map<string, Partial<Medicine>>();
    payload.forEach(item => { if (item.masterPatch) masterPatches.set(item.medicineId, item.masterPatch); });
    applyInventoryResult(result, masterPatches);
  };

  // Customer Actions
  const addCustomer = async (data: Omit<Customer, 'id' | 'memberNo' | 'totalSpent' | 'totalTransactions' | 'createdAt'>): Promise<Customer> => {
    const memberCount = customers.length + 1;
    const memberNo = `MBR-${String(memberCount).padStart(3, '0')}`;
    const created = await apiAddCustomer({ ...data, memberNo, totalSpent: 0, totalTransactions: 0, createdAt: getWIBDateString() });
    setCustomers(prev => [created, ...prev]);
    return created;
  };

  const updateCustomer = async (id: string, data: Partial<Customer>): Promise<void> => {
    const updated = await apiUpdateCustomer(id, data);
    setCustomers(prev => prev.map(c => c.id === id ? updated : c));
  };

  const deleteCustomer = async (id: string): Promise<void> => {
    await apiDeleteCustomer(id);
    setCustomers(prev => prev.filter(c => c.id !== id));
  };

  // Doctor Actions
  const addDoctor = async (data: Omit<Doctor, 'id' | 'totalPrescriptions' | 'createdAt'>): Promise<Doctor> => {
    const created = await apiAddDoctor({ ...data, totalPrescriptions: 0, createdAt: getWIBDateString() });
    setDoctors(prev => [created, ...prev]);
    return created;
  };

  const updateDoctor = async (id: string, data: Partial<Doctor>): Promise<void> => {
    const updated = await apiUpdateDoctor(id, data);
    setDoctors(prev => prev.map(d => d.id === id ? updated : d));
  };

  const deleteDoctor = async (id: string): Promise<void> => {
    await apiDeleteDoctor(id);
    setDoctors(prev => prev.filter(d => d.id !== id));
  };

  // Transaction / POS Execution
  const createTransaction = async ({
    items,
    customerId,
    doctorId,
    paymentMethod,
    paymentAmount,
    isPrescription,
    prescriptionMarkupRate,
    prescriptionRacikanFee,
    overrideTotalAmount,
    prescriptionFormulaMode,
    prescriptionFormulaNote,
    prescriptionNote,
    taxType = 'PPN',
    ppnRate,
    isPpnIncluded = true,
  }: {
    items: TransactionItem[];
    customerId?: string;
    doctorId?: string;
    paymentMethod: 'Tunai' | 'QRIS' | 'Transfer';
    paymentAmount: number;
    isPrescription: boolean;
    prescriptionMarkupRate?: number;
    prescriptionRacikanFee?: number;
    overrideTotalAmount?: number;
    prescriptionFormulaMode?: string;
    prescriptionFormulaNote?: string;
    prescriptionNote?: string;
    taxType?: 'PPN' | 'NON_PPN';
    ppnRate?: number;
    isPpnIncluded?: boolean;
  }): Promise<Transaction> => {
    const rawTotalAmount = items.reduce((sum, item) => sum + item.subtotal, 0);

    let finalMarkupRate = 0;
    let finalRacikanFee = 0;
    let finalMarkupAmount = 0;

    if (isPrescription) {
      finalMarkupRate = prescriptionMarkupRate ?? (settings.defaultPrescriptionMarkup || 20);
      finalRacikanFee = prescriptionRacikanFee ?? (settings.defaultRacikanFee || 0);
      finalMarkupAmount = Math.round((rawTotalAmount * finalMarkupRate) / 100);
    }

    const calculatedBase = isPrescription 
      ? rawTotalAmount + finalMarkupAmount + finalRacikanFee 
      : rawTotalAmount;

    let baseTotal = overrideTotalAmount !== undefined ? overrideTotalAmount : calculatedBase;

    // Calculate Tax (PPN & DPP) considering item-level PPN status
    const effectivePpnRate = taxType === 'PPN' ? (ppnRate ?? (settings.defaultPpnRate || 11)) : 0;
    let finalTotalAmount = baseTotal;
    let dppAmount = baseTotal;
    let ppnAmount = 0;

    if (taxType === 'PPN' && effectivePpnRate > 0) {
      const ppnItemsSubtotal = items
        .filter(i => i.isPpn !== false)
        .reduce((sum, i) => sum + i.subtotal, 0);

      const ppnRatio = rawTotalAmount > 0 ? ppnItemsSubtotal / rawTotalAmount : 0;
      const effectivePpnItemsBase = Math.round(baseTotal * ppnRatio);
      const effectiveNonPpnItemsBase = baseTotal - effectivePpnItemsBase;

      if (isPpnIncluded) {
        // Harga POS sudah termasuk PPN (Include)
        const dppPpnPart = Math.round(effectivePpnItemsBase / (1 + effectivePpnRate / 100));
        ppnAmount = effectivePpnItemsBase - dppPpnPart;
        dppAmount = dppPpnPart + effectiveNonPpnItemsBase;
        finalTotalAmount = baseTotal;
      } else {
        // PPN ditambahkan di atas subtotal (Exclude)
        ppnAmount = Math.round((effectivePpnItemsBase * effectivePpnRate) / 100);
        dppAmount = baseTotal;
        finalTotalAmount = dppAmount + ppnAmount;
      }
    } else {
      dppAmount = baseTotal;
      ppnAmount = 0;
      finalTotalAmount = baseTotal;
    }

    const finalTaxType: 'PPN' | 'NON_PPN' = taxType === 'PPN' && effectivePpnRate > 0 && ppnAmount > 0 ? 'PPN' : 'NON_PPN';

    const changeAmount = Math.max(0, paymentAmount - finalTotalAmount);

    let customerObj: Customer | undefined;
    if (customerId) {
      customerObj = customers.find(c => c.id === customerId);
    }

    let doctorObj: Doctor | undefined;

    if (doctorId && isPrescription) {
      doctorObj = doctors.find(d => d.id === doctorId);
    }

    // Calculate breakdown of HPP & Omset for Obat vs Non-Obat
    let obatTotalAmount = 0;
    let nonObatTotalAmount = 0;
    let obatCostAmount = 0;
    let nonObatCostAmount = 0;

    items.forEach(item => {
      const med = medicines.find(m => m.id === item.medicineId);
      const itType = item.itemType || med?.itemType || 'obat';
      const totalItemCost = transactionItemCost(item, med);

      if (itType === 'non_obat') {
        nonObatTotalAmount += item.subtotal;
        nonObatCostAmount += totalItemCost;
      } else {
        obatTotalAmount += item.subtotal;
        obatCostAmount += totalItemCost;
      }
    });

    const costAmount = obatCostAmount + nonObatCostAmount;

    const newTransaction: Transaction = {
      id: '',
      trxNo: '',
      date: '',
      customerId: customerObj?.id,
      customerName: customerObj?.name,
      customerMemberNo: customerObj?.memberNo,
      doctorId: doctorObj?.id,
      doctorName: doctorObj?.name,
      prescriptionMarkupRate: finalMarkupRate,
      prescriptionMarkupAmount: finalMarkupAmount,
      prescriptionRacikanFee: finalRacikanFee,
      costAmount,
      obatTotalAmount,
      nonObatTotalAmount,
      obatCostAmount,
      nonObatCostAmount,
      cashierName: '',
      cashierUsername: '',
      items: items.map(item => ({
        ...item,
        isPpn: finalTaxType === 'PPN' ? (item.isPpn !== false) : false,
        ppnRate: finalTaxType === 'PPN' ? (item.ppnRate || effectivePpnRate) : 0,
      })),
      totalAmount: finalTotalAmount,
      paymentMethod,
      paymentAmount,
      changeAmount,
      status: 'Selesai',
      isPrescription,
      prescriptionFormulaMode,
      prescriptionFormulaNote,
      prescriptionNote,
      taxType: finalTaxType,
      ppnRate: finalTaxType === 'PPN' ? effectivePpnRate : 0,
      dppAmount,
      ppnAmount,
      isPpnIncluded,
    };

    // Delegate to server: atomic stock deduction + stock_history + customer/doctor metrics
    const { id: _omit, ...transactionPayload } = newTransaction;
    const saved = await apiCreateTransaction(transactionPayload as Omit<Transaction, 'id'>);
    applyInventoryResult(saved as Transaction & { movements?: Array<{ medicineId: string; newStock: number; revision?: number }> });
    setLastTransaction(saved);

    return saved;
  };

  // Cancel Transaction (Admin Only)
  const cancelTransaction = async (transactionId: string, reason: string): Promise<void> => {
    const updated = await apiCancelTransaction(transactionId, {
      cancel_reason: reason,
      cancelled_by: currentUser?.name || 'Admin',
    });
    applyInventoryResult(updated as Transaction & { movements?: Array<{ medicineId: string; newStock: number; revision?: number }> });
  };

  // Auth & Session Logic
  const login = async (usernameInput: string, passwordInput: string) => {
    try {
      setIsLoading(true);
      const session = await loginUser(usernameInput.trim(), passwordInput);
      setAuthSession(session.token, session.user);
      setCurrentUser(session.user);
      await loadAuthenticatedData();
      setApiError(null);
      setNeedsBootstrap(false);
      return { success: true, message: `Selamat datang, ${session.user.name}!`, user: session.user };
    } catch (error) {
      clearAuthSession();
      setCurrentUser(null);
      return { success: false, message: error instanceof Error ? error.message : String(error) };
    } finally { setIsLoading(false); }
  };

  const bootstrapAdmin = async (name: string, username: string, password: string) => {
    try {
      setIsLoading(true);
      const session = await apiBootstrapAdmin(name.trim(), username.trim(), password);
      setAuthSession(session.token, session.user);
      setCurrentUser(session.user);
      await loadAuthenticatedData();
      setNeedsBootstrap(false);
      setApiError(null);
      return { success: true, message: `Admin ${session.user.name} berhasil dibuat.`, user: session.user };
    } catch (error) {
      clearAuthSession();
      setCurrentUser(null);
      return { success: false, message: error instanceof Error ? error.message : String(error) };
    } finally { setIsLoading(false); }
  };

  const logout = () => {
    void logoutUser().catch(() => undefined);
    clearAuthSession();
    setCurrentUser(null);
    setMedicines([]); setCustomers([]); setDoctors([]); setCashFlows([]); setUsers([]);
  };

  const updateProfile = async ({
    name,
    username,
    phone,
    currentPassword,
    newPassword,
  }: {
    name: string;
    username: string;
    phone?: string;
    currentPassword?: string;
    newPassword?: string;
  }): Promise<{ success: boolean; message: string }> => {
    if (!currentUser) return { success: false, message: 'Tidak ada sesi login aktif.' };

    const cleanUsername = username.trim();
    if (!cleanUsername || !name.trim()) {
      return { success: false, message: 'Nama dan Username wajib diisi.' };
    }

    if (newPassword && newPassword.trim().length > 0) {
      const val = validatePasswordStrength(newPassword);
      if (!val.isValid) {
        return {
          success: false,
          message: `Password baru tidak memenuhi standar keamanan: ${val.errors.join(' ')}`,
        };
      }
    }
    try {
      const updatedUser = await updateProfileApi({ name: name.trim(), username: cleanUsername, phone: phone?.trim(), currentPassword, newPassword });
      setUsers(prev => prev.map(user => user.id === currentUser.id ? updatedUser : user));
      setCurrentUser(updatedUser);
      sessionStorage.setItem('apotek_active_user', JSON.stringify(updatedUser));
      return { success: true, message: 'Profil dan kredensial Anda berhasil diperbarui.' };
    } catch (error) { return { success: false, message: error instanceof Error ? error.message : String(error) }; }
  };

  // CashFlow & User Management
  const addCashFlow = async (cashFlow: Omit<CashFlow, 'id' | 'date' | 'recordedBy'>): Promise<void> => {
    const created = await apiAddCashFlow({ ...cashFlow, date: getWIBDateTimeString(), recordedBy: currentUser?.name || 'Sistem' });
    setCashFlows(prev => [created, ...prev]);
  };

  const deleteCashFlow = async (id: string): Promise<void> => {
    await apiDeleteCashFlow(id);
    setCashFlows(prev => prev.filter(cf => cf.id !== id));
  };

  const addUser = async (userData: Omit<User, 'id' | 'createdAt'> & { password?: string }): Promise<{ success: boolean; message: string }> => {
    try {
      const created = await apiAddUser({ ...userData, createdAt: getWIBDateString(), isSuperAdmin: false });
      setUsers(prev => [...prev, created]);
      return { success: true, message: 'User baru berhasil ditambahkan.' };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, message: msg };
    }
  };

  const updateUser = async (id: string, data: Partial<User>): Promise<{ success: boolean; message: string }> => {
    try {
      const updated = await apiUpdateUser(id, data);
      setUsers(prev => prev.map(u => u.id === id ? updated : u));
      if (currentUser?.id === id) {
        setCurrentUser(updated);
        sessionStorage.setItem('apotek_active_user', JSON.stringify(updated));
      }
      return { success: true, message: 'Data user berhasil diperbarui.' };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, message: msg };
    }
  };

  const deleteUser = async (id: string): Promise<{ success: boolean; message: string }> => {
    if (currentUser && id === currentUser.id) {
      return { success: false, message: 'Anda tidak dapat menghapus akun Anda sendiri yang sedang aktif.' };
    }
    try {
      await apiDeleteUser(id);
      setUsers(prev => prev.filter(u => u.id !== id));
      return { success: true, message: 'User berhasil dihapus.' };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, message: msg };
    }
  };

  // Settings Management
  const updateSettings = async (newSettings: Partial<PharmacySettings>): Promise<void> => {
    const updated = await apiUpdateSettings(newSettings);
    setSettings(updated);
  };

  return (
    <AppContext.Provider
      value={{
        activeTab,
        setActiveTab,
        currentUser,
        setCurrentUser,
        users,

        login,
        bootstrapAdmin,
        needsBootstrap,
        logout,
        updateProfile,
        medicines,
        customers,
        doctors,
        settings,
        cashFlows,

        addCashFlow,
        deleteCashFlow,

        addMedicine,
        updateMedicine,
        deleteMedicine,
        restoreMedicine,

        syncCustomerPrices,

        addStock,
        adjustStock,
        bulkAdjustStock,
        bulkAddStock,

        addCustomer,
        updateCustomer,
        deleteCustomer,

        addDoctor,
        updateDoctor,
        deleteDoctor,

        createTransaction,
        cancelTransaction,

        addUser,
        updateUser,
        deleteUser,
        updateSettings,

        lowStockCount,
        expiredCount,
        expiring30Count,
        expiring60Count,
        expiring90Count,
        expiring120Count,
        expiring180Count,

        lastTransaction,
        setLastTransaction,
        isReceiptModalOpen,
        setIsReceiptModalOpen,

        isLoading,
        apiError,
      }}
    >
      {isLoading ? (
        <div className="flex items-center justify-center h-screen text-xl">Loading...</div>
      ) : apiError ? (
        <div className="flex flex-col items-center justify-center h-screen gap-4 p-8 text-center">
          <h1 className="text-2xl font-bold text-red-600">Koneksi Server Gagal</h1>
          <p className="text-gray-700">{apiError}</p>
          <p className="text-gray-500 text-sm">Jalankan server dengan perintah: <code className="bg-gray-100 px-2 py-1 rounded">npm run dev:server</code></p>
        </div>
      ) : (
        children
      )}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};

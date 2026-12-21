import React, { useState, useMemo, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import logoImg from '../assets/logo.png';
import { ReportExportActions } from '../components/ReportExportActions';
import { InlineNotice } from '../components/InlineNotice';
import { formatRupiah, formatDateTime, formatDate, formatTransactionCustomer, getWIBDateString, formatStockDisplay } from '../utils/formatters';
import {
  WalletCards,
  TrendingUp,
  TrendingDown,
  FileText,
  Plus,
  Trash2,
  Calendar,
  X,
  List,
  Search,
  Filter,
  Scale,
  Building2,
  Coins,
  Eye,
  BarChart3,
  ChevronRight,
  PieChart,
  Info,
  Percent,
  Receipt,
  Tag,
  ShoppingBag,
  ArrowUpRight,
  ArrowDownRight,
  ChevronDown
} from 'lucide-react';
import type { CashFlow, CashFlowType, Transaction } from '../types';
import { getPrimaryUnit, medicineBaseUnitName, transactionItemBaseDisplayLabel, transactionItemBaseQuantity, transactionItemCost, transactionItemDisplayLabel, transactionItemPackageLabel, transactionItemPriceTypeLabel, transactionItemSalePrice } from '../utils/unitConversion';
import { buildAuditExportModel, financePeriodRange, loadAuditFilterState, updateAuditFilterState, type AuditBookDateRange, type AuditExportScope } from '../utils/reportExport';
import { downloadAuditPdf } from '../utils/reportPdf';
import { getCashFlowPage, getFinanceSummary, getReportDataSnapshot, getTransactionPage, type CashFlowPage, type FinanceSummary, type TransactionPage } from '../services/api';

const PaginationControls = ({ currentPage, totalPages, onPageChange, totalItems, itemsPerPage }: { currentPage: number, totalPages: number, onPageChange: (p: number) => void, totalItems: number, itemsPerPage: number }) => {
  if (totalPages <= 1) return null;
  return (
    <div className="flex items-center justify-between px-4 py-3 bg-white border-t border-slate-100 rounded-b-xl">
      <span className="text-xs text-slate-500 font-medium">
        Menampilkan {((currentPage - 1) * itemsPerPage) + 1} - {Math.min(currentPage * itemsPerPage, totalItems)} dari {totalItems} riwayat
      </span>
      <div className="flex items-center gap-1">
        <button 
          onClick={() => onPageChange(Math.max(1, currentPage - 1))}
          disabled={currentPage === 1}
          className="px-3 py-1.5 text-xs font-semibold text-slate-600 bg-slate-50 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors border border-slate-200/60 shadow-2xs"
        >
          Sebelumnya
        </button>
        <button 
          onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
          disabled={currentPage === totalPages}
          className="px-3 py-1.5 text-xs font-semibold text-slate-600 bg-slate-50 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors border border-slate-200/60 shadow-2xs"
        >
          Selanjutnya
        </button>
      </div>
    </div>
  );
};

export const FinancesView: React.FC = () => {
  const {
    medicines,
    customers,
    doctors,
    addCashFlow,
    deleteCashFlow,
    settings,
    updateSettings,
    currentUser,
  } = useApp();

  const medicineLookups = useMemo(() => {
    const byId = new Map(medicines.map(medicine => [medicine.id, medicine]));
    const byName = new Map<string, (typeof medicines)[number]>();
    medicines.forEach(medicine => { if (!byName.has(medicine.name)) byName.set(medicine.name, medicine); });
    return { byId, byName };
  }, [medicines]);
  const findMedicine = (item: { medicineId?: string; medicineName?: string }) =>
    (item.medicineId ? medicineLookups.byId.get(item.medicineId) : undefined) ??
    (item.medicineName ? medicineLookups.byName.get(item.medicineName) : undefined);

  const savedAuditFilters = loadAuditFilterState();
  const financeToday = getWIBDateString();
  const financeFirstDay = `${financeToday.slice(0, 8)}01`;

  const [activeTab, setActiveTab] = useState<'neraca' | 'laporan' | 'aruskas'>(savedAuditFilters.finances.activeTab);
  const [deletingCashFlowId, setDeletingCashFlowId] = useState<string | null>(null);
  const [isDeletingCashFlow, setIsDeletingCashFlow] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Balance Sheet Detail Modal State
  const [selectedBalanceDetail, setSelectedBalanceDetail] = useState<'kas' | 'persediaan' | 'modal' | 'laba' | null>(null);
  const [isEditingInitialCapital, setIsEditingInitialCapital] = useState(false);
  const [initialCapitalInput, setInitialCapitalInput] = useState(String(settings.initialCapital ?? 50000000));

  // Date filter for reports
  const [reportPeriod, setReportPeriod] = useState<'semua' | 'hari_ini' | 'kemarin' | 'bulan_ini' | 'bulan_lalu' | 'tahun_ini' | 'kustom'>(savedAuditFilters.finances.reportPeriod as 'semua' | 'hari_ini' | 'kemarin' | 'bulan_ini' | 'bulan_lalu' | 'tahun_ini' | 'kustom');
  const [customStartDate, setCustomStartDate] = useState<string>(savedAuditFilters.finances.customStartDate || financeFirstDay);
  const [customEndDate, setCustomEndDate] = useState<string>(savedAuditFilters.finances.customEndDate || financeToday);

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [reportCashFlows, setReportCashFlows] = useState<CashFlow[]>([]);
  const [financeSummary, setFinanceSummary] = useState<FinanceSummary | null>(null);
  const [periodDataLoading, setPeriodDataLoading] = useState(false);
  const [financeDataError, setFinanceDataError] = useState<string | null>(null);
  const [cashFlowRefresh, setCashFlowRefresh] = useState(0);
  const [arusKasPageData, setArusKasPageData] = useState<CashFlowPage | null>(null);
  const [cashFlowModalPageData, setCashFlowModalPageData] = useState<CashFlowPage | null>(null);
  const [capitalFlowPageData, setCapitalFlowPageData] = useState<CashFlowPage | null>(null);
  const [cashPosPageData, setCashPosPageData] = useState<TransactionPage | null>(null);
  const [cashFlowPageError, setCashFlowPageError] = useState<string | null>(null);
  const [reportRefresh, setReportRefresh] = useState(0);

  const transactionLabels = useMemo(
    () => new Map(transactions.map(transaction => [transaction.id, transaction.trxNo || transaction.id])),
    [transactions]
  );
  const displayTransactionText = (text: string) => {
    let displayed = text;
    transactionLabels.forEach((label, id) => {
      displayed = displayed.split(id).join(label);
    });
    return displayed;
  };
  const uniqueLabels = (values: string[]) => Array.from(new Set(values.filter(Boolean)));
  const getTransactionPriceTypeLabels = (transaction: Transaction) => uniqueLabels(
    transaction.items.map(item => transactionItemPriceTypeLabel(
      item,
      findMedicine(item),
    )),
  );

  const reportPeriodRange = useMemo(
    () => financePeriodRange({ ...savedAuditFilters.finances, reportPeriod, customStartDate, customEndDate }) ?? ['0001-01-01', financeToday],
    [reportPeriod, customStartDate, customEndDate, financeToday],
  );

  useEffect(() => {
    let active = true;
    getFinanceSummary().then(summary => { if (active) setFinanceSummary(summary); })
      .catch(error => { if (active) setFinanceDataError(error instanceof Error ? error.message : String(error)); });
    return () => { active = false; };
  }, [currentUser?.id, cashFlowRefresh]);

  useEffect(() => {
    let active = true;
    setPeriodDataLoading(true);
    setFinanceDataError(null);
    setTransactions([]);
    setReportCashFlows([]);
    Promise.all([getReportDataSnapshot(reportPeriodRange[0], reportPeriodRange[1], false)])
      .then(([snapshot]) => {
        if (!active) return;
        setTransactions(snapshot.transactions);
        setReportCashFlows(snapshot.cashFlows);
      })
      .catch(error => { if (active) setFinanceDataError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (active) setPeriodDataLoading(false); });
    return () => { active = false; };
  }, [reportPeriodRange[0], reportPeriodRange[1], currentUser?.id, reportRefresh]);

  // Laba Rugi Detail Modal & Print Modal State
  const [selectedIncomeDetail, setSelectedIncomeDetail] = useState<'penjualan' | 'hpp' | 'beban' | 'pemasukan_lain' | 'laba_bersih' | null>(null);
  const [expandedTrxId, setExpandedTrxId] = useState<string | null>(null);

  // Arus Kas form & filters
  const [isCashFlowModalOpen, setIsCashFlowModalOpen] = useState(false);
  const [cashFlowType, setCashFlowType] = useState<CashFlowType>('Pengeluaran');
  const [cashFlowCategory, setCashFlowCategory] = useState('Operasional');
  const [cashFlowAmount, setCashFlowAmount] = useState('');
  const [cashFlowNote, setCashFlowNote] = useState('');
  
  const [cashFlowSearch, setCashFlowSearch] = useState(savedAuditFilters.finances.cashFlowSearch);
  const [cashFlowTypeFilter, setCashFlowTypeFilter] = useState<'Semua' | CashFlowType>(savedAuditFilters.finances.cashFlowTypeFilter as 'Semua' | CashFlowType);
  const [cashFlowDatePreset, setCashFlowDatePreset] = useState<'semua' | 'hari_ini' | '7_hari' | '30_hari' | 'bulan_ini' | 'kustom'>(savedAuditFilters.finances.cashFlowDatePreset as 'semua' | 'hari_ini' | '7_hari' | '30_hari' | 'bulan_ini' | 'kustom');
  const [cashFlowStartDate, setCashFlowStartDate] = useState<string>(savedAuditFilters.finances.cashFlowStartDate || getWIBDateString());
  const [cashFlowEndDate, setCashFlowEndDate] = useState<string>(savedAuditFilters.finances.cashFlowEndDate || getWIBDateString());

  // Pagination States
  const [arusKasPage, setArusKasPage] = useState(1);
  const [modalPage, setModalPage] = useState(1);
  const ITEMS_PER_PAGE = 20;
  
  useEffect(() => {
    setModalPage(1);
  }, [selectedBalanceDetail, selectedIncomeDetail, expandedTrxId]);

  useEffect(() => {
    setArusKasPage(1);
  }, [cashFlowSearch, cashFlowTypeFilter, cashFlowDatePreset, cashFlowStartDate, cashFlowEndDate]);

  useEffect(() => {
    let active = true;
    setCashFlowPageError(null);
    const dates = cashFlowDatePreset === 'semua' ? {} : { from: cashFlowStartDate, to: cashFlowEndDate };
    getCashFlowPage({
      ...dates,
      type: cashFlowTypeFilter === 'Semua' ? 'all' : cashFlowTypeFilter,
      search: cashFlowSearch,
      page: arusKasPage,
      pageSize: ITEMS_PER_PAGE,
    }).then(page => { if (active) setArusKasPageData(page); })
      .catch(error => { if (active) setCashFlowPageError(error instanceof Error ? error.message : String(error)); });
    return () => { active = false; };
  }, [cashFlowDatePreset, cashFlowStartDate, cashFlowEndDate, cashFlowTypeFilter, cashFlowSearch, arusKasPage, cashFlowRefresh, currentUser?.id]);

  useEffect(() => {
    if (!selectedBalanceDetail) return;
    let active = true;
    setCashFlowPageError(null);
    const requests: Promise<unknown>[] = [];
    if (selectedBalanceDetail === 'kas') {
      requests.push(getTransactionPage({ status: 'Selesai', itemType: 'obat', page: modalPage, pageSize: ITEMS_PER_PAGE })
        .then(page => { if (active) setCashPosPageData(page); }));
      requests.push(getCashFlowPage({ page: modalPage, pageSize: ITEMS_PER_PAGE })
        .then(page => { if (active) setCashFlowModalPageData(page); }));
    } else if (selectedBalanceDetail === 'modal') {
      requests.push(getCashFlowPage({ capital: 1, page: modalPage, pageSize: ITEMS_PER_PAGE })
        .then(page => { if (active) setCapitalFlowPageData(page); }));
    }
    Promise.all(requests).catch(error => {
      if (active) setCashFlowPageError(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; };
  }, [selectedBalanceDetail, modalPage, currentUser?.id, cashFlowRefresh]);

  const handleCashFlowPresetChange = (preset: 'semua' | 'hari_ini' | '7_hari' | '30_hari' | 'bulan_ini' | 'kustom') => {
    setCashFlowDatePreset(preset);
    const todayStr = getWIBDateString();

    if (preset === 'hari_ini') {
      setCashFlowStartDate(todayStr);
      setCashFlowEndDate(todayStr);
    } else if (preset === '7_hari') {
      const today = new Date();
      const past = new Date();
      past.setDate(today.getDate() - 6);
      const pastStr = `${past.getFullYear()}-${String(past.getMonth() + 1).padStart(2, '0')}-${String(past.getDate()).padStart(2, '0')}`;
      setCashFlowStartDate(pastStr);
      setCashFlowEndDate(todayStr);
    } else if (preset === '30_hari') {
      const today = new Date();
      const past = new Date();
      past.setDate(today.getDate() - 29);
      const pastStr = `${past.getFullYear()}-${String(past.getMonth() + 1).padStart(2, '0')}-${String(past.getDate()).padStart(2, '0')}`;
      setCashFlowStartDate(pastStr);
      setCashFlowEndDate(todayStr);
    } else if (preset === 'bulan_ini') {
      const today = new Date();
      const firstDayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
      setCashFlowStartDate(firstDayStr);
      setCashFlowEndDate(todayStr);
    }
  };

  // Helper functions for dual-track split calculation (Obat vs Non-Obat)
  const getTrxObatTotal = (t: any) => {
    return (t.items || [])
      .filter((i: any) => {
        const med = findMedicine(i);
        return (i.itemType || med?.itemType || 'obat') !== 'non_obat';
      })
      .reduce((sum: number, i: any) => sum + i.subtotal, 0);
  };

  const getTrxNonObatTotal = (t: any) => {
    return (t.items || [])
      .filter((i: any) => {
        const med = findMedicine(i);
        return (i.itemType || med?.itemType) === 'non_obat';
      })
      .reduce((sum: number, i: any) => sum + i.subtotal, 0);
  };

  const getTrxObatCost = (t: any) => {
    return (t.items || [])
      .filter((i: any) => {
        const med = findMedicine(i);
        return (i.itemType || med?.itemType || 'obat') !== 'non_obat';
      })
      .reduce((sum: number, i: any) => {
        const med = findMedicine(i);
        return sum + transactionItemCost(i, med);
      }, 0);
  };

  const getTrxNonObatCost = (t: any) => {
    return (t.items || [])
      .filter((i: any) => {
        const med = findMedicine(i);
        return (i.itemType || med?.itemType) === 'non_obat';
      })
      .reduce((sum: number, i: any) => {
        const med = findMedicine(i);
        return sum + transactionItemCost(i, med);
      }, 0);
  };

  // --- BALANCE SHEET (NERACA KEUANGAN) COMPUTATION ---
  const balanceSheetData = useMemo(() => {
    // 4. Ekuitas / Modal
    const baseInitialModal = settings.initialCapital ?? 50000000;
    const lifetime = financeSummary?.lifetime;
    const additionalCapital = lifetime?.additional_capital ?? 0;

    const modalDisetor = baseInitialModal + additionalCapital;

    const totalSalesObat = lifetime?.sales_obat ?? 0;
    const totalSalesNonObat = lifetime?.sales_non_obat ?? 0;
    const totalSalesCombined = totalSalesObat + totalSalesNonObat;

    const totalHPPObat = lifetime?.hpp_obat ?? 0;
    const totalHPPNonObat = lifetime?.hpp_non_obat ?? 0;
    const totalHPPCombined = totalHPPObat + totalHPPNonObat;

    // EXCLUDE Non-Obat sales & inventory from main Balance Sheet (Requirement 5)
    const totalSalesNeraca = totalSalesObat;

    const totalExpenses = lifetime?.expenses ?? 0;
    const totalPemasukanLain = lifetime?.income ?? 0;

    // 2. Persediaan Obat (Valuasi Stok Obat Saja)
    const totalValuasiStok = medicines
      .filter(m => (m.itemType || 'obat') === 'obat')
      .reduce((sum, m) => {
        const primary = getPrimaryUnit(m);
        const purchasePerBase = primary?.purchasePricePerBase ?? ((m.purchasePrice || 0) / (m.unitMultiplier || 1));
        return sum + Math.round(m.stock * purchasePerBase);
      }, 0);

    const totalValuasiStokNonObat = medicines
      .filter(m => m.itemType === 'non_obat')
      .reduce((sum, m) => {
        const primary = getPrimaryUnit(m);
        const purchasePerBase = primary?.purchasePricePerBase ?? ((m.purchasePrice || 0) / (m.unitMultiplier || 1));
        return sum + Math.round(m.stock * purchasePerBase);
      }, 0);

    // 1. Kas & Setara Kas murni dari Modal Awal + Penjualan Obat + Pemasukan - Pengeluaran
    const saldoKas = Math.max(0, baseInitialModal + totalSalesNeraca + totalPemasukanLain - totalExpenses);
    const totalAsetLancar = saldoKas + totalValuasiStok;
    const totalAset = totalAsetLancar;

    // Laba Ditahan / Berjalan otomatis menyesuaikan dengan persamaan neraca: Total Aset - Modal Disetor
    const labaDitahan = totalAset - modalDisetor;
    const totalEkuitas = modalDisetor + labaDitahan;

    const isBalanced = Math.abs(totalAset - totalEkuitas) < 1;

    return {
      saldoKas,
      totalValuasiStok,
      totalValuasiStokNonObat,
      totalSalesObat,
      totalSalesNonObat,
      totalSalesCombined,
      totalHPPObat,
      totalHPPNonObat,
      totalHPPCombined,
      totalAsetLancar,
      totalAset,
      modalDisetor,
      labaDitahan,
      totalEkuitas,
      isBalanced
    };
  }, [financeSummary, medicines, settings]);

  // --- REPORT COMPUTATION ---
  const reportData = useMemo(() => {
    const filteredTransactions = transactions.filter(trx => trx.status === 'Selesai');
    const filteredCashFlows = reportCashFlows;

    // Calculate Pendapatan (Penjualan)
    const totalPenjualanObat = filteredTransactions.reduce((sum, trx) => sum + getTrxObatTotal(trx), 0);
    const totalPenjualanNonObat = filteredTransactions.reduce((sum, trx) => sum + getTrxNonObatTotal(trx), 0);

    const totalPenjualan = totalPenjualanObat + totalPenjualanNonObat;
    
    // Calculate HPP
    const totalHPPObat = filteredTransactions.reduce((sum, trx) => sum + getTrxObatCost(trx), 0);
    const totalHPPNonObat = filteredTransactions.reduce((sum, trx) => sum + getTrxNonObatCost(trx), 0);

    const totalHPP = totalHPPObat + totalHPPNonObat;

    const labaKotorObat = totalPenjualanObat - totalHPPObat;
    const labaKotorNonObat = totalPenjualanNonObat - totalHPPNonObat;
    const labaKotor = totalPenjualan - totalHPP;

    // Filter Expenses (Pengeluaran Operasional)
    const expensesList = filteredCashFlows.filter(cf => cf.type === 'Pengeluaran');
    const totalBebanOperasional = expensesList.reduce((sum, cf) => sum + cf.amount, 0);

    // Group expenses by category
    const expensesByCategory: { [cat: string]: number } = {};
    expensesList.forEach(cf => {
      const cat = cf.category || 'Operasional';
      expensesByCategory[cat] = (expensesByCategory[cat] || 0) + cf.amount;
    });

    // Filter Other Income (Pemasukan Non-POS, strictly excluding Suntikan Modal)
    const otherIncomeList = filteredCashFlows.filter(cf => {
      if (cf.type !== 'Pemasukan') return false;
      const isModalCategory = cf.category === 'Suntikan Modal';
      const isModalNote = cf.note.toLowerCase().includes('modal') || cf.note.toLowerCase().includes('suntikan');
      return !isModalCategory && !isModalNote;
    });

    const pemasukanLainnya = otherIncomeList.reduce((sum, cf) => sum + cf.amount, 0);

    // Group other income by category
    const otherIncomeByCategory: { [cat: string]: number } = {};
    otherIncomeList.forEach(cf => {
      const cat = cf.category || 'Pemasukan Lain';
      otherIncomeByCategory[cat] = (otherIncomeByCategory[cat] || 0) + cf.amount;
    });

    // Suntikan Modal in period for informative badge
    const suntikanModalInPeriod = filteredCashFlows
      .filter(cf => cf.type === 'Pemasukan' && (cf.category === 'Suntikan Modal' || cf.note.toLowerCase().includes('modal') || cf.note.toLowerCase().includes('suntikan')))
      .reduce((sum, cf) => sum + cf.amount, 0);

    const labaBersih = labaKotor - totalBebanOperasional + pemasukanLainnya;

    // Financial Ratios
    const grossMarginPct = totalPenjualan > 0 ? (labaKotor / totalPenjualan) * 100 : 0;
    const netMarginPct = totalPenjualan > 0 ? (labaBersih / totalPenjualan) * 100 : 0;
    const hppRatioPct = totalPenjualan > 0 ? (totalHPP / totalPenjualan) * 100 : 0;
    const opexRatioPct = totalPenjualan > 0 ? (totalBebanOperasional / totalPenjualan) * 100 : 0;

    // Medicine Profitability (Top medicines sold in period)
    const medProfitMap: { [packageKey: string]: { id: string; name: string; packageLabel: string; displayLabel: string; baseQuantity: number; baseUnit: string; qty: number; sales: number; hpp: number; profit: number; customerLabels: string[]; priceTypeLabels: string[] } } = {};
    filteredTransactions.forEach(trx => {
      trx.items.forEach(item => {
        const med = findMedicine(item);
        const name = item.medicineName || med?.name || 'Obat';
        const packageLabel = transactionItemPackageLabel(item);
        const itemSales = item.subtotal;
        const itemHPP = transactionItemCost(item, med);
        const itemProfit = itemSales - itemHPP;
        const packageKey = `${item.medicineId}|${packageLabel}|${transactionItemSalePrice(item)}`;

        if (!medProfitMap[packageKey]) {
          medProfitMap[packageKey] = { id: packageKey, name, packageLabel, displayLabel: transactionItemDisplayLabel(item), baseQuantity: 0, baseUnit: medicineBaseUnitName(med), qty: 0, sales: 0, hpp: 0, profit: 0, customerLabels: [], priceTypeLabels: [] };
        }
        medProfitMap[packageKey].qty += item.qty;
        medProfitMap[packageKey].displayLabel = transactionItemDisplayLabel({ ...item, qty: medProfitMap[packageKey].qty });
        medProfitMap[packageKey].baseQuantity += transactionItemBaseQuantity(item);
        medProfitMap[packageKey].sales += itemSales;
        medProfitMap[packageKey].hpp += itemHPP;
        medProfitMap[packageKey].profit += itemProfit;
        medProfitMap[packageKey].customerLabels = uniqueLabels([...medProfitMap[packageKey].customerLabels, formatTransactionCustomer(trx)]);
        medProfitMap[packageKey].priceTypeLabels = uniqueLabels([...medProfitMap[packageKey].priceTypeLabels, transactionItemPriceTypeLabel(item, med)]);
      });
    });

    const medicineProfits = Object.values(medProfitMap).sort((a, b) => b.profit - a.profit);
    const customerLabels = uniqueLabels(filteredTransactions.map(formatTransactionCustomer));
    const priceTypeLabels = uniqueLabels(filteredTransactions.flatMap(getTransactionPriceTypeLabels));

    return {
      filteredTransactions,
      filteredCashFlows,
      expensesList,
      expensesByCategory,
      otherIncomeList,
      otherIncomeByCategory,
      suntikanModalInPeriod,
      medicineProfits,
      customerLabels,
      priceTypeLabels,
      totalPenjualan,
      totalPenjualanObat,
      totalPenjualanNonObat,
      totalHPP,
      totalHPPObat,
      totalHPPNonObat,
      labaKotor,
      labaKotorObat,
      labaKotorNonObat,
      pengeluaranLainnya: totalBebanOperasional,
      totalBebanOperasional,
      pemasukanLainnya,
      labaBersih,
      grossMarginPct,
      netMarginPct,
      hppRatioPct,
      opexRatioPct
    };
  }, [transactions, reportCashFlows, medicines]);

  // --- CASH FLOW COMPUTATION ---
  const filteredArusKas = arusKasPageData?.rows ?? [];
  const cashFlowSummary = {
    totalPemasukan: arusKasPageData?.summary.income ?? 0,
    totalPengeluaran: arusKasPageData?.summary.expenses ?? 0,
    netCashFlow: arusKasPageData?.summary.net ?? 0,
  };

  const handleSaveCashFlow = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cashFlowAmount || Number(cashFlowAmount) <= 0) return;
    if (!cashFlowNote.trim()) return;

    try {
      await addCashFlow({ type: cashFlowType, category: cashFlowCategory, amount: Number(cashFlowAmount), note: cashFlowNote });
      setCashFlowRefresh(value => value + 1);
      setIsCashFlowModalOpen(false);
      setCashFlowAmount('');
      setCashFlowNote('');
      setCashFlowCategory('Operasional');
    } catch (error) {
      setCashFlowPageError(error instanceof Error ? error.message : String(error));
    }
  };

  // --- MODAL PAGINATION COMPUTATIONS ---
  const paginatedKasPosTransactions = cashPosPageData?.rows ?? [];
  const paginatedCashFlows = cashFlowModalPageData?.rows ?? [];

  // 3. Persediaan Obat
  const persediaanObat = useMemo(() => medicines.filter(m => (m.itemType || 'obat') === 'obat'), [medicines]);
  const paginatedPersediaanObat = persediaanObat.slice((modalPage - 1) * ITEMS_PER_PAGE, modalPage * ITEMS_PER_PAGE);

  // 4. Modal Disetor
  const paginatedModalDisetorList = capitalFlowPageData?.rows ?? [];

  // 5. Penjualan Kotor
  const paginatedFilteredTransactions = reportData.filteredTransactions.slice((modalPage - 1) * ITEMS_PER_PAGE, modalPage * ITEMS_PER_PAGE);

  // 6. HPP
  const paginatedMedicineProfits = reportData.medicineProfits.slice((modalPage - 1) * ITEMS_PER_PAGE, modalPage * ITEMS_PER_PAGE);

  // 7. Beban Operasional
  const paginatedExpensesList = reportData.expensesList.slice((modalPage - 1) * ITEMS_PER_PAGE, modalPage * ITEMS_PER_PAGE);

  // 8. Pemasukan Lainnya
  const paginatedOtherIncomeList = reportData.otherIncomeList.slice((modalPage - 1) * ITEMS_PER_PAGE, modalPage * ITEMS_PER_PAGE);

  const financeFilterSnapshot = () => ({
    activeTab,
    reportPeriod,
    customStartDate,
    customEndDate,
    cashFlowSearch,
    cashFlowTypeFilter,
    cashFlowDatePreset,
    cashFlowStartDate,
    cashFlowEndDate,
  });

  useEffect(() => {
    updateAuditFilterState({ finances: financeFilterSnapshot() });
  }, [activeTab, reportPeriod, customStartDate, customEndDate, cashFlowSearch, cashFlowTypeFilter, cashFlowDatePreset, cashFlowStartDate, cashFlowEndDate]);

  const handleAuditExport = async (scope: Extract<AuditExportScope, 'finances' | 'audit-book'>, auditBookDateRange?: AuditBookDateRange) => {
    setExportError(null);
    setIsExporting(true);
    try {
      const filters = updateAuditFilterState({ finances: financeFilterSnapshot() });
      const selectedRange = financePeriodRange({ ...filters.finances, reportPeriod, customStartDate, customEndDate });
      const range = scope === 'audit-book' && auditBookDateRange
        ? { from: auditBookDateRange.startDate, to: auditBookDateRange.endDate }
        : { from: selectedRange?.[0] ?? '0001-01-01', to: selectedRange?.[1] ?? financeToday };
      const snapshot = await getReportDataSnapshot(range.from, range.to);
      const model = buildAuditExportModel({
        scope,
        auditBookDateRange,
        financeTab: activeTab,
        settings,
        currentUser: currentUser || { name: 'Sistem', username: 'sistem', role: 'admin' },
        transactions: snapshot.transactions,
        customers,
        doctors,
        medicines,
        stockHistory: snapshot.stockHistory,
        cashFlows: snapshot.cashFlows,
        filters,
      });
      await downloadAuditPdf(model, logoImg);
    } catch (error) {
      console.error('Gagal membuat PDF finansial:', error);
      setExportError('Export PDF gagal. Silakan coba lagi.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 flex items-center gap-2">
            <WalletCards className="w-8 h-8 text-emerald-600" />
            Finansial & Neraca Keuangan
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            Pantau posisi aset, kewajiban, modal, laporan laba rugi, dan arus kas apotek secara komprehensif.
          </p>
        </div>
        <ReportExportActions
          onExport={() => handleAuditExport('finances')}
          onAuditBook={range => handleAuditExport('audit-book', range)}
          isExporting={isExporting}
        />
      </div>

      {exportError && (
        <InlineNotice
          message={exportError}
          onDismiss={() => setExportError(null)}
        />
      )}
      {(financeDataError || cashFlowPageError) && (
        <InlineNotice message={financeDataError || cashFlowPageError || 'Gagal memuat data finansial.'} />
      )}
      {periodDataLoading && activeTab === 'laporan' && (
        <InlineNotice message="Memuat transaksi dan arus kas untuk rentang laporan..." tone="info" />
      )}

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
        <button
          onClick={() => setActiveTab('neraca')}
          className={`px-4 py-2.5 rounded-xl text-sm font-bold transition-all flex items-center gap-2 ${
            activeTab === 'neraca'
              ? 'bg-emerald-600 text-white shadow-2xs font-extrabold'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Scale className="w-4 h-4" />
          Neraca Keuangan (Balance Sheet)
        </button>
        <button
          onClick={() => setActiveTab('laporan')}
          className={`px-4 py-2.5 rounded-xl text-sm font-bold transition-all flex items-center gap-2 ${
            activeTab === 'laporan'
              ? 'bg-emerald-600 text-white shadow-2xs font-extrabold'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <FileText className="w-4 h-4" />
          Laporan Laba / Rugi
        </button>
        <button
          onClick={() => setActiveTab('aruskas')}
          className={`px-4 py-2.5 rounded-xl text-sm font-bold transition-all flex items-center gap-2 ${
            activeTab === 'aruskas'
              ? 'bg-emerald-600 text-white shadow-2xs font-extrabold'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <List className="w-4 h-4" />
          Log Arus Kas
        </button>
      </div>

      {/* --- CONTENT 1: NERACA KEUANGAN (BALANCE SHEET) --- */}
      {activeTab === 'neraca' && (
        <div className="space-y-6 animate-fade-in">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* LEFT COLUMN: ASET (ASSETS) */}
            <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
              <div className="p-5 border-b border-slate-100 bg-emerald-50/50 flex justify-between items-center">
                <h2 className="font-extrabold text-slate-800 flex items-center gap-2">
                  <Coins className="w-5 h-5 text-emerald-600" />
                  1. Aset Apotek (Assets)
                </h2>
                <span className="text-xs font-bold bg-emerald-100 text-emerald-800 px-2.5 py-1 rounded-full">
                  Aset Lancar
                </span>
              </div>

              <div className="p-5 space-y-4 flex-1">
                <div>
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Aset Lancar</h3>
                  <div 
                    onClick={() => setSelectedBalanceDetail('kas')}
                    className="flex justify-between items-center py-3 px-3 rounded-xl border border-transparent hover:border-emerald-200 hover:bg-emerald-50/60 cursor-pointer transition-all group"
                  >
                    <div>
                      <span className="text-slate-800 text-sm font-bold block group-hover:text-emerald-700">
                        Kas & Setara Kas
                      </span>
                      <span className="text-xs text-slate-500">Saldo kas dari operasional & POS</span>
                    </div>
                    <div className="text-right">
                      <span className="font-extrabold text-slate-900 block">{formatRupiah(balanceSheetData.saldoKas)}</span>
                      <span className="text-[11px] text-emerald-600 font-semibold group-hover:underline">Lihat Rincian ➔</span>
                    </div>
                  </div>

                  <div 
                    onClick={() => setSelectedBalanceDetail('persediaan')}
                    className="flex justify-between items-center py-3 px-3 rounded-xl border border-transparent hover:border-emerald-200 hover:bg-emerald-50/60 cursor-pointer transition-all group mt-2"
                  >
                    <div>
                      <span className="text-slate-800 text-sm font-bold block group-hover:text-emerald-700">
                        Persediaan Obat (Inventory)
                      </span>
                      <span className="text-xs text-slate-500">Nilai stok obat</span>
                    </div>
                    <div className="text-right">
                      <span className="font-extrabold text-slate-900 block">{formatRupiah(balanceSheetData.totalValuasiStok)}</span>
                      <span className="text-[11px] text-emerald-600 font-semibold group-hover:underline">Lihat Rincian ➔</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="p-5 bg-emerald-800 text-white flex justify-between items-center">
                <span className="font-extrabold text-lg">TOTAL ASET</span>
                <span className="font-extrabold text-xl text-emerald-300">
                  {formatRupiah(balanceSheetData.totalAset)}
                </span>
              </div>
            </div>

            {/* RIGHT COLUMN: EKUITAS & MODAL */}
            <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
              <div className="p-5 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center">
                <h2 className="font-extrabold text-slate-800 flex items-center gap-2">
                  <Building2 className="w-5 h-5 text-indigo-600" />
                  2. Ekuitas & Modal
                </h2>
                <span className="text-xs font-bold bg-indigo-100 text-indigo-800 px-2.5 py-1 rounded-full">
                  Modal Disetor + Laba Ditahan
                </span>
              </div>

              <div className="p-5 space-y-4 flex-1">
                {/* Ekuitas */}
                <div>
                  <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Ekuitas / Modal Apotek</h3>
                  <div 
                    onClick={() => setSelectedBalanceDetail('modal')}
                    className="flex justify-between items-center py-3 px-3 rounded-xl border border-transparent hover:border-indigo-200 hover:bg-indigo-50/60 cursor-pointer transition-all group"
                  >
                    <div>
                      <span className="text-slate-800 text-sm font-bold block group-hover:text-indigo-700">
                        Modal Disetor
                      </span>
                      <span className="text-xs text-slate-500">Modal awal pemilik</span>
                    </div>
                    <div className="text-right">
                      <span className="font-extrabold text-slate-900 block">{formatRupiah(balanceSheetData.modalDisetor)}</span>
                      <span className="text-[11px] text-indigo-600 font-semibold group-hover:underline">Lihat Rincian ➔</span>
                    </div>
                  </div>

                  <div 
                    onClick={() => setSelectedBalanceDetail('laba')}
                    className="flex justify-between items-center py-3 px-3 rounded-xl border border-transparent hover:border-indigo-200 hover:bg-indigo-50/60 cursor-pointer transition-all group mt-2"
                  >
                    <div>
                      <span className="text-slate-800 text-sm font-bold block group-hover:text-indigo-700">
                        Laba Ditahan
                      </span>
                      <span className="text-xs text-slate-500">Hasil kumulatif laba bersih</span>
                    </div>
                    <div className="text-right">
                      <span className={`font-extrabold block ${balanceSheetData.labaDitahan >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {formatRupiah(balanceSheetData.labaDitahan)}
                      </span>
                      <span className="text-[11px] text-indigo-600 font-semibold group-hover:underline">Lihat Rincian ➔</span>
                    </div>
                  </div>
                  <div className="flex justify-between items-center pt-3 mt-2 px-2 border-t border-slate-100">
                    <span className="font-bold text-slate-700 text-xs">Total Ekuitas</span>
                    <span className="font-bold text-slate-900 text-sm">{formatRupiah(balanceSheetData.totalEkuitas)}</span>
                  </div>
                </div>
              </div>

              <div className="p-5 bg-slate-800 text-white flex justify-between items-center">
                <span className="font-extrabold text-lg">TOTAL EKUITAS & MODAL</span>
                <span className="font-extrabold text-xl text-emerald-400">
                  {formatRupiah(balanceSheetData.totalEkuitas)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* --- CONTENT 2: LAPORAN LABA RUGI --- */}
      {activeTab === 'laporan' && (
        <div className="space-y-6 animate-fade-in">
          {/* Period Filter & Action Bar */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-2xs flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2 text-slate-700 font-bold text-sm">
                <Calendar className="w-5 h-5 text-emerald-600" />
                <span>Periode Laporan:</span>
              </div>
              <select
                value={reportPeriod}
                onChange={(e) => setReportPeriod(e.target.value as any)}
                className="px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-sm font-semibold focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none transition-all cursor-pointer"
              >
                <option value="hari_ini">Hari Ini</option>
                <option value="kemarin">Kemarin</option>
                <option value="bulan_ini">Bulan Ini</option>
                <option value="bulan_lalu">Bulan Lalu</option>
                <option value="tahun_ini">Tahun Ini</option>
                <option value="semua">Semua Waktu</option>
                <option value="kustom">Kustom Tanggal</option>
              </select>

              {reportPeriod === 'kustom' && (
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={customStartDate}
                    onChange={(e) => setCustomStartDate(e.target.value)}
                    className="px-3 py-1.5 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                  <span className="text-xs text-slate-400 font-bold">s/d</span>
                  <input
                    type="date"
                    value={customEndDate}
                    onChange={(e) => setCustomEndDate(e.target.value)}
                    className="px-3 py-1.5 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center gap-3 w-full md:w-auto justify-between md:justify-end">
              <div className="text-xs font-medium text-slate-500 bg-slate-100 px-3 py-1.5 rounded-xl border border-slate-200">
                <span className="font-bold text-slate-800">{reportData.filteredTransactions.length}</span> Trx POS • <span className="font-bold text-slate-800">{reportData.filteredCashFlows.length}</span> Arus Kas
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Main Interactive Laba Rugi Table (7 cols) */}
            <div className="lg:col-span-7 bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col">
              <div className="p-5 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center">
                <div>
                  <h2 className="font-extrabold text-slate-800 flex items-center gap-2 text-base">
                    <FileText className="w-5 h-5 text-emerald-600" />
                    Laporan Laba / Rugi Operasional
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">Klik pada setiap komponen untuk melihat rincian transaksi detail</p>
                </div>
                <span className="text-xs bg-emerald-100 text-emerald-800 font-extrabold px-3 py-1 rounded-full">
                  Format Standar Akuntansi
                </span>
              </div>

              <div className="p-5 space-y-5 flex-1">
                {/* I. PENDAPATAN USAHA */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-extrabold text-slate-400 uppercase tracking-wider">I. Pendapatan Operasional Usaha</h3>
                  </div>

                  {/* Penjualan POS */}
                  <div
                    onClick={() => setSelectedIncomeDetail('penjualan')}
                    className="flex justify-between items-center py-2.5 px-3 rounded-xl border border-transparent hover:border-emerald-200 hover:bg-emerald-50/50 cursor-pointer transition-all group"
                  >
                    <div>
                      <span className="text-slate-800 text-sm font-bold block group-hover:text-emerald-700 flex items-center gap-1.5">
                        Penjualan Obat & Alkes (POS)
                        <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-semibold">
                          {reportData.filteredTransactions.length} Transaksi
                        </span>
                      </span>
                      <span className="text-xs text-slate-500">Pendapatan bersih dari kasir POS</span>
                    </div>
                    <div className="text-right">
                      <span className="font-extrabold text-slate-900 block">{formatRupiah(reportData.totalPenjualan)}</span>
                      <span className="text-[11px] text-emerald-600 font-semibold group-hover:underline flex items-center gap-0.5 justify-end">
                        Lihat Rincian <ChevronRight className="w-3 h-3" />
                      </span>
                    </div>
                  </div>

                  {/* HPP */}
                  <div
                    onClick={() => setSelectedIncomeDetail('hpp')}
                    className="flex justify-between items-center py-2.5 px-3 rounded-xl border border-transparent hover:border-rose-200 hover:bg-rose-50/50 cursor-pointer transition-all group mt-1"
                  >
                    <div>
                      <span className="text-slate-800 text-sm font-bold block group-hover:text-rose-700 flex items-center gap-1.5">
                        Harga Pokok Penjualan (HPP)
                        <span className="text-[10px] bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full font-semibold">
                          {reportData.hppRatioPct.toFixed(1)}% Ratio
                        </span>
                      </span>
                      <span className="text-xs text-slate-500">Beban modal pokok obat yang terjual</span>
                    </div>
                    <div className="text-right">
                      <span className="font-extrabold text-rose-600 block">- {formatRupiah(reportData.totalHPP)}</span>
                      <span className="text-[11px] text-rose-600 font-semibold group-hover:underline flex items-center gap-0.5 justify-end">
                        Detail Margin <ChevronRight className="w-3 h-3" />
                      </span>
                    </div>
                  </div>

                  {/* Subtotal Laba Kotor */}
                  <div className="flex justify-between items-center pt-3 mt-2 px-3 bg-emerald-50/70 border border-emerald-200/80 rounded-2xl">
                    <div className="py-2">
                      <span className="font-extrabold text-emerald-950 text-sm block">LABA KOTOR (GROSS PROFIT)</span>
                      <span className="text-xs text-emerald-800/80 font-medium">Total Penjualan dikurangi HPP</span>
                    </div>
                    <div className="text-right py-2">
                      <span className="font-extrabold text-emerald-800 text-base block">{formatRupiah(reportData.labaKotor)}</span>
                      <span className="text-xs bg-emerald-200 text-emerald-900 font-bold px-2 py-0.5 rounded-md inline-block">
                        Margin Laba Kotor: {reportData.grossMarginPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                </div>

                <div className="w-full h-px bg-slate-200 border-dashed my-3" />

                {/* II. BEBAN OPERASIONAL */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-extrabold text-slate-400 uppercase tracking-wider">II. Beban Operasional Apotek</h3>
                  </div>

                  <div
                    onClick={() => setSelectedIncomeDetail('beban')}
                    className="p-3 rounded-2xl border border-transparent hover:border-slate-300 hover:bg-slate-50/80 cursor-pointer transition-all group space-y-2"
                  >
                    <div className="flex justify-between items-start">
                      <div>
                        <span className="text-slate-800 text-sm font-bold block group-hover:text-slate-900 flex items-center gap-1.5">
                          Total Beban Kas Operasional
                          <span className="text-[10px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full font-semibold">
                            {reportData.expensesList.length} Catatan Beban
                          </span>
                        </span>
                        <span className="text-xs text-slate-500">Biaya rutin operasional & administrasi</span>
                      </div>
                      <div className="text-right">
                        <span className="font-extrabold text-rose-600 text-sm block">- {formatRupiah(reportData.totalBebanOperasional)}</span>
                        <span className="text-[11px] text-slate-600 font-semibold group-hover:underline flex items-center gap-0.5 justify-end">
                          Lihat Rincian Beban <ChevronRight className="w-3 h-3" />
                        </span>
                      </div>
                    </div>

                    {/* Breakdown categories inline */}
                    {Object.keys(reportData.expensesByCategory).length > 0 && (
                      <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 text-xs">
                        {Object.entries(reportData.expensesByCategory).map(([cat, amt]) => (
                          <div key={cat} className="flex justify-between items-center bg-white px-2.5 py-1.5 rounded-lg border border-slate-200/60">
                            <span className="text-slate-600 font-medium truncate">{cat}</span>
                            <span className="font-bold text-rose-600">{formatRupiah(Number(amt))}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <div className="w-full h-px bg-slate-200 border-dashed my-3" />

                {/* III. PENDAPATAN LAINNYA */}
                <div>
                  <h3 className="text-xs font-extrabold text-slate-400 uppercase tracking-wider mb-2">III. Pendapatan Lainnya (Non-Operasional)</h3>
                  
                  <div
                    onClick={() => setSelectedIncomeDetail('pemasukan_lain')}
                    className="flex justify-between items-center py-2.5 px-3 rounded-xl border border-transparent hover:border-emerald-200 hover:bg-emerald-50/50 cursor-pointer transition-all group"
                  >
                    <div>
                      <span className="text-slate-800 text-sm font-bold block group-hover:text-emerald-700 flex items-center gap-1.5">
                        Pemasukan Non-Penjualan (Kas)
                        <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-semibold">
                          {reportData.otherIncomeList.length} Catatan
                        </span>
                      </span>
                      <span className="text-xs text-slate-500">Pendapatan diluar omset penjualan kasir (Eksklusif Suntikan Modal)</span>
                    </div>
                    <div className="text-right">
                      <span className="font-extrabold text-emerald-600 block">+ {formatRupiah(reportData.pemasukanLainnya)}</span>
                      <span className="text-[11px] text-emerald-600 font-semibold group-hover:underline flex items-center gap-0.5 justify-end">
                        Lihat Detail <ChevronRight className="w-3 h-3" />
                      </span>
                    </div>
                  </div>

                  {reportData.suntikanModalInPeriod > 0 && (
                    <div className="mt-2 p-2.5 bg-blue-50/80 rounded-xl border border-blue-200 text-xs text-blue-800 flex items-center gap-2">
                      <Info className="w-4 h-4 text-blue-600 shrink-0" />
                      <span>
                        Suntikan modal sebesar <strong>{formatRupiah(reportData.suntikanModalInPeriod)}</strong> di periode ini dialokasikan ke Ekuitas/Modal Disetor pada Neraca (tidak dihitung sebagai Laba/Rugi operasional).
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* BOTTOM HIGHLIGHT BANNER: LABA BERSIH */}
              <div 
                onClick={() => setSelectedIncomeDetail('laba_bersih')}
                className="p-5 bg-slate-900 text-white flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 cursor-pointer hover:bg-slate-850 transition-all border-t border-slate-800 group"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-black text-lg">LABA BERSIH (NET PROFIT)</span>
                    <span className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${reportData.labaBersih >= 0 ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'}`}>
                      {reportData.netMarginPct.toFixed(1)}% Net Margin
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">Hasil bersih setelah Laba Kotor - Total Beban Operasional + Pemasukan Lain</p>
                </div>
                <div className="text-right w-full sm:w-auto flex sm:flex-col justify-between items-center sm:items-end">
                  <span className={`font-black text-2xl ${reportData.labaBersih >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {formatRupiah(reportData.labaBersih)}
                  </span>
                  <span className="text-xs text-slate-400 group-hover:text-emerald-300 transition-colors font-semibold flex items-center gap-1">
                    Analisis Rasio Keuangan <ChevronRight className="w-3.5 h-3.5" />
                  </span>
                </div>
              </div>
            </div>

            {/* Quick Summary Cards & Profitability Ratios (5 cols) */}
            <div className="lg:col-span-5 space-y-4">
              {/* Total Income Card */}
              <div className="bg-emerald-50 rounded-3xl p-5 border border-emerald-200/80 shadow-2xs flex items-start gap-4">
                <div className="w-11 h-11 rounded-2xl bg-emerald-200 text-emerald-800 flex items-center justify-center shrink-0">
                  <TrendingUp className="w-5 h-5" />
                </div>
                <div className="flex-1">
                  <p className="text-emerald-950 font-extrabold text-sm mb-0.5">Total Omset & Income</p>
                  <p className="text-xs text-emerald-700/80 font-medium mb-2">Penjualan POS ({formatRupiah(reportData.totalPenjualan)}) + Pemasukan Lain ({formatRupiah(reportData.pemasukanLainnya)})</p>
                  <p className="text-2xl font-black text-emerald-800">
                    {formatRupiah(reportData.totalPenjualan + reportData.pemasukanLainnya)}
                  </p>
                </div>
              </div>
              
              {/* Total Expenses Card */}
              <div className="bg-rose-50 rounded-3xl p-5 border border-rose-200/80 shadow-2xs flex items-start gap-4">
                <div className="w-11 h-11 rounded-2xl bg-rose-200 text-rose-800 flex items-center justify-center shrink-0">
                  <TrendingDown className="w-5 h-5" />
                </div>
                <div className="flex-1">
                  <p className="text-rose-950 font-extrabold text-sm mb-0.5">Total Beban & Pengeluaran</p>
                  <p className="text-xs text-rose-700/80 font-medium mb-2">HPP Obat ({formatRupiah(reportData.totalHPP)}) + Beban Operasional ({formatRupiah(reportData.totalBebanOperasional)})</p>
                  <p className="text-2xl font-black text-rose-800">
                    {formatRupiah(reportData.totalHPP + reportData.totalBebanOperasional)}
                  </p>
                </div>
              </div>

              {/* Ratios & Margins Panel */}
              <div className="bg-white rounded-3xl p-5 border border-slate-200/80 shadow-2xs space-y-4">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <h3 className="font-extrabold text-slate-800 text-sm flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-emerald-600" />
                    Indikator Profitabilitas Periode Ini
                  </h3>
                  <button
                    onClick={() => setSelectedIncomeDetail('laba_bersih')}
                    className="text-xs font-bold text-emerald-600 hover:underline"
                  >
                    Detail Analisis
                  </button>
                </div>

                {/* Progress bar: Gross Margin */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-bold">
                    <span className="text-slate-600">Margin Laba Kotor (Gross Margin)</span>
                    <span className="text-emerald-700">{reportData.grossMarginPct.toFixed(1)}%</span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                    <div 
                      className="bg-emerald-500 h-full rounded-full transition-all duration-500"
                      style={{ width: `${Math.min(100, Math.max(0, reportData.grossMarginPct))}%` }}
                    />
                  </div>
                </div>

                {/* Progress bar: Net Margin */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-bold">
                    <span className="text-slate-600">Margin Laba Bersih (Net Margin)</span>
                    <span className={reportData.netMarginPct >= 0 ? 'text-emerald-700' : 'text-rose-600'}>
                      {reportData.netMarginPct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                    <div 
                      className={`h-full rounded-full transition-all duration-500 ${reportData.netMarginPct >= 0 ? 'bg-emerald-600' : 'bg-rose-500'}`}
                      style={{ width: `${Math.min(100, Math.max(0, Math.abs(reportData.netMarginPct)))}%` }}
                    />
                  </div>
                </div>

                {/* Progress bar: HPP Ratio */}
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs font-bold">
                    <span className="text-slate-600">Rasio HPP Modal Obat</span>
                    <span className="text-amber-700">{reportData.hppRatioPct.toFixed(1)}%</span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                    <div 
                      className="bg-amber-500 h-full rounded-full transition-all duration-500"
                      style={{ width: `${Math.min(100, Math.max(0, reportData.hppRatioPct))}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Top Profitable Medicines Preview Card */}
              {reportData.medicineProfits.length > 0 && (
                <div className="bg-white rounded-3xl p-5 border border-slate-200/80 shadow-2xs space-y-3">
                  <div className="flex justify-between items-center">
                    <h3 className="font-extrabold text-slate-800 text-xs flex items-center gap-2 uppercase tracking-wider">
                      <ShoppingBag className="w-4 h-4 text-emerald-600" />
                      Top 3 Obat Paling Menguntungkan
                    </h3>
                    <button
                      onClick={() => setSelectedIncomeDetail('hpp')}
                      className="text-xs font-bold text-emerald-600 hover:underline"
                    >
                      Lihat Semua →
                    </button>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {reportData.medicineProfits.slice(0, 3).map((item, idx) => (
                      <div key={item.id || idx} className="py-2 flex justify-between items-center text-xs">
                        <div>
                          <p className="font-bold text-slate-800 truncate max-w-[180px]">{item.name}</p>
                          <p className="text-[11px] text-slate-500">{item.displayLabel} terjual • Stok dasar: {item.baseQuantity} {item.baseUnit} • Omset {formatRupiah(item.sales)}</p>
                        </div>
                        <div className="text-right">
                          <p className="font-extrabold text-emerald-700">+{formatRupiah(item.profit)}</p>
                          <p className="text-[10px] font-semibold text-slate-400">Margin: {item.sales > 0 ? ((item.profit / item.sales) * 100).toFixed(0) : 0}%</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* --- CONTENT 3: ARUS KAS --- */}
      {activeTab === 'aruskas' && (
        <div className="space-y-4 animate-fade-in">
          {/* Summary Cards for Filtered Cash Flow */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-white border border-slate-200/80 rounded-2xl p-4 flex items-center justify-between shadow-2xs">
              <div>
                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Pemasukan</p>
                <p className="text-xl font-extrabold text-emerald-600 mt-1">+{formatRupiah(cashFlowSummary.totalPemasukan)}</p>
              </div>
              <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl">
                <TrendingUp className="w-5 h-5" />
              </div>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-2xl p-4 flex items-center justify-between shadow-2xs">
              <div>
                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Pengeluaran</p>
                <p className="text-xl font-extrabold text-rose-600 mt-1">-{formatRupiah(cashFlowSummary.totalPengeluaran)}</p>
              </div>
              <div className="p-3 bg-rose-50 text-rose-600 rounded-2xl">
                <TrendingDown className="w-5 h-5" />
              </div>
            </div>
            <div className="bg-white border border-slate-200/80 rounded-2xl p-4 flex items-center justify-between shadow-2xs">
              <div>
                <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Arus Kas Bersih (Net)</p>
                <p className={`text-xl font-extrabold mt-1 ${cashFlowSummary.netCashFlow >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {cashFlowSummary.netCashFlow >= 0 ? '+' : ''}{formatRupiah(cashFlowSummary.netCashFlow)}
                </p>
              </div>
              <div className={`p-3 rounded-2xl ${cashFlowSummary.netCashFlow >= 0 ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'}`}>
                <WalletCards className="w-5 h-5" />
              </div>
            </div>
          </div>

          {/* Toolbar */}
          <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-2xs space-y-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 flex-1">
                {/* Search */}
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Cari keterangan / kategori..."
                    value={cashFlowSearch}
                    onChange={e => setCashFlowSearch(e.target.value)}
                    className="pl-9 pr-4 py-2 border border-slate-300 rounded-xl text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none w-full transition-all"
                  />
                </div>

                {/* Filter Tipe */}
                <div className="relative">
                  <Filter className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  <select
                    value={cashFlowTypeFilter}
                    onChange={e => setCashFlowTypeFilter(e.target.value as any)}
                    className="pl-9 pr-8 py-2 border border-slate-300 rounded-xl text-sm font-semibold focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none appearance-none bg-white text-slate-700"
                  >
                    <option value="Semua">Semua Tipe</option>
                    <option value="Pemasukan">Pemasukan</option>
                    <option value="Pengeluaran">Pengeluaran</option>
                  </select>
                  <ChevronDown className="w-4 h-4 absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                </div>

                {/* Filter Rentang Tanggal */}
                <div className="relative">
                  <Calendar className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  <select
                    value={cashFlowDatePreset}
                    onChange={e => handleCashFlowPresetChange(e.target.value as any)}
                    className="pl-9 pr-8 py-2 border border-slate-300 rounded-xl text-sm font-semibold focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none appearance-none bg-white text-slate-700"
                  >
                    <option value="semua">Semua Tanggal</option>
                    <option value="hari_ini">Hari Ini</option>
                    <option value="7_hari">7 Hari Terakhir</option>
                    <option value="30_hari">30 Hari Terakhir</option>
                    <option value="bulan_ini">Bulan Ini</option>
                    <option value="kustom">Rentang Kustom...</option>
                  </select>
                  <ChevronDown className="w-4 h-4 absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                </div>

                {(cashFlowSearch || cashFlowTypeFilter !== 'Semua' || cashFlowDatePreset !== 'semua') && (
                  <button
                    onClick={() => {
                      setCashFlowSearch('');
                      setCashFlowTypeFilter('Semua');
                      handleCashFlowPresetChange('semua');
                    }}
                    className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold transition-colors"
                  >
                    Reset Filter
                  </button>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => {
                    setCashFlowType('Pemasukan');
                    setCashFlowCategory('Suntikan Modal');
                    setIsCashFlowModalOpen(true);
                  }}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-2 rounded-xl text-sm font-bold flex items-center justify-center gap-1.5 transition-colors shadow-2xs"
                >
                  <TrendingUp className="w-4 h-4" />
                  + Catat Pemasukan
                </button>
                <button
                  onClick={() => {
                    setCashFlowType('Pengeluaran');
                    setCashFlowCategory('Operasional');
                    setIsCashFlowModalOpen(true);
                  }}
                  className="bg-slate-900 hover:bg-slate-800 text-white px-3.5 py-2 rounded-xl text-sm font-bold flex items-center justify-center gap-1.5 transition-colors shadow-2xs"
                >
                  <TrendingDown className="w-4 h-4" />
                  + Catat Pengeluaran
                </button>
              </div>
            </div>

            {/* Custom Date Range Inputs */}
            {cashFlowDatePreset === 'kustom' && (
              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 text-xs">
                <span className="font-bold text-slate-600 flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                  Pilih Rentang Tanggal:
                </span>
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={cashFlowStartDate}
                    onChange={e => setCashFlowStartDate(e.target.value)}
                    className="px-3 py-1.5 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                  />
                  <span className="font-bold text-slate-400">s/d</span>
                  <input
                    type="date"
                    value={cashFlowEndDate}
                    onChange={e => setCashFlowEndDate(e.target.value)}
                    className="px-3 py-1.5 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* List Table */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-3 px-4 font-bold">Tanggal</th>
                    <th className="py-3 px-4 font-bold">Tipe & Kategori</th>
                    <th className="py-3 px-4 font-bold">Keterangan</th>
                    <th className="py-3 px-4 font-bold">Petugas</th>
                    <th className="py-3 px-4 font-bold">Customer</th>
                    <th className="py-3 px-4 font-bold">Jenis Harga</th>
                    <th className="py-3 px-4 font-bold text-right">Jumlah</th>
                    <th className="py-3 px-4 font-bold text-center w-16">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredArusKas.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">
                        Tidak ada data arus kas.
                      </td>
                    </tr>
                  ) : (
                    filteredArusKas.map(cf => (
                      <tr key={cf.id} className="hover:bg-slate-50 transition-colors">
                        <td className="py-3 px-4 text-slate-700">{formatDateTime(cf.date)}</td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-xs font-bold mb-1 ${
                              cf.type === 'Pemasukan' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {cf.type}
                          </span>
                          <div className="text-slate-600 font-medium text-xs">{cf.category}</div>
                        </td>
                        <td className="py-3 px-4 text-slate-800">{displayTransactionText(cf.note)}</td>
                        <td className="py-3 px-4 text-slate-600">{cf.recordedBy}</td>
                        <td className="py-3 px-4 text-slate-400">-</td>
                        <td className="py-3 px-4 text-slate-400">-</td>
                        <td className={`py-3 px-4 text-right font-extrabold ${cf.type === 'Pemasukan' ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {cf.type === 'Pemasukan' ? '+' : '-'} {formatRupiah(cf.amount)}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <button
                            onClick={() => setDeletingCashFlowId(cf.id)}
                            className="p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 rounded-lg transition-colors"
                            title="Hapus"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            
            <PaginationControls
              currentPage={arusKasPage}
              totalPages={Math.ceil((arusKasPageData?.total ?? 0) / ITEMS_PER_PAGE)}
              onPageChange={setArusKasPage}
              totalItems={arusKasPageData?.total ?? 0}
              itemsPerPage={ITEMS_PER_PAGE}
            />
          </div>
        </div>
      )}

      {/* Modal Add Cash Flow */}
      {isCashFlowModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-3 sm:p-4 text-center">
            <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md text-left my-auto flex flex-col max-h-[calc(100vh-2rem)] sm:max-h-[calc(100vh-3rem)] overflow-hidden animate-fade-in" onClick={e => e.stopPropagation()}>
              <div className="p-5 border-b border-slate-100 flex items-center justify-between shrink-0">
                <h3 className="font-extrabold text-slate-800 text-lg">Catat Arus Kas</h3>
                <button
                  onClick={() => setIsCashFlowModalOpen(false)}
                  className="p-2 hover:bg-slate-100 rounded-full transition-colors"
                >
                  <X className="w-5 h-5 text-slate-500" />
                </button>
              </div>
              
              <form onSubmit={handleSaveCashFlow} className="flex flex-col flex-1 min-h-0 overflow-hidden">
                <div className="p-5 space-y-4 overflow-y-auto flex-1">
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1.5">Tipe Arus Kas</label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setCashFlowType('Pemasukan');
                      setCashFlowCategory('Suntikan Modal');
                    }}
                    className={`p-3 rounded-xl border-2 font-bold transition-all ${
                      cashFlowType === 'Pemasukan'
                        ? 'border-emerald-600 bg-emerald-50 text-emerald-700'
                        : 'border-slate-200 text-slate-500 hover:border-slate-300'
                    }`}
                  >
                    <TrendingUp className="w-5 h-5 mx-auto mb-1" />
                    Pemasukan
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCashFlowType('Pengeluaran');
                      setCashFlowCategory('Operasional');
                    }}
                    className={`p-3 rounded-xl border-2 font-bold transition-all ${
                      cashFlowType === 'Pengeluaran'
                        ? 'border-rose-600 bg-rose-50 text-rose-700'
                        : 'border-slate-200 text-slate-500 hover:border-slate-300'
                    }`}
                  >
                    <TrendingDown className="w-5 h-5 mx-auto mb-1" />
                    Pengeluaran
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1.5">Kategori</label>
                <select
                  value={cashFlowCategory}
                  onChange={e => setCashFlowCategory(e.target.value)}
                  className="w-full px-4 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                >
                  {cashFlowType === 'Pengeluaran' ? (
                    <>
                      <option value="Operasional">Operasional (Alat Tulis, dsb)</option>
                      <option value="Gaji & Honor">Gaji & Honor Karyawan</option>
                      <option value="Listrik & Air">Listrik, Air & Internet</option>
                      <option value="Pajak & Retribusi">Pajak & Retribusi</option>
                      <option value="Lainnya">Lainnya</option>
                    </>
                  ) : (
                    <>
                      <option value="Suntikan Modal">Suntikan Modal</option>
                      <option value="Pendapatan Jasa Lainnya">Pendapatan Jasa Lainnya</option>
                      <option value="Lainnya">Lainnya</option>
                    </>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1.5">Jumlah Nominal (Rp)</label>
                <input
                  type="number"
                  required
                  min="0"
                  value={cashFlowAmount}
                  onChange={e => setCashFlowAmount(e.target.value)}
                  className="w-full px-4 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none font-bold text-lg"
                  placeholder="0"
                />
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-700 mb-1.5">Keterangan / Catatan</label>
                <textarea
                  required
                  value={cashFlowNote}
                  onChange={e => setCashFlowNote(e.target.value)}
                  className="w-full px-4 py-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                  placeholder="Penjelasan ringkas tentang arus kas ini..."
                  rows={2}
                />
              </div>

                </div>

                <div className="p-4 bg-slate-50 border-t border-slate-100 shrink-0">
                  <button
                    type="submit"
                    className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold py-3 rounded-xl transition-colors shadow-md"
                  >
                    Simpan Catatan
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* --- BALANCE SHEET DETAIL MODAL --- */}
      {selectedBalanceDetail && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4 text-center sm:p-6">
            <div className="bg-white rounded-3xl shadow-2xl w-full max-w-3xl overflow-hidden max-h-[90vh] flex flex-col text-left my-auto animate-fade-in" onClick={e => e.stopPropagation()}>
            <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div>
                <span className="text-xs font-extrabold text-emerald-600 uppercase tracking-wider block">Audit Rincian & Sumber Data Neraca</span>
                <h3 className="font-extrabold text-slate-800 text-xl">
                  {selectedBalanceDetail === 'kas' && 'Kas & Setara Kas'}
                  {selectedBalanceDetail === 'persediaan' && 'Persediaan Obat (Inventory)'}
                  {selectedBalanceDetail === 'modal' && 'Modal Awal / Disetor'}
                  {selectedBalanceDetail === 'laba' && 'Laba Ditahan / Berjalan'}
                </h3>
              </div>
              <button
                onClick={() => setSelectedBalanceDetail(null)}
                className="p-2 hover:bg-slate-200/60 rounded-full transition-colors text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-6 flex-1">
              {/* Formula & Explanation Card */}
              <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-2xl p-4">
                <h4 className="font-extrabold text-emerald-900 text-sm mb-1">Formula & Metode Perhitungan:</h4>
                <p className="text-xs text-emerald-800 font-mono bg-emerald-100/80 p-2 rounded-xl mb-2">
                  {selectedBalanceDetail === 'kas' && 'Saldo Kas = (Modal Awal) + (Total Penjualan Obat POS Selesai) + (Pemasukan Arus Kas Lainnya) - (Pengeluaran Arus Kas Lainnya)'}
                  {selectedBalanceDetail === 'persediaan' && 'Valuasi Persediaan = Sum(Stok Fisik Obat Saja x Harga Beli / HPP per unit)'}
                  {selectedBalanceDetail === 'modal' && 'Modal Disetor = Modal Awal Standar (Rp 50.000.000) + Akumulasi Suntikan Modal via Log Arus Kas'}
                  {selectedBalanceDetail === 'laba' && 'Laba Ditahan = Total Aset (Kas + Stok Obat) - Total Liabilitas (Utang) - Total Modal Disetor'}
                </p>
                <p className="text-xs text-emerald-900 leading-relaxed">
                  {selectedBalanceDetail === 'kas' && 'Saldo kas dihitung dari Modal Awal Apotek ditambah seluruh transaksi penjualan obat apotek berstatus "Selesai", ditambah pemasukan kas operasional lainnya, dan dikurangi seluruh pengeluaran operasional.'}
                  {selectedBalanceDetail === 'persediaan' && 'Nilai persediaan neraca murni dihitung berdasarkan harga beli (HPP) dikalikan dengan stok fisik aktif sediaan obat (barang non-obat dikecualikan dari neraca keuangan).'}
                  {selectedBalanceDetail === 'modal' && 'Modal disetor mencakup modal pendirian awal apotek serta penambahan modal dari catatan arus kas bertipe pemasukan dengan kategori "Suntikan Modal".'}
                  {selectedBalanceDetail === 'laba' && 'Laba ditahan atau berjalan merepresentasikan akumulasi surplus kekayaan bersih apotek yang diperoleh dari selisih seluruh aset dikurangi kewajiban dan modal.'}
                </p>
              </div>

              {/* Data Source Tables */}
              {selectedBalanceDetail === 'kas' && (
                <div className="space-y-4">
                  <div>
                    <h5 className="font-bold text-slate-800 text-sm mb-2">
                      1. Sumber dari Penjualan POS Obat Selesai ({cashPosPageData?.total ?? 0} transaksi - non-obat dikecualikan)
                    </h5>
                    <div className="border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-2 px-3 font-bold">No. Transaksi / Waktu</th>
                            <th className="py-2 px-3 font-bold">Pelanggan</th>
                            <th className="py-2 px-3 font-bold">Jenis Harga</th>
                            <th className="py-2 px-3 font-bold text-right">Penjualan Obat (Rp)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {paginatedKasPosTransactions.length === 0 ? (
                            <tr><td colSpan={4} className="py-4 text-center text-slate-400">Tidak ada transaksi.</td></tr>
                          ) : (
                            paginatedKasPosTransactions.map(t => {
                              const obatTotal = getTrxObatTotal(t);
                              return (
                                <tr key={t.id} className="hover:bg-slate-50">
                                  <td className="py-2 px-3 font-medium text-slate-700">{transactionLabels.get(t.id) || t.id} - {formatDateTime(t.date)}</td>
                                  <td className="py-2 px-3 text-slate-600">{formatTransactionCustomer(t)}</td>
                                  <td className="py-2 px-3 text-slate-600">{getTransactionPriceTypeLabels(t).join(', ') || '-'}</td>
                                  <td className="py-2 px-3 text-right font-extrabold text-emerald-600">+{formatRupiah(obatTotal)}</td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                      <PaginationControls
                        currentPage={modalPage}
                        totalPages={Math.ceil((cashPosPageData?.total ?? 0) / ITEMS_PER_PAGE)}
                        onPageChange={setModalPage}
                        totalItems={cashPosPageData?.total ?? 0}
                        itemsPerPage={ITEMS_PER_PAGE}
                      />
                    </div>
                  </div>

                  <div>
                    <h5 className="font-bold text-slate-800 text-sm mb-2">2. Sumber dari Log Arus Kas ({cashFlowModalPageData?.total ?? 0} catatan)</h5>
                    <div className="border border-slate-200 rounded-xl overflow-hidden flex flex-col mt-4">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-2 px-3 font-bold">Tanggal</th>
                            <th className="py-2 px-3 font-bold">Tipe & Kategori</th>
                            <th className="py-2 px-3 font-bold">Keterangan</th>
                            <th className="py-2 px-3 font-bold">Customer</th>
                            <th className="py-2 px-3 font-bold">Jenis Harga</th>
                            <th className="py-2 px-3 font-bold text-right">Jumlah (Rp)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {paginatedCashFlows.length === 0 ? (
                            <tr><td colSpan={6} className="py-4 text-center text-slate-400">Tidak ada catatan arus kas.</td></tr>
                          ) : (
                            paginatedCashFlows.map(cf => (
                              <tr key={cf.id} className="hover:bg-slate-50">
                                <td className="py-2 px-3 text-slate-700">{formatDate(cf.date)}</td>
                                <td className="py-2 px-3">
                                  <span className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${cf.type === 'Pemasukan' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}`}>
                                    {cf.type} ({cf.category})
                                  </span>
                                </td>
                                 <td className="py-2 px-3 text-slate-600">{displayTransactionText(cf.note)}</td>
                                 <td className="py-2 px-3 text-slate-400">-</td>
                                 <td className="py-2 px-3 text-slate-400">-</td>
                                <td className={`py-2 px-3 text-right font-extrabold ${cf.type === 'Pemasukan' ? 'text-emerald-600' : 'text-rose-600'}`}>
                                  {cf.type === 'Pemasukan' ? '+' : '-'} {formatRupiah(cf.amount)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                      <PaginationControls
                        currentPage={modalPage}
                        totalPages={Math.ceil((cashFlowModalPageData?.total ?? 0) / ITEMS_PER_PAGE)}
                        onPageChange={setModalPage}
                        totalItems={cashFlowModalPageData?.total ?? 0}
                        itemsPerPage={ITEMS_PER_PAGE}
                      />
                    </div>
                  </div>
                </div>
              )}

              {selectedBalanceDetail === 'persediaan' && (
                <div>
                  <h5 className="font-bold text-slate-800 text-sm mb-2">
                    Daftar Sediaan Obat & Valuasi Stok ({persediaanObat.length} Item - non-obat dikecualikan)
                  </h5>
                  <div className="border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-3 font-bold">Nama Obat</th>
                          <th className="py-2.5 px-3 font-bold">No. Batch</th>
                          <th className="py-2.5 px-3 font-bold">Kategori</th>
                          <th className="py-2.5 px-3 font-bold text-center">Stok</th>
                          <th className="py-2.5 px-3 font-bold text-right">Harga Beli (HPP)</th>
                          <th className="py-2.5 px-3 font-bold text-right">Total Valuasi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {paginatedPersediaanObat.length === 0 ? (
                          <tr><td colSpan={6} className="py-6 text-center text-slate-400">Tidak ada obat.</td></tr>
                        ) : (
                          paginatedPersediaanObat.map(m => {
                            const primary = getPrimaryUnit(m);
                            const purchasePerBase = primary?.purchasePricePerBase ?? ((m.purchasePrice || 0) / (m.unitMultiplier || 1));
                            const val = Math.round(m.stock * purchasePerBase);
                            return (
                              <tr key={m.id} className="hover:bg-slate-50">
                                <td className="py-2.5 px-3 font-bold text-slate-800">
                                  {m.name}
                                </td>
                                <td className="py-2.5 px-3 text-slate-500">{m.noBatch || '-'}</td>
                                <td className="py-2.5 px-3 text-slate-600">{m.category}</td>
                                <td className="py-2.5 px-3 text-center font-semibold text-slate-700">{formatStockDisplay(m.stock, m.unit, m.unitMultiplier, m.units)}</td>
                                <td className="py-2.5 px-3 text-right text-slate-600">{formatRupiah(m.purchasePrice)}</td>
                                <td className="py-2.5 px-3 text-right font-extrabold text-emerald-700">{formatRupiah(val)}</td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                    <PaginationControls
                      currentPage={modalPage}
                      totalPages={Math.ceil(persediaanObat.length / ITEMS_PER_PAGE)}
                      onPageChange={setModalPage}
                      totalItems={persediaanObat.length}
                      itemsPerPage={ITEMS_PER_PAGE}
                    />
                  </div>
                </div>
              )}

              {selectedBalanceDetail === 'modal' && (
                <div className="space-y-4">
                  <div className="p-4 bg-indigo-50 rounded-2xl border border-indigo-200 space-y-3">
                    <div className="flex justify-between items-center">
                      <div>
                        <span className="text-indigo-900 font-bold text-sm block">Modal Awal Pendirian Apotek</span>
                        <span className="text-xs text-indigo-700">Dapat disesuaikan sesuai modal pendirian aktual</span>
                      </div>
                      {!isEditingInitialCapital ? (
                        <div className="flex items-center gap-3">
                          <span className="font-extrabold text-indigo-900 text-base">{formatRupiah(settings.initialCapital ?? 50000000)}</span>
                          <button
                            onClick={() => {
                              setInitialCapitalInput(String(settings.initialCapital ?? 50000000));
                              setIsEditingInitialCapital(true);
                            }}
                            className="bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-xl text-xs font-bold transition-colors shadow-xs"
                          >
                            Ubah Modal
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            value={initialCapitalInput}
                            onChange={(e) => setInitialCapitalInput(e.target.value)}
                            className="w-36 px-3 py-1 text-sm bg-white border border-indigo-300 rounded-xl font-bold text-indigo-900 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                          />
                          <button
                            onClick={() => {
                              const val = parseFloat(initialCapitalInput);
                              if (!isNaN(val) && val >= 0) {
                                updateSettings({ initialCapital: val });
                                setIsEditingInitialCapital(false);
                              }
                            }}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-xl text-xs font-bold transition-colors"
                          >
                            Simpan
                          </button>
                          <button
                            onClick={() => setIsEditingInitialCapital(false)}
                            className="bg-slate-200 hover:bg-slate-300 text-slate-700 px-3 py-1.5 rounded-xl text-xs font-bold transition-colors"
                          >
                            Batal
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="flex justify-between items-center mb-2">
                      <h5 className="font-bold text-slate-800 text-sm">Tambahan Suntikan Modal via Arus Kas:</h5>
                      <button
                        onClick={() => {
                          setSelectedBalanceDetail(null);
                          setCashFlowType('Pemasukan');
                          setCashFlowCategory('Suntikan Modal');
                          setIsCashFlowModalOpen(true);
                        }}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-xl text-xs font-bold transition-colors flex items-center gap-1 shadow-sm"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Catat Suntikan Modal Baru
                      </button>
                    </div>
                    <div className="border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-2 px-3 font-bold">Tanggal</th>
                            <th className="py-2 px-3 font-bold">Keterangan</th>
                            <th className="py-2 px-3 font-bold text-right">Jumlah (Rp)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {paginatedModalDisetorList.length === 0 ? (
                            <tr>
                              <td colSpan={3} className="py-6 text-center text-slate-400">Tidak ada suntikan modal tambahan dari arus kas.</td>
                            </tr>
                          ) : (
                            paginatedModalDisetorList.map(cf => (
                              <tr key={cf.id} className="hover:bg-slate-50">
                                <td className="py-2 px-3 text-slate-700">{formatDate(cf.date)}</td>
                                <td className="py-2 px-3 text-slate-600">{displayTransactionText(cf.note)}</td>
                                <td className="py-2 px-3 text-right font-extrabold text-emerald-600">+{formatRupiah(cf.amount)}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                      <PaginationControls
                        currentPage={modalPage}
                        totalPages={Math.ceil((capitalFlowPageData?.total ?? 0) / ITEMS_PER_PAGE)}
                        onPageChange={setModalPage}
                        totalItems={capitalFlowPageData?.total ?? 0}
                        itemsPerPage={ITEMS_PER_PAGE}
                      />
                    </div>
                  </div>
                </div>
              )}

              {selectedBalanceDetail === 'laba' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                      <span className="text-xs text-slate-500 font-bold block mb-1">Total Aset Keseluruhan</span>
                      <span className="text-lg font-extrabold text-slate-900">{formatRupiah(balanceSheetData.totalAset)}</span>
                    </div>
                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                      <span className="text-xs text-slate-500 font-bold block mb-1">Total Modal Disetor</span>
                      <span className="text-lg font-extrabold text-indigo-700">{formatRupiah(balanceSheetData.modalDisetor)}</span>
                    </div>
                  </div>
                  <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-200 flex justify-between items-center">
                    <div>
                      <span className="text-xs text-emerald-800 font-bold block">Selisih Bersih (Laba Ditahan / Berjalan)</span>
                      <span className="text-xs text-emerald-700">Hasil audit otomatis dari perhitungan neraca seimbang</span>
                    </div>
                    <span className="text-xl font-extrabold text-emerald-700">{formatRupiah(balanceSheetData.labaDitahan)}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-100 flex justify-end">
              <button
                onClick={() => setSelectedBalanceDetail(null)}
                className="bg-slate-900 hover:bg-slate-800 text-white px-5 py-2.5 rounded-xl text-sm font-bold transition-colors"
              >
                Tutup Rincian
              </button>
            </div>
          </div>
        </div>
      </div>
      )}

      {/* --- MODAL DETAIL LAPORAN LABA RUGI --- */}
      {selectedIncomeDetail && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4 text-center sm:p-6">
            <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[90vh] shadow-2xl flex flex-col overflow-hidden border border-slate-100 text-left my-auto animate-fade-in">
            {/* Modal Header */}
            <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-slate-50/80">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-emerald-100 text-emerald-800 flex items-center justify-center shrink-0">
                  {selectedIncomeDetail === 'penjualan' && <Receipt className="w-5 h-5" />}
                  {selectedIncomeDetail === 'hpp' && <Tag className="w-5 h-5" />}
                  {selectedIncomeDetail === 'beban' && <TrendingDown className="w-5 h-5" />}
                  {selectedIncomeDetail === 'pemasukan_lain' && <Coins className="w-5 h-5" />}
                  {selectedIncomeDetail === 'laba_bersih' && <BarChart3 className="w-5 h-5" />}
                </div>
                <div>
                  <h3 className="font-extrabold text-slate-800 text-lg">
                    {selectedIncomeDetail === 'penjualan' && 'Rincian Penjualan Obat & Alkes (POS)'}
                    {selectedIncomeDetail === 'hpp' && 'Rincian Harga Pokok Penjualan (HPP) & Margin Produk'}
                    {selectedIncomeDetail === 'beban' && 'Rincian Beban & Pengeluaran Operasional'}
                    {selectedIncomeDetail === 'pemasukan_lain' && 'Rincian Pemasukan Non-Penjualan'}
                    {selectedIncomeDetail === 'laba_bersih' && 'Analisis Rasio & Kinerja Profitabilitas'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Data transaksi riil untuk periode laporan terpilih
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setSelectedIncomeDetail(null);
                  setExpandedTrxId(null);
                }}
                className="p-2 hover:bg-slate-200/60 rounded-full transition-colors text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-6 flex-1">
              {/* DETAIL PENJUALAN POS */}
              {selectedIncomeDetail === 'penjualan' && (
                <div className="space-y-4">
                  <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-200 flex justify-between items-center">
                    <div>
                      <span className="text-xs text-emerald-800 font-bold block">Total Omset Penjualan POS Selesai</span>
                      <span className="text-xs text-emerald-700">{reportData.filteredTransactions.length} Transaksi terverifikasi</span>
                    </div>
                    <span className="text-xl font-extrabold text-emerald-800">{formatRupiah(reportData.totalPenjualan)}</span>
                  </div>

                  <div className="border border-slate-200 rounded-2xl overflow-hidden">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-700 sticky top-0 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-3 font-bold">No. Transaksi / Waktu</th>
                          <th className="py-2.5 px-3 font-bold">Pelanggan</th>
                          <th className="py-2.5 px-3 font-bold">Jenis Harga</th>
                          <th className="py-2.5 px-3 font-bold">Dokter</th>
                          <th className="py-2.5 px-3 font-bold">Kasir</th>
                          <th className="py-2.5 px-3 font-bold text-center">Item</th>
                          <th className="py-2.5 px-3 font-bold text-right">Total (Rp)</th>
                          <th className="py-2.5 px-3 font-bold text-center">Aksi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {paginatedFilteredTransactions.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="py-8 text-center text-slate-400">Tidak ada transaksi penjualan pada periode ini.</td>
                          </tr>
                        ) : (
                          paginatedFilteredTransactions.map(trx => {
                            const isExpanded = expandedTrxId === trx.id;
                            return (
                              <React.Fragment key={trx.id}>
                                <tr className={`hover:bg-slate-50/80 transition-colors ${isExpanded ? 'bg-slate-50/90' : ''}`}>
                                  <td className="py-2.5 px-3 font-bold text-slate-800">
                                    {transactionLabels.get(trx.id) || trx.id}
                                    <span className="block font-normal text-[10px] text-slate-500">{formatDateTime(trx.date)}</span>
                                  </td>
                                  <td className="py-2.5 px-3 text-slate-600 font-medium">{formatTransactionCustomer(trx)}</td>
                                  <td className="py-2.5 px-3 text-slate-600">{getTransactionPriceTypeLabels(trx).join(', ') || '-'}</td>
                                  <td className="py-2.5 px-3 text-slate-500">{trx.doctorName || '-'}</td>
                                  <td className="py-2.5 px-3 text-slate-500">{trx.cashierName || 'Kasir'}</td>
                                  <td className="py-2.5 px-3 text-center">
                                    <span className="px-2 py-0.5 bg-slate-100 text-slate-700 rounded-md font-bold text-[10px]">
                                      {trx.items.length} item
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-black text-emerald-700">{formatRupiah(trx.totalAmount)}</td>
                                  <td className="py-2.5 px-3 text-center">
                                    <button
                                      onClick={() => setExpandedTrxId(isExpanded ? null : trx.id)}
                                      className="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-lg text-[10px] font-bold transition-colors"
                                    >
                                      {isExpanded ? 'Tutup' : 'Item Detail'}
                                    </button>
                                  </td>
                                </tr>
                                {isExpanded && (
                                  <tr>
                                    <td colSpan={8} className="p-3 bg-slate-100/70">
                                      <div className="bg-white rounded-xl p-3 border border-slate-200 space-y-2">
                                        <p className="font-bold text-slate-700 text-[11px] uppercase tracking-wider">Rincian Obat Terjual Pada Nota #{transactionLabels.get(trx.id) || trx.id}</p>
                                        <div className="divide-y divide-slate-100">
                                          {trx.items.map((it, idx) => {
                                            const med = findMedicine(it);
                                            const lineHPP = transactionItemCost(it, med);
                                            const lineProfit = it.subtotal - lineHPP;
                                            return (
                                              <div key={idx} className="py-1.5 flex justify-between items-center text-xs">
                                                <div>
                                                  <span className="font-bold text-slate-800">{it.medicineName}</span>
                                                  <span className="text-slate-500 ml-2">({transactionItemDisplayLabel(it)} @ {formatRupiah(transactionItemSalePrice(it))})</span>
                                                  <span className="block text-[10px] text-slate-400">{transactionItemBaseDisplayLabel(it, med)}</span>
                                                  <span className="block text-[10px] text-indigo-600">{transactionItemPriceTypeLabel(it, med)}</span>
                                                </div>
                                                <div className="text-right">
                                                  <span className="font-bold text-slate-900 mr-3">Subtotal: {formatRupiah(it.subtotal)}</span>
                                                  <span className="text-emerald-700 font-semibold text-[11px]">Profit: +{formatRupiah(lineProfit)}</span>
                                                </div>
                                              </div>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                    <PaginationControls
                      currentPage={modalPage}
                      totalPages={Math.ceil(reportData.filteredTransactions.length / ITEMS_PER_PAGE)}
                      onPageChange={setModalPage}
                      totalItems={reportData.filteredTransactions.length}
                      itemsPerPage={ITEMS_PER_PAGE}
                    />
                  </div>
                </div>
              )}

              {/* DETAIL HPP PRODUK */}
              {selectedIncomeDetail === 'hpp' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                      <span className="text-xs text-slate-500 font-bold block mb-1">Total HPP Obat</span>
                      <span className="text-lg font-black text-rose-600">{formatRupiah(reportData.totalHPP)}</span>
                    </div>
                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                      <span className="text-xs text-slate-500 font-bold block mb-1">Total Laba Kotor Produk</span>
                      <span className="text-lg font-black text-emerald-600">{formatRupiah(reportData.labaKotor)}</span>
                    </div>
                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200">
                      <span className="text-xs text-slate-500 font-bold block mb-1">Margin Laba Kotor Rata-rata</span>
                      <span className="text-lg font-black text-emerald-700">{reportData.grossMarginPct.toFixed(1)}%</span>
                    </div>
                  </div>

                  <div>
                    <h4 className="font-bold text-slate-800 text-sm mb-2">Laporan Profitabilitas Produk Terjual Periode Ini:</h4>
                    <div className="border border-slate-200 rounded-2xl overflow-hidden flex flex-col">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                          <tr>
                            <th className="py-2.5 px-3 font-bold">Nama Obat / Alkes</th>
                            <th className="py-2.5 px-3 font-bold text-center">Qty / Kemasan</th>
                            <th className="py-2.5 px-3 font-bold">Customer</th>
                            <th className="py-2.5 px-3 font-bold">Jenis Harga</th>
                            <th className="py-2.5 px-3 font-bold text-right">Total Omset Jual</th>
                            <th className="py-2.5 px-3 font-bold text-right">Total HPP (Modal)</th>
                            <th className="py-2.5 px-3 font-bold text-right">Laba Kotor (Rp)</th>
                            <th className="py-2.5 px-3 font-bold text-center">Margin %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {paginatedMedicineProfits.length === 0 ? (
                            <tr>
                              <td colSpan={8} className="py-8 text-center text-slate-400">Tidak ada produk terjual pada periode ini.</td>
                            </tr>
                          ) : (
                            paginatedMedicineProfits.map((med, idx) => {
                              const marginPct = med.sales > 0 ? (med.profit / med.sales) * 100 : 0;
                              return (
                                <tr key={med.id || idx} className="hover:bg-slate-50">
                                  <td className="py-2.5 px-3 font-bold text-slate-800">{med.name}</td>
                                  <td className="py-2.5 px-3 text-center font-bold text-slate-700">
                                    <span className="block">{med.displayLabel}</span>
                                    <span className="block text-[10px] text-slate-500">Stok dasar: {med.baseQuantity} {med.baseUnit}</span>
                                  </td>
                                  <td className="py-2.5 px-3 text-slate-700">{med.customerLabels.join(', ') || '-'}</td>
                                  <td className="py-2.5 px-3 text-slate-700">{med.priceTypeLabels.join(', ') || '-'}</td>
                                  <td className="py-2.5 px-3 text-right font-medium text-slate-900">{formatRupiah(med.sales)}</td>
                                  <td className="py-2.5 px-3 text-right text-rose-600 font-medium">{formatRupiah(med.hpp)}</td>
                                  <td className="py-2.5 px-3 text-right font-black text-emerald-700">+{formatRupiah(med.profit)}</td>
                                  <td className="py-2.5 px-3 text-center">
                                    <span className="px-2 py-0.5 rounded-full font-bold text-[10px] bg-emerald-100 text-emerald-800">
                                      {marginPct.toFixed(0)}%
                                    </span>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                      <PaginationControls
                        currentPage={modalPage}
                        totalPages={Math.ceil(reportData.medicineProfits.length / ITEMS_PER_PAGE)}
                        onPageChange={setModalPage}
                        totalItems={reportData.medicineProfits.length}
                        itemsPerPage={ITEMS_PER_PAGE}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* DETAIL BEBAN OPERASIONAL */}
              {selectedIncomeDetail === 'beban' && (
                <div className="space-y-4">
                  <div className="p-4 bg-rose-50 rounded-2xl border border-rose-200 flex justify-between items-center">
                    <div>
                      <span className="text-xs text-rose-800 font-bold block">Total Beban Operasional Kas</span>
                      <span className="text-xs text-rose-700">{reportData.expensesList.length} Catatan Pengeluaran</span>
                    </div>
                    <span className="text-xl font-extrabold text-rose-700">- {formatRupiah(reportData.totalBebanOperasional)}</span>
                  </div>

                  <div className="border border-slate-200 rounded-2xl overflow-hidden flex flex-col">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-3 font-bold">Tanggal</th>
                          <th className="py-2.5 px-3 font-bold">Kategori</th>
                          <th className="py-2.5 px-3 font-bold">Keterangan / Rincian</th>
                          <th className="py-2.5 px-3 font-bold">Pencatat</th>
                          <th className="py-2.5 px-3 font-bold">Customer</th>
                          <th className="py-2.5 px-3 font-bold">Jenis Harga</th>
                          <th className="py-2.5 px-3 font-bold text-right">Jumlah (Rp)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {paginatedExpensesList.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="py-8 text-center text-slate-400">Tidak ada pengeluaran operasional pada periode ini.</td>
                          </tr>
                        ) : (
                          paginatedExpensesList.map(cf => (
                            <tr key={cf.id} className="hover:bg-slate-50">
                              <td className="py-2.5 px-3 text-slate-700 font-medium">{formatDate(cf.date)}</td>
                              <td className="py-2.5 px-3">
                                <span className="px-2 py-0.5 rounded-full font-bold text-[10px] bg-slate-100 text-slate-800 border border-slate-200">
                                  {cf.category || 'Operasional'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-slate-800 font-medium">{displayTransactionText(cf.note)}</td>
                              <td className="py-2.5 px-3 text-slate-500">{cf.recordedBy || 'Admin'}</td>
                              <td className="py-2.5 px-3 text-slate-400">-</td>
                              <td className="py-2.5 px-3 text-slate-400">-</td>
                              <td className="py-2.5 px-3 text-right font-extrabold text-rose-600">- {formatRupiah(cf.amount)}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                    <PaginationControls
                      currentPage={modalPage}
                      totalPages={Math.ceil(reportData.expensesList.length / ITEMS_PER_PAGE)}
                      onPageChange={setModalPage}
                      totalItems={reportData.expensesList.length}
                      itemsPerPage={ITEMS_PER_PAGE}
                    />
                  </div>
                </div>
              )}

              {/* DETAIL PEMASUKAN LAIN */}
              {selectedIncomeDetail === 'pemasukan_lain' && (
                <div className="space-y-4">
                  <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-200 flex justify-between items-center">
                    <div>
                      <span className="text-xs text-emerald-800 font-bold block">Total Pemasukan Non-Penjualan</span>
                      <span className="text-xs text-emerald-700">{reportData.otherIncomeList.length} Catatan Kas Inflow</span>
                    </div>
                    <span className="text-xl font-extrabold text-emerald-700">+ {formatRupiah(reportData.pemasukanLainnya)}</span>
                  </div>

                  <div className="border border-slate-200 rounded-2xl overflow-hidden flex flex-col">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                        <tr>
                          <th className="py-2.5 px-3 font-bold">Tanggal</th>
                          <th className="py-2.5 px-3 font-bold">Kategori</th>
                          <th className="py-2.5 px-3 font-bold">Keterangan</th>
                          <th className="py-2.5 px-3 font-bold">Pencatat</th>
                          <th className="py-2.5 px-3 font-bold">Customer</th>
                          <th className="py-2.5 px-3 font-bold">Jenis Harga</th>
                          <th className="py-2.5 px-3 font-bold text-right">Jumlah (Rp)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {paginatedOtherIncomeList.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="py-8 text-center text-slate-400">Tidak ada pemasukan non-penjualan pada periode ini.</td>
                          </tr>
                        ) : (
                          paginatedOtherIncomeList.map(cf => (
                            <tr key={cf.id} className="hover:bg-slate-50">
                              <td className="py-2.5 px-3 text-slate-700 font-medium">{formatDate(cf.date)}</td>
                              <td className="py-2.5 px-3">
                                <span className="px-2 py-0.5 rounded-full font-bold text-[10px] bg-emerald-100 text-emerald-800">
                                  {cf.category || 'Pemasukan'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-slate-800 font-medium">{displayTransactionText(cf.note)}</td>
                              <td className="py-2.5 px-3 text-slate-500">{cf.recordedBy || 'Admin'}</td>
                              <td className="py-2.5 px-3 text-slate-400">-</td>
                              <td className="py-2.5 px-3 text-slate-400">-</td>
                              <td className="py-2.5 px-3 text-right font-extrabold text-emerald-600">+ {formatRupiah(cf.amount)}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                    <PaginationControls
                      currentPage={modalPage}
                      totalPages={Math.ceil(reportData.otherIncomeList.length / ITEMS_PER_PAGE)}
                      onPageChange={setModalPage}
                      totalItems={reportData.otherIncomeList.length}
                      itemsPerPage={ITEMS_PER_PAGE}
                    />
                  </div>
                </div>
              )}

              {/* DETAIL LABA BERSIH & ANALISIS RASIO */}
              {selectedIncomeDetail === 'laba_bersih' && (
                <div className="space-y-5">
                  <div className="p-5 bg-slate-900 text-white rounded-3xl space-y-3">
                    <div className="flex justify-between items-center">
                      <span className="text-xs text-slate-400 font-bold uppercase tracking-wider">Laba Bersih Akhir (Net Income)</span>
                      <span className="text-xs bg-emerald-500/20 text-emerald-300 px-3 py-1 rounded-full font-bold">
                        Audit Laporan Keuangan
                      </span>
                    </div>
                    <div className="text-3xl font-black text-emerald-400">{formatRupiah(reportData.labaBersih)}</div>
                    <p className="text-xs text-slate-300">
                      Formula: Laba Kotor ({formatRupiah(reportData.labaKotor)}) - Beban Operasional ({formatRupiah(reportData.totalBebanOperasional)}) + Pemasukan Lain ({formatRupiah(reportData.pemasukanLainnya)})
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-1">
                      <span className="text-xs font-bold text-slate-500">Margin Laba Kotor (Gross Profit Margin)</span>
                      <p className="text-2xl font-black text-slate-900">{reportData.grossMarginPct.toFixed(1)}%</p>
                      <p className="text-xs text-slate-500">Target ideal apotek retail: 25% - 35%</p>
                    </div>

                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-1">
                      <span className="text-xs font-bold text-slate-500">Margin Laba Bersih (Net Profit Margin)</span>
                      <p className={`text-2xl font-black ${reportData.netMarginPct >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {reportData.netMarginPct.toFixed(1)}%
                      </p>
                      <p className="text-xs text-slate-500">Persentase net profit terhadap total penjualan</p>
                    </div>

                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-1">
                      <span className="text-xs font-bold text-slate-500">Rasio HPP Modal Obat</span>
                      <p className="text-2xl font-black text-amber-600">{reportData.hppRatioPct.toFixed(1)}%</p>
                      <p className="text-xs text-slate-500">Beban persentase pembelian stok terhadap harga jual</p>
                    </div>

                    <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 space-y-1">
                      <span className="text-xs font-bold text-slate-500">Rasio Beban Operasional (Opex)</span>
                      <p className="text-2xl font-black text-rose-600">{reportData.opexRatioPct.toFixed(1)}%</p>
                      <p className="text-xs text-slate-500">Beban operasional kas dibandingkan omset total</p>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 bg-slate-50 border-t border-slate-100 flex justify-end">
              <button
                onClick={() => {
                  setSelectedIncomeDetail(null);
                  setExpandedTrxId(null);
                }}
                className="bg-slate-900 hover:bg-slate-800 text-white px-5 py-2.5 rounded-xl text-sm font-bold transition-colors"
              >
                Tutup Rincian
              </button>
            </div>
          </div>
        </div>
      </div>
      )}



      {/* Custom Delete Cash Flow Modal */}
      {deletingCashFlowId && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4 text-center sm:p-6">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4 text-left my-auto animate-fade-in">
            <div className="flex items-start gap-3">
              <div className="p-3 bg-rose-100 text-rose-600 rounded-2xl shrink-0">
                <Trash2 className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-base">Hapus Catatan Arus Kas</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Yakin ingin menghapus catatan transaksi arus kas ini dari jurnal keuangan?
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setDeletingCashFlowId(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
              >
                Batal
              </button>
              <button
                disabled={isDeletingCashFlow}
                onClick={async () => {
                  setIsDeletingCashFlow(true);
                  try {
                    await deleteCashFlow(deletingCashFlowId);
                    setCashFlowRefresh(value => value + 1);
                    setDeletingCashFlowId(null);
                  } catch (error) {
                    setCashFlowPageError(error instanceof Error ? error.message : String(error));
                  } finally {
                    setIsDeletingCashFlow(false);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold"
              >
                {isDeletingCashFlow ? 'Menghapus...' : 'Ya, Hapus Catatan'}
              </button>
            </div>
          </div>
        </div>
      </div>
      )}
    </div>
  );
};

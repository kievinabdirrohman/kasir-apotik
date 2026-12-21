import React, { useState } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { ReceiptModal } from './components/ReceiptModal';

const LoginView = React.lazy(() => import('./views/LoginView').then(module => ({ default: module.LoginView })));
const DashboardView = React.lazy(() => import('./views/DashboardView').then(module => ({ default: module.DashboardView })));
const MedicinesView = React.lazy(() => import('./views/MedicinesView').then(module => ({ default: module.MedicinesView })));
const CustomersView = React.lazy(() => import('./views/CustomersView').then(module => ({ default: module.CustomersView })));
const DoctorsView = React.lazy(() => import('./views/DoctorsView').then(module => ({ default: module.DoctorsView })));
const StockInView = React.lazy(() => import('./views/StockInView').then(module => ({ default: module.StockInView })));
const PosView = React.lazy(() => import('./views/PosView').then(module => ({ default: module.PosView })));
const TransactionsView = React.lazy(() => import('./views/TransactionsView').then(module => ({ default: module.TransactionsView })));
const ReportsView = React.lazy(() => import('./views/ReportsView').then(module => ({ default: module.ReportsView })));
const FinancesView = React.lazy(() => import('./views/FinancesView').then(module => ({ default: module.FinancesView })));
const UsersView = React.lazy(() => import('./views/UsersView').then(module => ({ default: module.UsersView })));
const SettingsView = React.lazy(() => import('./views/SettingsView').then(module => ({ default: module.SettingsView })));
const TutorialView = React.lazy(() => import('./views/TutorialView'));

const MainContent: React.FC = () => {
  const { currentUser, activeTab } = useApp();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // Requirement: Protection of all pages with authentication
  if (!currentUser) {
    return <LoginView />;
  }

  const renderActiveView = () => {
    switch (activeTab) {
      case 'dashboard':
        return <DashboardView />;
      case 'medicines':
        return <MedicinesView />;
      case 'customers':
        return <CustomersView />;
      case 'doctors':
        return <DoctorsView />;
      case 'stock-in':
        return <StockInView />;
      case 'pos':
        return <PosView />;
      case 'transactions':
        return <TransactionsView />;
      case 'reports':
        return <ReportsView initialTab="penjualan" />;
      case 'report-pajak-ppn':
        return <ReportsView initialTab="pajak_ppn" />;
      case 'report-obat':
        return <ReportsView initialTab="produk_obat" />;
      case 'report-non-obat':
        return <ReportsView initialTab="produk_non_obat" />;
      case 'finances':
        return <FinancesView />;
      case 'users':
        return <UsersView />;
      case 'settings':
        return <SettingsView />;
      case 'tutorial':
        return <TutorialView />;
      default:
        return <DashboardView />;
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col font-sans text-slate-800 antialiased selection:bg-emerald-500 selection:text-white">
      <div className="flex flex-1 min-h-0">
        {/* Responsive Sidebar */}
        <Sidebar isOpen={isSidebarOpen} onClose={() => setIsSidebarOpen(false)} />

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col min-w-0">
          <Header onToggleSidebar={() => setIsSidebarOpen(prev => !prev)} />

          <main className="flex-1 p-4 sm:p-6 lg:p-8 w-full overflow-y-auto">
            <React.Suspense fallback={<div role="status" className="py-8 text-center text-sm text-slate-500">Memuat halaman...</div>}>
              {renderActiveView()}
            </React.Suspense>
          </main>
        </div>
      </div>

      {/* Global Receipt Modal */}
      <ReceiptModal />
    </div>
  );
};

export default function App() {
  return (
    <AppProvider>
      <MainContent />
    </AppProvider>
  );
}

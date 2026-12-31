import React from 'react';
import { AppProvider } from './context/AppContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ChatProvider } from './context/ChatContext';
import { TransferProvider } from './context/TransferContext';
import { ClipboardProvider } from './context/ClipboardContext';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { ToastContainer } from './components/layout/ToastContainer';
import { ShopLandingView } from './components/shop/ShopLandingView';
import { ShopDashboardView } from './components/shop/ShopDashboardView';
import { ShopCustomerView } from './components/shop/ShopCustomerView';
import { SimpleChatPage } from './components/chat/SimpleChatPage';
import { AdminView } from './components/admin/AdminView';

const RootView: React.FC = () => {
  const { currentUser, loading, refreshUser } = useAuth();

  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const urlParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;

  const shopRouteMatch = cleanPath.match(/^\/s\/([^/]+)$/);
  const hasChatParam = Boolean(
    urlParams &&
      urlParams.get('mode') !== 'dropbox' &&
      (urlParams.get('code') || urlParams.get('to') || urlParams.get('user') || urlParams.get('flashId'))
  );

  let screen: React.ReactNode;

  if (shopRouteMatch) {
    screen = <ShopCustomerView slug={decodeURIComponent(shopRouteMatch[1])} />;
  } else if (cleanPath === '/admin') {
    screen = <AdminView />;
  } else if (cleanPath === '/chat' || cleanPath === '/pair' || hasChatParam) {
    screen = <SimpleChatPage />;
  } else if (loading) {
    screen = (
      <div className="min-h-screen w-full bg-[#F2F2F7] text-[#1C1C1E] flex items-center justify-center p-6">
        <div className="text-sm font-medium text-[#6E6E73]">Loading FlashLink X...</div>
      </div>
    );
  } else if (currentUser?.hasShop) {
    screen = <ShopDashboardView />;
  } else {
    screen = (
      <ShopLandingView
        onShopReady={() => {
          refreshUser();
        }}
      />
    );
  }

  return (
    <>
      {screen}
      <ToastContainer />
    </>
  );
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <AppProvider>
        <AuthProvider>
          <ChatProvider>
            <TransferProvider>
              <ClipboardProvider>
                <RootView />
              </ClipboardProvider>
            </TransferProvider>
          </ChatProvider>
        </AuthProvider>
      </AppProvider>
    </ErrorBoundary>
  );
};

export default App;

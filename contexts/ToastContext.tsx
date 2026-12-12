import React, { createContext, useState, useContext, useCallback, useMemo, ReactNode } from 'react';
import Toast from '../components/Toast';

export interface ToastOptions {
  /** 버튼 이름 (예: '되돌리기') */
  actionLabel?: string;
  onAction?: () => void;
  /** 표시 시간(ms). 기본 3000, 버튼이 있으면 6000 */
  duration?: number;
}

interface ToastContextType {
  showToast: (message: string, type?: 'success' | 'error', options?: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

export const useToast = () => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
};

interface ToastState {
  message: string;
  type: 'success' | 'error';
  visible: boolean;
  id: number;
  options?: ToastOptions;
}

// FIX: Made children prop optional to resolve typing error in App.tsx
export const ToastProvider = ({ children }: { children?: ReactNode }) => {
  const [toast, setToast] = useState<ToastState | null>(null);

  // [2026-11-01] 함수·값을 고정: 예전엔 토스트가 뜰 때마다 새 함수가 되어
  // showToast를 의존성으로 둔 화면(팀 관리 등)이 토스트마다 서버를 다시 불렀다
  const showToast = useCallback((message: string, type: 'success' | 'error' = 'success', options?: ToastOptions) => {
    const id = Date.now();
    setToast({ message, type, visible: true, id, options });
    const duration = options?.duration ?? (options?.onAction ? 6000 : 3000);
    setTimeout(() => {
      // Only clear if it's the same toast to prevent race conditions
      setToast(current => (current?.id === id ? null : current));
    }, duration);
  }, []);

  const closeToast = () => {
      setToast(null);
  }

  const value = useMemo(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast && toast.visible && (
        <Toast 
          // FIX: Removed 'key' prop. It's not needed for a single element and caused a type error.
          // The 'id' in the state is still used to prevent setTimeout race conditions.
          message={toast.message} 
          type={toast.type} 
          onClose={closeToast} 
          actionLabel={toast.options?.actionLabel}
          onAction={toast.options?.onAction}
        />
      )}
    </ToastContext.Provider>
  );
};

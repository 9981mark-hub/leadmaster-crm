import React, { createContext, useContext, useState, useCallback, useEffect, ReactNode } from 'react';
import CustomAlertModal, { AlertType } from '../components/common/CustomAlertModal';

export interface ConfirmDialogOptions {
  title: string;
  message?: string | ReactNode;
  type?: AlertType;
  variant?: 'default' | 'destructive' | 'danger';
  confirmText?: string;
  cancelText?: string;
  /** 2026-12-12 [KIRO]: 예전 화면들이 쓰던 이름. confirmText/cancelText와 같다 (전에는 무시돼서 '사용 중지' 같은 버튼이 '확인'으로 보였음) */
  confirmLabel?: string;
  cancelLabel?: string;
}

export interface PromptDialogOptions {
  title: string;
  message?: string | ReactNode;
  defaultValue?: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?: string;
  type?: AlertType;
}

interface ConfirmDialogContextType {
  confirm: (options: ConfirmDialogOptions | string) => Promise<boolean>;
  prompt: (options: PromptDialogOptions | string, defaultValue?: string) => Promise<string | null>;
}

const ConfirmDialogContext = createContext<ConfirmDialogContextType | undefined>(undefined);

export const useConfirmDialog = () => {
  const ctx = useContext(ConfirmDialogContext);
  if (!ctx) {
    throw new Error('useConfirmDialog must be used within a ConfirmDialogProvider');
  }
  return ctx;
};

export const ConfirmDialogProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [dialogState, setDialogState] = useState<{
    isOpen: boolean;
    title: string;
    message?: string | ReactNode;
    type?: AlertType;
    confirmText?: string;
    cancelText?: string;
    showInput?: boolean;
    inputPlaceholder?: string;
    resolve?: (value: boolean) => void;
    resolvePrompt?: (value: string | null) => void;
  }>({
    isOpen: false,
    title: ''
  });
  const [promptValue, setPromptValue] = useState('');

  useEffect(() => {
    const handleSystemAlert = (e: Event) => {
      const detail = (e as CustomEvent<{ title?: string; message: string; type?: AlertType }>).detail;
      if (!detail?.message) return;
      setDialogState({
        isOpen: true,
        title: detail.title || '안내',
        message: detail.message,
        type: detail.type || 'error',
        confirmText: '확인',
        cancelText: undefined,
        showInput: false,
      });
    };
    const handleSystemConfirm = (e: Event) => {
      const detail = (e as CustomEvent<{
        title?: string;
        message: string;
        type?: AlertType;
        confirmText?: string;
        cancelText?: string;
        resolve?: (ok: boolean) => void;
      }>).detail;
      if (!detail?.message || !detail.resolve) return;
      setDialogState({
        isOpen: true,
        title: detail.title || '확인 요청',
        message: detail.message,
        type: detail.type || 'warning',
        confirmText: detail.confirmText || '확인',
        cancelText: detail.cancelText || '취소',
        showInput: false,
        resolve: detail.resolve,
      });
    };
    window.addEventListener('lm:system-alert', handleSystemAlert);
    window.addEventListener('lm:system-confirm', handleSystemConfirm);
    return () => {
      window.removeEventListener('lm:system-alert', handleSystemAlert);
      window.removeEventListener('lm:system-confirm', handleSystemConfirm);
    };
  }, []);

  const confirm = useCallback((options: ConfirmDialogOptions | string): Promise<boolean> => {
    return new Promise((resolve) => {
      if (typeof options === 'string') {
        setDialogState({
          isOpen: true,
          title: '확인 요청',
          message: options,
          type: 'warning',
          confirmText: '확인',
          cancelText: '취소',
          showInput: false,
          resolve
        });
      } else {
        const resolvedType: AlertType = options.type || (
          options.variant === 'destructive' || options.variant === 'danger'
            ? 'error'
            : options.variant === 'default'
            ? 'info'
            : 'warning'
        );
        setDialogState({
          isOpen: true,
          title: options.title,
          message: options.message,
          type: resolvedType,
          confirmText: options.confirmText || options.confirmLabel || '확인',
          cancelText: options.cancelText !== undefined ? options.cancelText : (options.cancelLabel !== undefined ? options.cancelLabel : '취소'),
          showInput: false,
          resolve
        });
      }
    });
  }, []);

  const prompt = useCallback((options: PromptDialogOptions | string, defaultValue = ''): Promise<string | null> => {
    return new Promise((resolvePrompt) => {
      if (typeof options === 'string') {
        setPromptValue(defaultValue);
        setDialogState({
          isOpen: true,
          title: '입력 요청',
          message: options,
          type: 'info',
          confirmText: '확인',
          cancelText: '취소',
          showInput: true,
          resolvePrompt
        });
      } else {
        setPromptValue(options.defaultValue ?? defaultValue);
        setDialogState({
          isOpen: true,
          title: options.title,
          message: options.message,
          type: options.type || 'info',
          confirmText: options.confirmText || '확인',
          cancelText: options.cancelText !== undefined ? options.cancelText : '취소',
          showInput: true,
          inputPlaceholder: options.placeholder,
          resolvePrompt
        });
      }
    });
  }, []);

  const handleClose = () => {
    if (dialogState.resolve) {
      dialogState.resolve(false);
    }
    if (dialogState.resolvePrompt) {
      dialogState.resolvePrompt(null);
    }
    setDialogState(prev => ({ ...prev, isOpen: false, resolve: undefined, resolvePrompt: undefined }));
  };

  const handleConfirm = () => {
    if (dialogState.resolve) {
      dialogState.resolve(true);
    }
    if (dialogState.resolvePrompt) {
      dialogState.resolvePrompt(promptValue);
    }
    setDialogState(prev => ({ ...prev, isOpen: false, resolve: undefined, resolvePrompt: undefined }));
  };

  return (
    <ConfirmDialogContext.Provider value={{ confirm, prompt }}>
      {children}
      {dialogState.isOpen && (
        <CustomAlertModal
          isOpen={dialogState.isOpen}
          onClose={handleClose}
          title={dialogState.title}
          message={dialogState.message}
          type={dialogState.type}
          confirmText={dialogState.confirmText}
          cancelText={dialogState.cancelText}
          showInput={dialogState.showInput}
          inputValue={promptValue}
          onInputChange={setPromptValue}
          inputPlaceholder={dialogState.inputPlaceholder}
          onConfirm={handleConfirm}
        />
      )}
    </ConfirmDialogContext.Provider>
  );
};

export default ConfirmDialogProvider;

import React from 'react';
import { CheckCircle, AlertTriangle, X } from 'lucide-react';

interface ToastProps {
  message: string;
  type: 'success' | 'error';
  onClose: () => void;
  /** 2026-12-12 [KIRO]: [되돌리기] 같은 버튼 (상태 변경 되돌리기 등) */
  actionLabel?: string;
  onAction?: () => void;
}

// 2026-12-12 [KIRO]: 폰에서는 화면 위쪽에 폭에 맞춰 띄운다 (전에는 하단 메뉴·행동 바를 덮었음)
export default function Toast({ message, type, onClose, actionLabel, onAction }: ToastProps) {
  const isSuccess = type === 'success';
  const bgColor = isSuccess ? 'bg-green-600' : 'bg-red-600';
  const Icon = isSuccess ? CheckCircle : AlertTriangle;

  return (
    <div
      className={`fixed z-[60] left-3 right-3 top-[calc(env(safe-area-inset-top)+0.75rem)] md:top-auto md:left-auto md:right-5 md:bottom-5 md:max-w-md flex items-center justify-between gap-3 p-4 rounded-lg shadow-lg text-white ${bgColor} animate-fade-in-up`}
      role={isSuccess ? 'status' : 'alert'}
      aria-live={isSuccess ? 'polite' : 'assertive'}
    >
      <div className="flex items-center min-w-0">
        <Icon size={20} className="mr-3 shrink-0" aria-hidden="true" />
        <span className="font-medium text-sm break-words">{message}</span>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        {actionLabel && onAction && (
          <button
            type="button"
            onClick={() => { onAction(); onClose(); }}
            className="px-3 h-9 rounded-md bg-white/20 hover:bg-white/30 text-sm font-bold transition-colors"
          >
            {actionLabel}
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="알림 닫기" className="-mr-1 w-9 h-9 flex items-center justify-center rounded-full hover:bg-white/20 transition-colors">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

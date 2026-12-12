import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { quickSlots } from './CaseDetailHeader';
import { useTypingOnPhone } from '../../utils/useTypingOnPhone';

interface Props {
    status: string;
    missedCallCount?: number;
    /** 부재 상태일 때: 부재 1회 더 */
    onMissedCallIncrement: () => void;
    /** 부재 상태가 아닐 때: 상태를 부재로 */
    onChangeToMissed: () => void;
    onAddCallReminder: (datetime: string, label: string) => void;
    onDeliverClick: () => void;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * 폰 전용 리드 상세 하단 행동 바 [부재][다음 통화][사무실 전달] (2026-12-12 [KIRO] 대표님 결정)
 * - 헤더 버튼 줄은 고객 정보를 가려서 폰에서 숨겼으므로(2026-11-02), 엄지가 닿는 화면 맨 아래에 둔다.
 * - PC(md 이상)에는 그리지 않는다. 글자 입력 중(키보드)에는 숨긴다.
 */
export const MobileCaseActionBar: React.FC<Props> = ({
    status, missedCallCount, onMissedCallIncrement, onChangeToMissed, onAddCallReminder, onDeliverClick,
}) => {
    const typing = useTypingOnPhone();
    const [sheetOpen, setSheetOpen] = useState(false);
    const [customAt, setCustomAt] = useState('');
    const missedStatus = (typeof localStorage !== 'undefined' && localStorage.getItem('lm_missedStatus')) || '부재';
    const isMissed = status === missedStatus;

    useEffect(() => {
        if (!sheetOpen) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSheetOpen(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [sheetOpen]);

    const openSheet = () => {
        const d = new Date(Date.now() + 60 * 60_000);
        d.setMinutes(Math.ceil(d.getMinutes() / 10) * 10, 0, 0);
        setCustomAt(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
        setSheetOpen(true);
    };

    const btn = 'flex-1 h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 text-xs font-bold border transition-colors active:scale-[0.98]';

    return (
        <>
            <div
                className={`md:hidden fixed left-0 right-0 z-30 px-3 py-2 bg-card/95 backdrop-blur-md border-t border-border shadow-[0_-4px_12px_rgba(0,0,0,0.06)] bottom-[calc(3.5rem+max(env(safe-area-inset-bottom),0.75rem))] ${typing ? 'hidden' : ''}`}
                role="toolbar"
                aria-label="리드 빠른 처리"
            >
                <div className="flex gap-2">
                    <button
                        type="button"
                        onClick={() => (isMissed ? onMissedCallIncrement() : onChangeToMissed())}
                        className={`${btn} bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300`}
                    >
                        <span className="text-base leading-none" aria-hidden="true">📵</span>
                        <span>{isMissed ? `부재 +1 (${missedCallCount || 0}회)` : '부재'}</span>
                    </button>
                    <button
                        type="button"
                        onClick={openSheet}
                        className={`${btn} bg-muted/60 border-border text-foreground`}
                    >
                        <span className="text-base leading-none" aria-hidden="true">⏰</span>
                        <span>다음 통화</span>
                    </button>
                    <button
                        type="button"
                        onClick={onDeliverClick}
                        className={`${btn} bg-primary border-primary text-primary-foreground`}
                    >
                        <span className="text-base leading-none" aria-hidden="true">✈️</span>
                        <span>사무실 전달</span>
                    </button>
                </div>
            </div>

            {sheetOpen && createPortal(
                <div className="md:hidden fixed inset-0 z-[100] bg-black/50 flex items-end overscroll-contain" onClick={() => setSheetOpen(false)}>
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-label="다음 통화 예약"
                        className="w-full bg-card text-card-foreground rounded-t-3xl shadow-2xl pb-safe max-h-[90vh] overflow-y-auto"
                        onClick={e => e.stopPropagation()}
                    >
                        <div className="pt-2 flex justify-center" aria-hidden="true">
                            <span className="w-10 h-1.5 rounded-full bg-muted-foreground/30" />
                        </div>
                        <div className="px-4 pt-2 pb-3 flex items-center justify-between border-b border-border">
                            <h3 className="text-base font-bold">⏰ 다음 통화 예약</h3>
                            <button type="button" onClick={() => setSheetOpen(false)} aria-label="닫기" className="w-10 h-10 flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted">
                                <X size={20} aria-hidden="true" />
                            </button>
                        </div>
                        <div className="p-4 space-y-2">
                            {quickSlots().map(s => (
                                <button
                                    key={s.label}
                                    type="button"
                                    onClick={() => { onAddCallReminder(s.at, s.label); setSheetOpen(false); }}
                                    className="w-full h-12 px-4 rounded-xl border border-border bg-muted/40 flex items-center justify-between text-sm font-semibold"
                                >
                                    <span>{s.label}</span>
                                    <span className="text-muted-foreground tabular-nums font-normal">{s.at.slice(5)}</span>
                                </button>
                            ))}
                            <div className="pt-2 space-y-2">
                                <label htmlFor="lm-next-call-at" className="block text-sm font-semibold text-foreground">다른 시각</label>
                                <div className="flex gap-2">
                                    <input
                                        id="lm-next-call-at"
                                        type="datetime-local"
                                        value={customAt}
                                        onChange={e => setCustomAt(e.target.value)}
                                        className="flex-1 min-w-0 h-12 px-3 rounded-xl border border-input bg-card text-foreground text-base"
                                    />
                                    <button
                                        type="button"
                                        disabled={!customAt}
                                        onClick={() => {
                                            if (!customAt) return;
                                            onAddCallReminder(customAt.replace('T', ' '), '선택한 시각');
                                            setSheetOpen(false);
                                        }}
                                        className="h-12 px-4 rounded-xl bg-primary text-primary-foreground text-sm font-bold disabled:opacity-40"
                                    >
                                        예약
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </>
    );
};

import React, { useEffect, useState, useMemo } from 'react';
import { Command } from 'cmdk';
import { useNavigate } from 'react-router-dom';
import { fetchCases, fetchStatuses, updateCase } from '../services/api';
import { Case } from '../types';
import { Search, Calculator, Calendar, User, Phone, FileText, Zap, ChevronRight, CheckCircle, X, ArrowLeft } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useToast } from '../contexts/ToastContext';

interface CommandPaletteProps {
    /** 바깥 버튼(⌘)으로 열 때. 없으면 Ctrl+K로만 연다 */
    isOpen?: boolean;
    onClose?: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ isOpen, onClose }) => {
    const [open, setOpenRaw] = useState(false);
    // [2026-11-02] 예전엔 isOpen을 안 받아서 상세 화면 ⌘ 버튼이 아무 반응이 없었다. 닫힐 때 바깥에도 알린다
    const setOpen = (v: boolean | ((o: boolean) => boolean)) => {
        setOpenRaw(prev => {
            const next = typeof v === 'function' ? v(prev) : v;
            if (prev && !next) setTimeout(() => onClose?.(), 0);
            return next;
        });
    };
    useEffect(() => {
        if (isOpen) {
            setPage('root');
            setSearch('');
            setOpenRaw(true);
        }
    }, [isOpen]);
    // ESC로 닫기 (아래 안내 문구대로)
    useEffect(() => {
        if (!open) return;
        const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); } };
        document.addEventListener('keydown', esc);
        return () => document.removeEventListener('keydown', esc);
    }, [open]);
    const [cases, setCases] = useState<Case[]>([]);
    const [statuses, setStatuses] = useState<string[]>([]);
    const [page, setPage] = useState<'root' | 'status-case-select' | 'status-select'>('root');
    const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
    const [search, setSearch] = useState('');

    const navigate = useNavigate();
    const { showToast } = useToast();

    // 2026-12-12 [KIRO] 대표님 지적: 폰에서 검색 창을 열면 닫을 방법이 없었다 (ESC·Bksp 안내만 있음)
    // → 폰 뒤로 가기 버튼으로 한 단계 뒤로, 첫 화면에서는 닫기. 라우터가 보는 기록(idx·key)은 그대로 복사해 둔다
    const pageRef = React.useRef(page);
    pageRef.current = page;
    const pushedRef = React.useRef(false);
    useEffect(() => {
        if (!open) return;
        if (!pushedRef.current) {
            window.history.pushState({ ...(window.history.state || {}), lmPalette: true }, '');
            pushedRef.current = true;
        }
        const onPop = () => {
            pushedRef.current = false;
            const p = pageRef.current;
            if (p === 'status-select' || p === 'status-case-select') {
                setPage(p === 'status-select' ? 'status-case-select' : 'root');
                setSearch('');
                window.history.pushState({ ...(window.history.state || {}), lmPalette: true }, '');
                pushedRef.current = true;
            } else {
                setOpen(false);
            }
        };
        window.addEventListener('popstate', onPop);
        return () => window.removeEventListener('popstate', onPop);
    }, [open]);
    // 화면 버튼으로 닫을 때는 넣어 둔 기록 한 칸을 빼 준다 (안 빼면 뒤로 가기를 한 번 더 눌러야 함)
    useEffect(() => {
        if (open || !pushedRef.current) return;
        pushedRef.current = false;
        if (window.history.state?.lmPalette) window.history.back();
    }, [open]);

    const goBackStep = () => {
        if (page === 'status-select') { setPage('status-case-select'); setSearch(''); }
        else if (page === 'status-case-select') { setPage('root'); setSearch(''); }
        else setOpen(false);
    };

    // Toggle with Cmd+K or Ctrl+K
    useEffect(() => {
        const down = (e: KeyboardEvent) => {
            if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                setOpen((open) => {
                    if (!open) {
                        setPage('root');
                        setSearch('');
                    }
                    return !open;
                });
            }
        };
        document.addEventListener('keydown', down);
        return () => document.removeEventListener('keydown', down);
    }, []);

    // Fetch data when opening
    useEffect(() => {
        if (open) {
            fetchCases().then(setCases);
            fetchStatuses().then(setStatuses);
        }
    }, [open]);

    const runCommand = (command: () => void) => {
        setOpen(false);
        command();
    };
    /** 페이지 이동: 검색 창이 넣어 둔 기록 칸을 새 페이지로 바꿔 끼운다 (뒤로 가기 한 번에 이전 화면) */
    const go = (path: string) => {
        const replace = pushedRef.current && !!window.history.state?.lmPalette;
        pushedRef.current = false;
        runCommand(() => navigate(path, { replace }));
    };

    const handleStatusUpdate = async (newStatus: string) => {
        if (!selectedCaseId) return;

        // Optimistic UI update for local list (optional but good for UX if checking again)
        const caseToUpdate = cases.find(c => c.caseId === selectedCaseId);
        const oldStatus = caseToUpdate?.status;

        try {
            await updateCase(selectedCaseId, { status: newStatus });
            showToast(`${caseToUpdate?.customerName}님의 상태가 ${newStatus}(으)로 변경되었습니다.`, 'success');
            setOpen(false);
            setPage('root');
            // Refresh cases in background
            fetchCases().then(setCases);
        } catch (error) {
            console.error("Failed to update status", error);
            showToast('상태 변경에 실패했습니다.', 'error');
        }
    };

    // Filter cases for sub-pages to allow searching within the context
    const filteredCases = useMemo(() => {
        if (!search) return cases;
        const lower = search.toLowerCase();
        return cases.filter(c =>
            c.customerName.toLowerCase().includes(lower) ||
            c.phone.includes(lower)
        );
    }, [cases, search]);

    if (!open) return null;

    return (
        <AnimatePresence>
            {open && (
                <div className="fixed inset-0 z-[70] flex items-stretch md:items-center justify-center p-0 md:p-4 bg-black/50 md:backdrop-blur-sm overscroll-contain" onClick={() => setOpen(false)}>
                    <motion.div
                        onClick={e => e.stopPropagation()}
                        initial={{ opacity: 0, scale: 0.96, y: -8 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: -8 }}
                        transition={{ duration: 0.15 }}
                        role="dialog"
                        aria-modal="true"
                        aria-label="검색"
                        className="w-full md:max-w-2xl h-full md:h-auto bg-card text-card-foreground md:rounded-2xl shadow-2xl md:border border-border overflow-hidden flex flex-col pt-safe md:pt-0"
                    >
                        <Command
                            className="w-full flex-1 min-h-0 flex flex-col"
                            onKeyDown={(e) => {
                                if (e.key === 'Backspace' && !search) {
                                    e.preventDefault();
                                    if (page === 'status-select') setPage('status-case-select');
                                    if (page === 'status-case-select') setPage('root');
                                }
                            }}
                        >
                            <div className="flex items-center border-b border-border px-2 md:px-4 py-0.5 bg-card shrink-0">
                                {/* 폰: 항상 보이는 뒤로 버튼 (첫 화면에서는 닫기) */}
                                <button
                                    type="button"
                                    onClick={goBackStep}
                                    aria-label={page === 'root' ? '검색 닫기' : '뒤로'}
                                    className="md:hidden mr-1 w-10 h-10 flex items-center justify-center rounded-lg text-foreground hover:bg-muted shrink-0"
                                >
                                    <ArrowLeft size={20} aria-hidden="true" />
                                </button>
                                {page !== 'root' && (
                                    <button
                                        type="button"
                                        onClick={goBackStep}
                                        aria-label="뒤로"
                                        className="hidden md:block mr-2 p-1.5 hover:bg-muted text-muted-foreground hover:text-foreground rounded-lg transition-colors cursor-pointer"
                                    >
                                        <ChevronLeftIcon />
                                    </button>
                                )}
                                <Search className="hidden md:block w-5 h-5 text-muted-foreground mr-3 shrink-0" aria-hidden="true" />
                                <Command.Input
                                    value={search}
                                    onValueChange={setSearch}
                                    className="w-full min-w-0 py-4 text-base md:text-sm bg-transparent outline-none text-foreground placeholder:text-muted-foreground font-sans"
                                    placeholder={
                                        page === 'root' ? "고객 이름·번호·기능 검색…" :
                                            page === 'status-case-select' ? "상태를 바꿀 고객 검색…" :
                                                "바꿀 상태 선택…"
                                    }
                                />
                                <button
                                    type="button"
                                    onClick={() => setOpen(false)}
                                    aria-label="검색 닫기"
                                    className="ml-1 w-10 h-10 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted shrink-0"
                                >
                                    <X size={20} aria-hidden="true" />
                                </button>
                            </div>
                            <Command.List className="flex-1 min-h-0 md:flex-none md:max-h-[60vh] overflow-y-auto overscroll-contain p-2.5 scrollbar-hide space-y-1">
                                <Command.Empty className="py-12 text-center text-sm text-muted-foreground">검색 결과가 없습니다.</Command.Empty>

                                {page === 'root' && (
                                    <>
                                        <Command.Group heading="빠른 실행" className="text-xs font-semibold text-muted-foreground mb-1 px-2">
                                            <Command.Item
                                                onSelect={() => {
                                                    setPage('status-case-select');
                                                    setSearch('');
                                                }}
                                                className="group flex items-center gap-3 p-3 md:p-2.5 min-h-[52px] md:min-h-0 rounded-lg cursor-pointer transition-colors text-foreground hover:bg-muted/50 data-[selected=true]:bg-primary/15 data-[selected=true]:text-primary border border-transparent data-[selected=true]:border-primary/25"
                                            >
                                                <div className="w-7 h-7 rounded-md bg-amber-500/10 text-amber-500 border border-amber-500/20 flex items-center justify-center shrink-0">
                                                    <Zap size={15} />
                                                </div>
                                                <div className="flex flex-col min-w-0">
                                                    <span className="text-sm font-medium">상태 빠른 변경</span>
                                                    <span className="text-xs text-muted-foreground">고객을 골라 상태를 바로 바꿉니다</span>
                                                </div>
                                                <ChevronRight className="ml-auto w-4 h-4 text-muted-foreground" />
                                            </Command.Item>
                                        </Command.Group>

                                        <Command.Group heading="페이지 이동" className="text-xs font-semibold text-muted-foreground mb-1 px-2 mt-2">
                                            <Command.Item
                                                onSelect={() => go('/')}
                                                className="group flex items-center gap-3 p-3 md:p-2.5 min-h-[52px] md:min-h-0 rounded-lg cursor-pointer transition-colors text-foreground hover:bg-muted/50 data-[selected=true]:bg-primary/15 data-[selected=true]:text-primary border border-transparent data-[selected=true]:border-primary/25"
                                            >
                                                <div className="w-7 h-7 rounded-md bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
                                                    <Calculator size={15} />
                                                </div>
                                                <span className="text-sm font-medium">홈</span>
                                            </Command.Item>
                                            <Command.Item
                                                onSelect={() => go('/cases')}
                                                className="group flex items-center gap-3 p-3 md:p-2.5 min-h-[52px] md:min-h-0 rounded-lg cursor-pointer transition-colors text-foreground hover:bg-muted/50 data-[selected=true]:bg-primary/15 data-[selected=true]:text-primary border border-transparent data-[selected=true]:border-primary/25"
                                            >
                                                <div className="w-7 h-7 rounded-md bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 flex items-center justify-center shrink-0">
                                                    <FileText size={15} />
                                                </div>
                                                <span className="text-sm font-medium">리드 관리</span>
                                            </Command.Item>
                                            <Command.Item
                                                onSelect={() => go('/new')}
                                                className="group flex items-center gap-3 p-3 md:p-2.5 min-h-[52px] md:min-h-0 rounded-lg cursor-pointer transition-colors text-foreground hover:bg-muted/50 data-[selected=true]:bg-primary/15 data-[selected=true]:text-primary border border-transparent data-[selected=true]:border-primary/25"
                                            >
                                                <div className="w-7 h-7 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center justify-center shrink-0">
                                                    <User size={15} />
                                                </div>
                                                <span className="text-sm font-medium">새 리드 등록</span>
                                            </Command.Item>
                                        </Command.Group>

                                        <Command.Group heading="최근 고객" className="text-xs font-semibold text-muted-foreground mb-1 px-2 mt-2">
                                            {cases.slice(0, 5).map(c => (
                                                <Command.Item
                                                    key={c.caseId}
                                                    onSelect={() => go(`/case/${c.caseId}`)}
                                                    className="group flex items-center gap-3 p-3 md:p-2.5 min-h-[52px] md:min-h-0 rounded-lg cursor-pointer transition-colors text-foreground hover:bg-muted/50 data-[selected=true]:bg-primary/15 data-[selected=true]:text-primary border border-transparent data-[selected=true]:border-primary/25"
                                                >
                                                    <div className="w-7 h-7 rounded-md bg-muted text-muted-foreground border border-border flex items-center justify-center shrink-0">
                                                        <User size={15} />
                                                    </div>
                                                    <div className="flex flex-col min-w-0">
                                                        <span className="text-sm font-medium">{c.customerName}</span>
                                                        <span className="text-xs text-muted-foreground font-mono">{c.phone} · {c.status}</span>
                                                    </div>
                                                </Command.Item>
                                            ))}
                                        </Command.Group>
                                    </>
                                )}

                                {page === 'status-case-select' && (
                                    <Command.Group heading="고객 선택 (상태 변경)" className="text-xs font-semibold text-muted-foreground mb-1 px-2">
                                        {filteredCases.slice(0, 20).map(c => (
                                            <Command.Item
                                                key={'status-' + c.caseId}
                                                onSelect={() => {
                                                    setSelectedCaseId(c.caseId);
                                                    setPage('status-select');
                                                    setSearch('');
                                                }}
                                                className="group flex items-center gap-3 p-3 md:p-2.5 min-h-[52px] md:min-h-0 rounded-lg cursor-pointer transition-colors text-foreground hover:bg-muted/50 data-[selected=true]:bg-primary/15 data-[selected=true]:text-primary border border-transparent data-[selected=true]:border-primary/25"
                                            >
                                                <div className="w-7 h-7 rounded-md bg-muted text-muted-foreground border border-border flex items-center justify-center shrink-0">
                                                    <User size={15} />
                                                </div>
                                                <div className="flex flex-col min-w-0">
                                                    <span className="text-sm font-medium">{c.customerName}</span>
                                                    <span className="text-xs text-muted-foreground font-mono">{c.phone} · 현재: {c.status}</span>
                                                </div>
                                                <ChevronRight className="ml-auto w-4 h-4 text-muted-foreground" />
                                            </Command.Item>
                                        ))}
                                    </Command.Group>
                                )}

                                {page === 'status-select' && (
                                    <Command.Group heading="변경할 상태 선택" className="text-xs font-semibold text-muted-foreground mb-1 px-2">
                                        {statuses.filter(s => s !== '휴지통').map(status => (
                                            <Command.Item
                                                key={status}
                                                onSelect={() => handleStatusUpdate(status)}
                                                className="group flex items-center gap-3 p-3 md:p-2.5 min-h-[52px] md:min-h-0 rounded-lg cursor-pointer transition-colors text-foreground hover:bg-muted/50 data-[selected=true]:bg-primary/15 data-[selected=true]:text-primary border border-transparent data-[selected=true]:border-primary/25"
                                            >
                                                <div className="w-7 h-7 rounded-md bg-primary/10 text-primary border border-primary/20 flex items-center justify-center shrink-0">
                                                    <CheckCircle size={15} />
                                                </div>
                                                <span className="text-sm font-medium">{status}</span>
                                            </Command.Item>
                                        ))}
                                    </Command.Group>
                                )}

                            </Command.List>
                            <div className="hidden md:flex border-t border-border p-2.5 px-4 justify-between items-center text-xs text-muted-foreground bg-muted/30 font-mono">
                                <span className="flex items-center gap-1.5"><kbd className="px-1.5 py-0.5 rounded bg-muted border border-border text-2xs font-semibold">↵</kbd> 선택</span>
                                <span className="flex items-center gap-1.5"><kbd className="px-1.5 py-0.5 rounded bg-muted border border-border text-2xs font-semibold">↑↓</kbd> 이동</span>
                                <span className="flex items-center gap-1.5"><kbd className="px-1.5 py-0.5 rounded bg-muted border border-border text-2xs font-semibold">Bksp</kbd> 뒤로</span>
                                <span className="flex items-center gap-1.5"><kbd className="px-1.5 py-0.5 rounded bg-muted border border-border text-2xs font-semibold">ESC</kbd> 닫기</span>
                            </div>
                        </Command>
                    </motion.div>
                </div>
            )}
        </AnimatePresence>
    );
};

const ChevronLeftIcon = () => (
    <svg width="15" height="15" viewBox="0 0 15 15" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-4 h-4"><path d="M8.84182 3.13514C9.04327 3.32401 9.05348 3.64042 8.86462 3.84188L5.43521 7.49991L8.86462 11.1579C9.05348 11.3594 9.04327 11.6758 8.84182 11.8647C8.64036 12.0535 8.32394 12.0433 8.13508 11.8419L4.38508 7.84188C4.20477 7.64955 4.20477 7.35027 4.38508 7.15794L8.13508 3.15794C8.32394 2.95648 8.64036 2.94628 8.84182 3.13514Z" fill="currentColor" fillRule="evenodd" clipRule="evenodd"></path></svg>
);

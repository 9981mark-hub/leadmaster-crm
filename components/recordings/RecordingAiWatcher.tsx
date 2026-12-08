// 2026-12-08 [KIRO]: 내 통화 녹음의 AI 정리 진행 상황 알림 (화면 왼쪽 아래 카드)
//   업로드됨·대기·정리 중 → "AI 정리 중" / 완료 → "AI 요약 완료 [보기]" / 실패 → "다시 정리 필요"
// 내 최근 30분 녹음의 상태 칸만 가볍게 확인한다 (정리 중일 때 6초, 평소 30초, 화면이 보일 때만).
// 녹음 행 전체(대화록 등)를 받지 않으므로 전송량이 작다.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, Loader2, AlertTriangle, X, Sparkles } from 'lucide-react';
import { supabase } from '../../services/supabase';

type Phase = 'working' | 'done' | 'failed';
interface Card { id: string; caseId: string; name: string; phase: Phase; at: number; }

const WORKING = new Set(['uploaded', 'queued', 'processing']);
const SEEN_KEY = (uid: string) => `lm_rec_ai_seen_${uid}`;

const loadSeen = (uid: string): Set<string> => {
  try { return new Set(JSON.parse(sessionStorage.getItem(SEEN_KEY(uid)) || '[]')); } catch { return new Set(); }
};
const saveSeen = (uid: string, s: Set<string>) => {
  try { sessionStorage.setItem(SEEN_KEY(uid), JSON.stringify(Array.from(s).slice(-50))); } catch { /* ignore */ }
};

export default function RecordingAiWatcher({ userId }: { userId?: string }) {
  const navigate = useNavigate();
  const [cards, setCards] = useState<Card[]>([]);
  const knownRef = useRef<Map<string, string>>(new Map());
  const namesRef = useRef<Map<string, string>>(new Map());
  const firstRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const poll = useCallback(async (): Promise<boolean> => {
    if (!supabase || !userId) return false;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return false;
    const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data, error } = await supabase
      .from('call_recordings')
      .select('id, case_id, status, created_at')
      .eq('user_id', userId)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(10);
    if (error || !data) return false;

    const missing = Array.from(new Set(data.map(r => r.case_id).filter(id => id && !namesRef.current.has(id))));
    if (missing.length) {
      const { data: cs } = await supabase.from('cases').select('case_id, customer_name').in('case_id', missing);
      (cs || []).forEach((c: any) => namesRef.current.set(c.case_id, c.customer_name || '고객'));
    }

    const seen = loadSeen(userId);
    const first = firstRef.current;
    firstRef.current = false;
    let anyWorking = false;

    setCards(prev => {
      const next = [...prev];
      for (const r of data) {
        const status = String(r.status || '');
        const before = knownRef.current.get(r.id);
        knownRef.current.set(r.id, status);
        const name = namesRef.current.get(r.case_id) || '고객';
        const idx = next.findIndex(c => c.id === r.id);
        if (WORKING.has(status)) {
          anyWorking = true;
          if (idx < 0 && !seen.has(r.id)) next.unshift({ id: r.id, caseId: r.case_id, name, phase: 'working', at: Date.now() });
          continue;
        }
        if (status === 'done' || status === 'failed') {
          if (seen.has(r.id)) continue;
          // 처음 화면을 열었을 때 이미 끝나 있던 녹음은 알리지 않는다
          const watchedTransition = (before && WORKING.has(before)) || idx >= 0 || (!first && !before);
          seen.add(r.id);
          if (!watchedTransition) continue;
          const card: Card = { id: r.id, caseId: r.case_id, name, phase: status === 'done' ? 'done' : 'failed', at: Date.now() };
          if (idx >= 0) next[idx] = card; else next.unshift(card);
          continue;
        }
        // 짧은 통화 등으로 건너뛴 녹음은 카드 제거
        if (idx >= 0) next.splice(idx, 1);
      }
      saveSeen(userId, seen);
      // 끝난 카드는 90초 뒤 자동으로 닫힘
      return next.filter(c => c.phase === 'working' || Date.now() - c.at < 90_000).slice(0, 3);
    });
    return anyWorking;
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    const loop = async () => {
      let working = false;
      try { working = await poll(); } catch { /* 다음 차례에 다시 */ }
      if (stopped) return;
      timerRef.current = setTimeout(loop, working ? 6000 : 30000);
    };
    loop();
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (timerRef.current) clearTimeout(timerRef.current);
      loop();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userId, poll]);

  if (!cards.length) return null;
  const close = (id: string) => setCards(prev => prev.filter(c => c.id !== id));
  const open = (c: Card) => {
    close(c.id);
    navigate(`/case/${c.caseId}?tab=recordings`);
  };

  return (
    <div className="fixed left-3 bottom-20 md:bottom-4 z-40 flex flex-col gap-2 w-[min(340px,calc(100vw-1.5rem))]">
      {cards.map(c => (
        <div key={c.id} className={`rounded-xl border shadow-lg px-3.5 py-3 flex items-start gap-2.5 text-xs bg-card text-card-foreground ${
          c.phase === 'done' ? 'border-emerald-500/40' : c.phase === 'failed' ? 'border-rose-500/40' : 'border-indigo-500/40'
        }`}>
          <div className="shrink-0 mt-0.5">
            {c.phase === 'working' && <Loader2 size={16} className="animate-spin text-indigo-500" />}
            {c.phase === 'done' && <CheckCircle2 size={16} className="text-emerald-500" />}
            {c.phase === 'failed' && <AlertTriangle size={16} className="text-rose-500" />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="font-bold text-foreground truncate">
              {c.phase === 'working' && <>{c.name} 통화 · AI 정리 중…</>}
              {c.phase === 'done' && <>{c.name} 통화 · AI 요약 완료</>}
              {c.phase === 'failed' && <>{c.name} 통화 · AI 정리 실패</>}
            </div>
            <div className="text-muted-foreground mt-0.5 leading-relaxed">
              {c.phase === 'working' && '녹음이 올라왔습니다. 보통 10초~1분 안에 끝납니다.'}
              {c.phase === 'done' && '요약·대화록이 리드에 저장됐습니다.'}
              {c.phase === 'failed' && "리드 상세 '통화 녹음·AI'에서 다시 정리할 수 있습니다."}
            </div>
            {c.phase !== 'working' && (
              <button type="button" onClick={() => open(c)}
                className="mt-2 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-primary-foreground font-semibold hover:bg-primary/90">
                <Sparkles size={12} /> {c.phase === 'done' ? '요약 보기' : '열기'}
              </button>
            )}
          </div>
          <button type="button" onClick={() => close(c.id)} className="shrink-0 p-0.5 rounded hover:bg-muted text-muted-foreground" title="닫기">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

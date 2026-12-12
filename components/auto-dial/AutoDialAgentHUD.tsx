/**
 * components/auto-dial/AutoDialAgentHUD.tsx
 * 상담원 전용 무사고 몰입형 런타임 HUD (Zero-Click Auto-Dialer HUD)
 * 
 * 상담원의 인지 부하 0%를 위해 리스트 선택을 완전히 배제하고,
 * 통화 종료 시 7초 카운트다운 후 원클릭 결과 저장과 함께 강제 자동 발신이 이어지는 초밀착 런타임입니다.
 */
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  PhoneCall, Phone, PhoneOff, PhoneMissed, Clock,
  CheckCircle2, XCircle, AlertCircle, ArrowLeft,
  Coffee, Play, Pause, Smartphone, FileText, ChevronRight,
  ShieldCheck, Volume2
} from 'lucide-react';
import { useToast } from '../../contexts/ToastContext';
import { useAuth } from '../../contexts/AuthContext';
import { supabase } from '../../services/supabase';
import { Case } from '../../types';
import {
  AutoDialCampaign,
  AutoDialAgentAllocation,
  AutoDialQueueItem,
  fetchMyActiveAllocation,
  getNextQueueItem,
  updateQueueItemStatus,
  updateAgentLiveStatus,
  completeAutoDialCall,
  requeueBusyToEnd,
  sendAutoDialCallToPhone,
  fetchPhoneCallRequest,
  cancelPhoneCallRequest,
  deletePhoneCallRequest,
  fetchRecentCallOutDuration,
  releaseQueueItem,
  phoneCallPhaseOf,
  PhoneCallPhase,
} from '../../services/autoDialV4Service';
import { getPcCallSimSlot } from '../../services/userPrefs';
import { NightCallBlockedError, NIGHT_AUTODIAL_MESSAGE } from '../../utils/nightCall';
import { waitForNativeCallStart } from '../../utils/nativeCallSignal';

interface AutoDialAgentHUDProps {
  currentUserEmail: string;
  onExit: () => void;
  cases: Case[];
}

type AgentHUDState = 'ready' | 'dialing' | 'ringing' | 'talking' | 'wrapup' | 'gap_wait' | 'paused' | 'completed';

export const AutoDialAgentHUD: React.FC<AutoDialAgentHUDProps> = ({
  currentUserEmail,
  onExit,
  cases,
}) => {
  const { showToast } = useToast();
  const { org, user } = useAuth();
  const agentDisplayName = org?.displayName || user?.name || currentUserEmail.split('@')[0];

  // 세션 & 데이터 상태
  const [campaign, setCampaign] = useState<AutoDialCampaign | null>(null);
  const [allocation, setAllocation] = useState<AutoDialAgentAllocation | null>(null);
  const [currentQueueItem, setCurrentQueueItem] = useState<AutoDialQueueItem | null>(null);
  const [currentCase, setCurrentCase] = useState<Case | null>(null);

  // HUD 런타임 상태 머신
  const [hudState, setHudState] = useState<AgentHUDState>('ready');
  const [loading, setLoading] = useState<boolean>(true);

  // 타이머 상태
  const [ringSeconds, setRingSeconds] = useState<number>(0);
  const [talkSeconds, setTalkSeconds] = useState<number>(0);
  const [wrapUpSeconds, setWrapUpSeconds] = useState<number>(7);
  const [gapSeconds, setGapSeconds] = useState<number>(3);

  // 타이머 Refs
  const ringIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const talkIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wrapUpIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const gapIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // 통화 타임스탬프
  const callStartTimeRef = useRef<number>(0);
  const actualDurationRef = useRef<number>(0);

  // 상담 메모 및 일시정지 사유
  const [memo, setMemo] = useState<string>('');
  const [wrapUpPaused, setWrapUpPaused] = useState<boolean>(false);
  const [isPauseModalOpen, setIsPauseModalOpen] = useState<boolean>(false);
  const [pauseReason, setPauseReason] = useState<string>('화장실 / 음용수');

  // ---------------------------------------------------------------
  // 2026-12-08 [KIRO] PC 원격 모드: PC에는 전화가 없으므로 번호를 폰 앱으로 보내고(pending_calls)
  // 폰이 남기는 상태(받음 → 통화 시작 → 끝)를 따라간다. 폰 신호가 오기 전에는 절대 부재로 기록하지 않는다.
  // (예전: PC에서도 tel: 링크만 열고 20초 뒤 자동 부재 처리 → 전화 없이 리드가 부재로 쌓일 수 있었음)
  // ---------------------------------------------------------------
  const isRemoteMode = useMemo(
    () => typeof window !== 'undefined' && typeof (window as any).AndroidBridge?.makeCall !== 'function',
    []
  );
  const autoPlaceKey = `lm_autodial_phone_autoplace_${(currentUserEmail || '').toLowerCase()}`;
  const [phoneAutoPlace, setPhoneAutoPlace] = useState<boolean>(() => {
    try { return localStorage.getItem(autoPlaceKey) === '1'; } catch { return false; }
  });
  const [remotePhase, setRemotePhase] = useState<PhoneCallPhase | null>(null);
  // 2026-12-12 [KIRO] DB 077: PC 원격 모드에서 요청한 유심과 폰이 실제로 지정한 유심
  const [remoteSim, setRemoteSim] = useState<{ requested: number | null; used: number | null }>({ requested: null, used: null });
  const [remoteWaitSec, setRemoteWaitSec] = useState<number>(0);
  const remoteCallIdRef = useRef<string | null>(null);
  const remoteChannelRef = useRef<any>(null);
  const remotePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const remoteWaitRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const remoteEndedRef = useRef<boolean>(false);
  const remoteHandlerRef = useRef<(phase: PhoneCallPhase) => void>(() => {});

  const toggleAutoPlace = () => {
    setPhoneAutoPlace(prev => {
      const next = !prev;
      try { localStorage.setItem(autoPlaceKey, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };

  const stopRemoteWatch = () => {
    if (remoteChannelRef.current && supabase) {
      supabase.removeChannel(remoteChannelRef.current);
      remoteChannelRef.current = null;
    }
    if (remotePollRef.current) { clearInterval(remotePollRef.current); remotePollRef.current = null; }
    if (remoteWaitRef.current) { clearInterval(remoteWaitRef.current); remoteWaitRef.current = null; }
  };

  const startRemoteWatch = (id: string) => {
    stopRemoteWatch();
    remoteEndedRef.current = false;
    if (supabase) {
      remoteChannelRef.current = supabase
        .channel(`autodial-remote-${id}`)
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'pending_calls', filter: `id=eq.${id}` },
          (payload: any) => {
            const used = payload?.new?.sim_slot_used;
            if (used === 0 || used === 1) setRemoteSim(s => ({ ...s, used }));
            remoteHandlerRef.current(phoneCallPhaseOf(payload?.new));
          })
        .subscribe();
    }
    // 실시간 알림이 늦거나 끊겨도 3초마다 한 번 확인
    remotePollRef.current = setInterval(async () => {
      const st = await fetchPhoneCallRequest(id);
      if (st && (st.simSlotUsed === 0 || st.simSlotUsed === 1)) setRemoteSim(s => ({ ...s, used: st.simSlotUsed as number }));
      if (st && remoteCallIdRef.current === id) remoteHandlerRef.current(st.phase);
    }, 3000);
    setRemoteWaitSec(0);
    remoteWaitRef.current = setInterval(() => setRemoteWaitSec(s => s + 1), 1000);
  };

  /** 폰 요청 정리 (취소 + 행 삭제). 결과 버튼·건너뛰기·휴식·나가기 때 */
  const finishRemoteRequest = async (opts: { release?: boolean } = {}) => {
    stopRemoteWatch();
    const id = remoteCallIdRef.current;
    remoteCallIdRef.current = null;
    setRemotePhase(null);
    if (id) {
      await cancelPhoneCallRequest(id);
      void deletePhoneCallRequest(id);
    }
    if (opts.release && currentQueueItem) await releaseQueueItem(currentQueueItem.id);
  };

  useEffect(() => () => {
    // 화면을 닫으면 아직 폰이 걸지 않은 요청은 취소
    stopRemoteWatch();
    const id = remoteCallIdRef.current;
    if (id) void cancelPhoneCallRequest(id);
  }, []);

  // 1. 초기 할당 및 캠페인 로드
  const initSession = useCallback(async () => {
    setLoading(true);
    try {
      const active = await fetchMyActiveAllocation(currentUserEmail);
      if (active) {
        setCampaign(active.campaign);
        setAllocation(active.allocation);
        setWrapUpSeconds(active.campaign.pacingSettings.wrapUpLimitSeconds || 10);
        setGapSeconds(active.campaign.pacingSettings.gapSeconds || 4);
      } else {
        showToast('현재 배정된 진행 중인 자동 전화 캠페인이 없습니다.', 'info');
      }
    } catch (err) {
      console.error('[AutoDialAgentHUD] Init error:', err);
    } finally {
      setLoading(false);
    }
  }, [currentUserEmail, showToast]);

  useEffect(() => {
    initSession();
  }, [initSession]);

  // 2. 타이머 클리어 유틸
  const nativeWaitRef = useRef<(() => void) | null>(null);
  const clearAllTimers = () => {
    if (nativeWaitRef.current) { nativeWaitRef.current(); nativeWaitRef.current = null; }
    if (ringIntervalRef.current) clearInterval(ringIntervalRef.current);
    if (talkIntervalRef.current) clearInterval(talkIntervalRef.current);
    if (wrapUpIntervalRef.current) clearInterval(wrapUpIntervalRef.current);
    if (gapIntervalRef.current) clearInterval(gapIntervalRef.current);
  };

  useEffect(() => {
    return () => clearAllTimers();
  }, []);

  // 3. 발신 실행 (스마트폰 브릿지 + WebView)
  const dialNextLead = async () => {
    if (!campaign || !allocation) return;

    clearAllTimers();
    setMemo('');
    setRingSeconds(0);
    setTalkSeconds(0);
    setWrapUpSeconds(campaign.pacingSettings.wrapUpLimitSeconds || 10);

    // 다음 큐 아이템 취득 (야간 21~08시는 서버가 선점을 막는다 → 일시정지로 전환)
    let nextItem: AutoDialQueueItem | null = null;
    try {
      nextItem = await getNextQueueItem(campaign.id, allocation.agentId);
    } catch (err) {
      if (err instanceof NightCallBlockedError) {
        setPauseReason('야간 발신 제한 · 오전 8시 이후 재개');
        setHudState('paused');
        await updateAgentLiveStatus(allocation.id, 'paused');
        showToast(NIGHT_AUTODIAL_MESSAGE, 'warning');
        return;
      }
      throw err;
    }
    if (!nextItem) {
      // 큐 소진 완료!
      setHudState('completed');
      await updateAgentLiveStatus(allocation.id, 'idle');
      showToast('🎉 오늘 배정받은 모든 자동 전화가 완료되었습니다!', 'success');
      return;
    }

    setCurrentQueueItem(nextItem);

    // 연결된 리드 상세 탐색
    const matchedCase = cases.find(c => c.caseId === nextItem.caseId) || null;
    setCurrentCase(matchedCase);

    setHudState('dialing');
    await updateAgentLiveStatus(allocation.id, 'dialing', {
      caseId: nextItem.caseId,
      customerName: nextItem.customerName,
    });

    const cleanPhone = nextItem.phone.replace(/[^0-9]/g, '');
    const simSlot = nextItem.simSlot ?? 0;

    // PC 원격 모드: 폰 앱으로 보내고 폰 신호를 기다린다 (자동 부재 타이머 없음)
    if (isRemoteMode) {
      remoteEndedRef.current = false;
      callStartTimeRef.current = 0;
      actualDurationRef.current = 0;
      try {
        // 유심: 캠페인 "듀얼 SIM 교차"가 켜져 있으면 건마다 정해진 유심, 아니면 마이페이지 "PC에서 걸 때 쓸 유심"
        const requestedSim = campaign.pacingSettings.dualSimRotation ? simSlot : getPcCallSimSlot();
        setRemoteSim({ requested: requestedSim, used: null });
        const id = await sendAutoDialCallToPhone({
          queueItemId: nextItem.id,
          caseId: nextItem.caseId,
          customerName: nextItem.customerName,
          phone: nextItem.phone,
          autoPlace: phoneAutoPlace,
          simSlot: requestedSim,
        });
        remoteCallIdRef.current = id;
        setRemotePhase('sent');
        startRemoteWatch(id);
      } catch (err: any) {
        await releaseQueueItem(nextItem.id);
        setCurrentQueueItem(null);
        if (err instanceof NightCallBlockedError) {
          setPauseReason('야간 발신 제한 · 오전 8시 이후 재개');
          showToast(NIGHT_AUTODIAL_MESSAGE, 'warning');
        } else {
          setPauseReason('폰으로 보내기 실패');
          showToast(`폰으로 전화 요청을 보내지 못했습니다: ${err?.message || err}`, 'error');
        }
        setHudState('paused');
        await updateAgentLiveStatus(allocation.id, 'paused');
      }
      return;
    }

    // 네이티브 스마트폰 발신 연동
    const androidBridge = (window as any).AndroidBridge;
    callStartTimeRef.current = Date.now();
    const isTelFallback = !androidBridge?.makeCallWithAccount && !androidBridge?.makeCall;

    if (androidBridge?.makeCallWithAccount) {
      console.log(`[AgentHUD] AndroidBridge calling ${cleanPhone} on SIM ${simSlot}`);
      androidBridge.makeCallWithAccount(cleanPhone, simSlot);
    } else if (androidBridge?.makeCall) {
      console.log(`[AgentHUD] AndroidBridge calling ${cleanPhone}`);
      androidBridge.makeCall(cleanPhone);
    } else {
      console.log(`[AgentHUD] Fallback tel: link for ${cleanPhone}`);
      window.location.href = `tel:${cleanPhone}`;
    }

    setHudState('ringing');
    await updateAgentLiveStatus(allocation.id, 'ringing', {
      caseId: nextItem.caseId,
      customerName: nextItem.customerName,
    });

    // 2026-12-08 [KIRO]: 앱 안 자동 전화도 "실제 발신 시작"(앱 1.9.1 신호, 구버전은 통화 화면 전환) 뒤에만 시간을 센다.
    // 예전: 버튼 누른 순간부터 20초 뒤 자동 부재 → SIM 선택 중이거나 고객과 통화 중인데도 부재로 넘어갈 수 있었다.
    // 이제: 발신 전에는 자동 부재 없음(상담원이 결과를 고르거나 휴식), 발신이 시작되면 통화 끝 신호를 기다린다.
    if (!isTelFallback) {
      nativeWaitRef.current?.();
      nativeWaitRef.current = waitForNativeCallStart(() => {
        nativeWaitRef.current = null;
        if (ringIntervalRef.current) { clearInterval(ringIntervalRef.current); ringIntervalRef.current = null; }
        callStartTimeRef.current = Date.now();
        setTalkSeconds(0);
        setHudState('talking');
        if (talkIntervalRef.current) clearInterval(talkIntervalRef.current);
        talkIntervalRef.current = setInterval(() => setTalkSeconds(s => s + 1), 1000);
        void updateAgentLiveStatus(allocation.id, 'talking', { caseId: nextItem.caseId, customerName: nextItem.customerName });
      });
      ringIntervalRef.current = setInterval(() => setRingSeconds(prev => prev + 1), 1000);
      return;
    }

    // 링 타임아웃 타이머 시작
    ringIntervalRef.current = setInterval(() => {
      setRingSeconds(prev => {
        const next = prev + 1;
        if (next >= campaign.pacingSettings.ringTimeoutSeconds) {
          // 링 타임아웃 ➔ 자동 부재 처리
          handleAutoNoAnswer();
        }
        return next;
      });
    }, 1000);
  };

  // 4. 앱 복귀 및 네이티브 통화 종료 감지 (Visibility Change + Android Native Hook)
  useEffect(() => {
    const handleCallEnd = () => {
      // PC 원격 모드는 탭 전환과 통화 종료가 무관 → 폰 신호(pending_calls)로만 판단
      if (isRemoteMode) return;
      if (hudState === 'ringing' || hudState === 'dialing' || hudState === 'talking') {
        const elapsed = callStartTimeRef.current > 0
          ? Math.round((Date.now() - callStartTimeRef.current) / 1000)
          : 0;
        actualDurationRef.current = elapsed;

        if (elapsed >= 12 && hudState !== 'talking') {
          setTalkSeconds(elapsed);
        }
        enterWrapUpState(elapsed);
      }
    };

    // Android WebView 네이티브 콜백 등록
    (window as any).onNativeCallEnded = (_caseId?: string) => {
      console.log('[AgentHUD] onNativeCallEnded received from Android');
      handleCallEnd();
    };

    // Android WebView 인바운드 수신 시 자동 전화 자동 일시정지
    (window as any).onNativeIncomingCall = (phone?: string) => {
      console.log('[AgentHUD] onNativeIncomingCall received:', phone);
      clearAllTimers();
      setHudState('paused');
      setPauseReason('인바운드 수신 응대');
      setIsPauseModalOpen(false);
      if (allocation) {
        updateAgentLiveStatus(allocation.id, 'paused');
      }
      showToast('수신 전화가 감지되어 자동 전화를 자동 일시정지했습니다.', 'warning');
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleCallEnd();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      delete (window as any).onNativeCallEnded;
      delete (window as any).onNativeIncomingCall;
    };
  }, [hudState, campaign, allocation, currentQueueItem, showToast]);

  // 인바운드(CALL_IN) Realtime 감지 시 자동 전화 자동 일시정지
  useEffect(() => {
    if (!supabase || !org?.orgId) return;
    const channel = supabase
      .channel(`autodial-inbound-guard-${org.orgId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'communication_logs', filter: `org_id=eq.${org.orgId}` },
        (payload: any) => {
          const row = payload?.new;
          if (!row || row.type !== 'CALL_IN') return;
          if (['dialing', 'ringing', 'talking', 'wrapup', 'gap_wait'].includes(hudState)) {
            clearAllTimers();
            setHudState('paused');
            setPauseReason('인바운드 수신 응대');
            setIsPauseModalOpen(false);
            if (allocation) {
              updateAgentLiveStatus(allocation.id, 'paused');
            }
            showToast('고객 수신 전화가 감지되어 자동 전화를 자동 일시정지했습니다.', 'warning');
          }
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [org?.orgId, hudState, allocation, showToast]);

  // 5. 자동 링 타임아웃 (부재 1차)
  const handleAutoNoAnswer = () => {
    clearAllTimers();
    actualDurationRef.current = 0;
    showToast('신호 시간 초과로 부재 처리되었습니다.', 'warning');
    enterWrapUpState(0);
  };

  // 5-2. PC 원격 모드: 폰 신호 처리 (매 렌더 최신 상태로 바꿔 끼움)
  const handleRemoteEnded = async () => {
    stopRemoteWatch();
    if (talkIntervalRef.current) { clearInterval(talkIntervalRef.current); talkIntervalRef.current = null; }
    const id = remoteCallIdRef.current;
    remoteCallIdRef.current = null;
    setRemotePhase(null);
    if (id) void deletePhoneCallRequest(id);
    const started = callStartTimeRef.current;
    const elapsed = started > 0 ? Math.round((Date.now() - started) / 1000) : 0; // 신호 시간 포함
    actualDurationRef.current = elapsed;
    setTalkSeconds(elapsed);
    const phone = currentQueueItem?.phone || '';
    enterWrapUpState(elapsed);
    // 폰이 통화 기록(실제 통화 시간)을 올리면 그 값으로 바꾼다. 0초 = 연결 안 됨
    if (phone && started > 0) {
      const since = new Date(started - 90_000).toISOString();
      for (const wait of [2000, 3000, 5000]) {
        await new Promise(r => setTimeout(r, wait));
        const talk = await fetchRecentCallOutDuration(phone, since);
        if (talk !== null) {
          actualDurationRef.current = talk;
          setTalkSeconds(talk);
          if (talk === 0) showToast('폰 통화 기록상 연결되지 않은 통화입니다. 결과를 골라 주세요.', 'info');
          break;
        }
      }
    }
  };

  remoteHandlerRef.current = (phase: PhoneCallPhase) => {
    if (!isRemoteMode || remoteEndedRef.current || !remoteCallIdRef.current) return;
    if (phase === 'received' || phase === 'sent') {
      setRemotePhase(prev => (prev === 'calling' ? prev : phase));
      return;
    }
    if (phase === 'calling') {
      if (hudState === 'talking') return;
      setRemotePhase('calling');
      callStartTimeRef.current = Date.now();
      setTalkSeconds(0);
      setHudState('talking');
      if (talkIntervalRef.current) clearInterval(talkIntervalRef.current);
      talkIntervalRef.current = setInterval(() => setTalkSeconds(s => s + 1), 1000);
      if (allocation) {
        void updateAgentLiveStatus(allocation.id, 'talking', {
          caseId: currentQueueItem?.caseId,
          customerName: currentQueueItem?.customerName,
        });
      }
      return;
    }
    if (phase === 'ended') {
      remoteEndedRef.current = true;
      void handleRemoteEnded();
    }
  };

  /** 이 고객 건너뛰기 (폰에서 걸기 전) → 대기열 건 '건너뜀', 다음 번호 */
  const handleRemoteSkip = async () => {
    clearAllTimers();
    const item = currentQueueItem;
    await finishRemoteRequest();
    if (item) await updateQueueItemStatus(item.id, 'skipped');
    showToast('이 고객을 건너뛰었습니다.', 'info');
    dialNextLead();
  };

  /** 폰으로 다시 보내기 (앱을 늦게 켰거나 알림을 놓친 경우) */
  const handleRemoteResend = async () => {
    const item = currentQueueItem;
    if (!item) return;
    await finishRemoteRequest();
    try {
      const id = await sendAutoDialCallToPhone({
        queueItemId: item.id, caseId: item.caseId, customerName: item.customerName, phone: item.phone, autoPlace: phoneAutoPlace,
      });
      remoteCallIdRef.current = id;
      setRemotePhase('sent');
      startRemoteWatch(id);
      showToast('폰으로 다시 보냈습니다.', 'info');
    } catch (err: any) {
      showToast(`다시 보내지 못했습니다: ${err?.message || err}`, 'error');
    }
  };

  /** 나가기: 폰이 아직 걸지 않은 요청은 취소하고 대기열로 돌려놓는다 */
  const handleExit = async () => {
    clearAllTimers();
    if (isRemoteMode && remoteCallIdRef.current) {
      await finishRemoteRequest({ release: remotePhase !== 'calling' });
    }
    onExit();
  };

  // 6. 후처리 (Wrap-up) 진입 & 카운트다운 가동 (회사 설정 기준 이상 유효 상담 시 자동 전환 일시정지)
  const enterWrapUpState = async (durationSec: number) => {
    clearAllTimers();
    if (!campaign || !allocation) return;

    setHudState('wrapup');
    await updateAgentLiveStatus(allocation.id, 'wrapup', {
      caseId: currentQueueItem?.caseId,
      customerName: currentQueueItem?.customerName,
    });

    const protectThreshold = campaign.pacingSettings.validCallProtectSeconds ?? 40;
    if (protectThreshold > 0 && durationSec >= protectThreshold) {
      setWrapUpPaused(true);
      setWrapUpSeconds(0);
      showToast(`유효 상담(${protectThreshold}초 이상)으로 감지되어 자동 넘김을 일시정지했습니다.`, 'info');
      return;
    }

    setWrapUpPaused(false);
    let remaining = campaign.pacingSettings.wrapUpLimitSeconds || 10;
    setWrapUpSeconds(remaining);

    wrapUpIntervalRef.current = setInterval(() => {
      remaining -= 1;
      setWrapUpSeconds(remaining);

      if (remaining <= 0) {
        clearInterval(wrapUpIntervalRef.current!);
        // 강제 자동 다음 콜 진행 (부재 차수 자동 승격)
        handleQuickResult('no_answer', 'AUTO_NO_ANSWER_TIMEOUT');
      }
    }, 1000);
  };

  // 7. 원클릭 결과 버튼 선택 ➔ 저장 후 3초 뒤 다음 콜 자동 직행!
  const handleQuickResult = async (
    resultType: 'connected' | 'no_answer' | 'busy' | 'rejected' | 'callback' | 'invalid',
    targetCaseStatus: string
  ) => {
    clearAllTimers();
    if (!campaign || !allocation || !currentQueueItem) return;
    // PC 원격 모드: 폰 요청이 남아 있으면 정리 (통화 전에 결과를 고른 경우 폰이 걸지 않게)
    if (isRemoteMode && remoteCallIdRef.current) {
      remoteEndedRef.current = true;
      await finishRemoteRequest();
    }

    try {
      const saveRes = await completeAutoDialCall({
        queueItemId: currentQueueItem.id,
        campaignId: campaign.id,
        allocationId: allocation.id,
        caseId: currentQueueItem.caseId,
        agentId: allocation.agentId,
        agentDisplayName,
        result: resultType,
        caseStatusToSet: targetCaseStatus,
        resultMemo: memo.trim(),
        durationSeconds: actualDurationRef.current || talkSeconds || 0,
      });
      if (!saveRes.caseSaved) {
        // 통화 횟수는 집계됐지만 리드(상태·메모)에는 저장되지 않음 → 관리자에게 알리도록 분명히 표시
        showToast(`통화 결과를 리드에 저장하지 못했습니다: ${saveRes.caseError || '알 수 없는 오류'}. 메모는 관리자에게 전달해 주세요.`, 'error');
      } else if (resultType === 'no_answer' && saveRes.appliedStatus) {
        showToast(`${saveRes.appliedStatus}(으)로 기록되었습니다.`, 'info');
      }

      // 로컬 통계 실시간 반영
      setAllocation(prev => prev ? {
        ...prev,
        completedCount: prev.completedCount + 1,
        connectedCount: resultType === 'connected' ? prev.connectedCount + 1 : prev.connectedCount,
        noAnswerCount: resultType === 'no_answer' ? prev.noAnswerCount + 1 : prev.noAnswerCount,
        busyCount: resultType === 'busy' ? prev.busyCount + 1 : prev.busyCount,
        rejectedCount: (resultType === 'rejected' || resultType === 'invalid') ? prev.rejectedCount + 1 : prev.rejectedCount,
      } : null);

      // 콜 간격 휴식 (Gap Wait) ➔ 3초 뒤 자동 다음 콜!
      setHudState('gap_wait');
      let gap = campaign.pacingSettings.gapSeconds || 3;
      setGapSeconds(gap);

      gapIntervalRef.current = setInterval(() => {
        gap -= 1;
        setGapSeconds(gap);
        if (gap <= 0) {
          clearInterval(gapIntervalRef.current!);
          dialNextLead();
        }
      }, 1000);
    } catch (err) {
      console.error('[AgentHUD] Save result error:', err);
      showToast('결과 저장 중 오류가 발생했습니다.', 'error');
    }
  };

  // 7-2. 통화중(busy) 처리: 현재 캠페인 큐 맨 뒤로 자동 이동
  const handleBusyToEnd = async () => {
    clearAllTimers();
    if (!campaign || !allocation || !currentQueueItem) return;
    if (isRemoteMode && remoteCallIdRef.current) {
      remoteEndedRef.current = true;
      await finishRemoteRequest();
    }
    try {
      const res = await requeueBusyToEnd({
        queueItemId: currentQueueItem.id,
        campaignId: campaign.id,
        caseId: currentQueueItem.caseId,
        agentId: allocation.agentId,
        agentDisplayName,
        resultMemo: memo.trim(),
        durationSeconds: actualDurationRef.current || talkSeconds || 0,
      });
      if (!res.caseSaved) {
        showToast(`통화중 메모 저장 실패: ${res.caseError || '오류'}`, 'error');
      } else {
        showToast(res.requeued ? '통화중 처리되어 현재 캠페인 마지막 순번으로 이동했습니다.' : '최대 재시도 횟수에 도달해 통화중 종결 처리되었습니다.', 'info');
      }
      setAllocation(prev => prev ? {
        ...prev,
        busyCount: prev.busyCount + 1,
        completedCount: res.requeued ? prev.completedCount : prev.completedCount + 1,
      } : null);

      setHudState('gap_wait');
      let gap = campaign.pacingSettings.gapSeconds || 3;
      setGapSeconds(gap);
      gapIntervalRef.current = setInterval(() => {
        gap -= 1;
        setGapSeconds(gap);
        if (gap <= 0) {
          clearInterval(gapIntervalRef.current!);
          dialNextLead();
        }
      }, 1000);
    } catch (err) {
      console.error('[AgentHUD] Busy requeue error:', err);
      showToast('통화중 처리 중 오류가 발생했습니다.', 'error');
    }
  };

  // 8. 일시정지 (화장실, 휴식) — 모달 여는 즉시 타이머 홀드
  const openPauseModal = () => {
    if (isRemoteMode && hudState === 'talking') {
      showToast('폰에서 통화 중입니다. 통화가 끝난 뒤 휴식할 수 있습니다.', 'info');
      return;
    }
    clearAllTimers();
    if (hudState === 'wrapup') {
      setWrapUpPaused(true);
    }
    setIsPauseModalOpen(true);
  };

  const handlePause = async () => {
    clearAllTimers();
    // PC 원격 모드: 아직 폰이 걸지 않은 요청은 취소하고 그 고객은 대기열로 되돌린다
    if (isRemoteMode && remoteCallIdRef.current) {
      await finishRemoteRequest({ release: true });
      setCurrentQueueItem(null);
    }
    setHudState('paused');
    setIsPauseModalOpen(false);
    if (allocation) {
      await updateAgentLiveStatus(allocation.id, 'paused');
    }
    showToast(`자동 전화가 일시정지되었습니다 (${pauseReason})`, 'info');
  };

  const handleResume = async () => {
    if (allocation) {
      await updateAgentLiveStatus(allocation.id, 'idle');
    }
    setHudState('ready');
    dialNextLead();
  };

  // 로딩 화면
  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] space-y-4">
        <div className="w-12 h-12 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-sm font-bold text-gray-700 dark:text-gray-300">
          자동 전화 배정 세션을 준비하고 있습니다...
        </p>
      </div>
    );
  }

  // 배정된 캠페인이 없을 때
  if (!campaign || !allocation) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] max-w-md mx-auto text-center p-8 bg-card text-card-foreground rounded-2xl border border-border shadow-2xl space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-amber-500 border border-amber-500/20 flex items-center justify-center mx-auto mb-1">
          <AlertCircle size={32} />
        </div>
        <h3 className="text-lg font-bold text-foreground">
          진행 가능한 자동 전화 캠페인이 없습니다
        </h3>
        <p className="text-xs text-muted-foreground leading-relaxed break-keep">
          관리자가 오늘 날짜의 자동 전화 캠페인을 생성하고 상담원을 배정해야 시작할 수 있습니다.
        </p>
        <button
          onClick={handleExit}
          className="px-6 py-2.5 bg-secondary hover:bg-muted text-foreground border border-border text-xs font-bold rounded-xl transition-colors cursor-pointer shadow-2xs active:scale-95"
        >
          대시보드로 돌아가기
        </button>
      </div>
    );
  }

  // 화면에 보이는 유심 표시는 실제와 같아야 한다 (2026-12-12 대표님 확인)
  // - 폰 앱 안: 앱이 그 유심을 지정해 건다 → "SIM n 발신"
  // - PC 원격: 폰이 지정해 걸었다고 알려 주면 "SIM n으로 걸림", 아직이면 "SIM n 요청", 지정 안 하면 "폰 기본 유심"
  const simBadgeText = !isRemoteMode
    ? `SIM ${currentQueueItem ? currentQueueItem.simSlot + 1 : 1} 발신`
    : remoteSim.requested === null
      ? '폰 기본 유심'
      : remoteSim.used !== null
        ? `SIM ${remoteSim.used + 1}로 걸림`
        : (remotePhase === 'received' || remotePhase === 'calling')
          ? `SIM ${remoteSim.requested + 1} 요청 (폰 앱 1.9.3 이상에서 적용)`
          : `SIM ${remoteSim.requested + 1} 요청`;

  const progressPercent = allocation.targetCount > 0
    ? Math.round((allocation.completedCount / allocation.targetCount) * 100)
    : 0;

  // 2026-12-12 [KIRO]: HUD는 항상 어두운 화면 → dark 범위를 고정해서 라이트 모드에서 회색 글자가 안 보이던 문제 해결
  return (
    <div className="dark fixed inset-0 z-50 bg-gray-900 text-white flex flex-col overflow-hidden select-none animate-in fade-in duration-150">
      {/* 1. 상단 몰입형 헤더 바 (라이트/다크 모두 다크 HUD 톤 통일 + 모바일 2단 진행률) */}
      <header className="px-3 sm:px-6 py-2.5 sm:py-0 sm:h-16 bg-gray-950 border-b border-gray-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0">
        <div className="flex items-center justify-between gap-2 w-full sm:w-auto">
          <div className="flex items-center gap-2 sm:gap-4 min-w-0">
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse" />
              <span className="text-[11px] sm:text-xs font-black tracking-wider uppercase text-rose-400 whitespace-nowrap">
                LIVE 자동 전화
              </span>
            </div>
            <div className="h-3.5 w-px bg-gray-800 shrink-0" />
            <span className="text-xs sm:text-sm font-bold text-gray-200 truncate">
              {campaign.name}
            </span>
            <span className="hidden sm:inline-flex text-xs font-bold px-2.5 py-0.5 rounded-full bg-indigo-950 text-indigo-300 border border-indigo-800 items-center gap-1 shrink-0">
              <Smartphone size={12} />
              {simBadgeText}
            </span>
          </div>

          {/* 모바일 우측 휴식/나가기 */}
          <div className="flex sm:hidden items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={openPauseModal}
              className="px-2.5 py-1.5 bg-gray-800 hover:bg-gray-700 text-gray-200 rounded-lg text-[11px] font-bold flex items-center gap-1 border border-gray-700 whitespace-nowrap"
            >
              <Coffee size={13} className="text-amber-400" />
              휴식
            </button>
            <button
              type="button"
              onClick={handleExit}
              className="p-1.5 text-gray-300 hover:text-white bg-gray-800/80 hover:bg-gray-800 rounded-lg border border-gray-700"
              title="자동 전화 나가기" aria-label="자동 전화 나가기"
            >
              <ArrowLeft size={16} />
            </button>
          </div>
        </div>

        {/* 모바일 2줄: SIM + 당일 소화율 프로그레스 바 */}
        <div className="flex sm:hidden items-center justify-between gap-2 bg-gray-900 px-2.5 py-1.5 rounded-lg border border-gray-800 text-[11px]">
          <span className="text-indigo-300 font-bold flex items-center gap-1 shrink-0">
            <Smartphone size={11} />
            {simBadgeText}
          </span>
          <div className="flex-1 bg-gray-800 h-1.5 rounded-full overflow-hidden">
            <div className="bg-indigo-500 h-1.5 rounded-full transition-all" style={{ width: `${progressPercent}%` }} />
          </div>
          <span className="font-mono font-bold text-indigo-400 shrink-0 tabular-nums">
            {allocation.completedCount}/{allocation.targetCount} ({progressPercent}%)
          </span>
        </div>

        {/* 데스크톱 진행률 & 일시정지 / 종료 버튼 */}
        <div className="hidden sm:flex items-center gap-4 shrink-0">
          <div className="flex items-center gap-3 bg-gray-900 px-4 py-1.5 rounded-xl border border-gray-800 text-xs">
            <span className="text-gray-400">당일 소화율:</span>
            <span className="font-mono font-bold text-indigo-400">
              {allocation.completedCount} / {allocation.targetCount}건 ({progressPercent}%)
            </span>
            <div className="w-24 bg-gray-800 h-1.5 rounded-full overflow-hidden">
              <div
                className="bg-indigo-500 h-1.5 rounded-full"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>

          {/* 화장실/휴식 버튼 */}
          <button
            type="button"
            onClick={openPauseModal}
            className="px-3 py-1.5 bg-gray-800 hover:bg-gray-700 text-gray-200 rounded-xl text-xs font-bold flex items-center gap-1.5 border border-gray-700 transition-colors"
          >
            <Coffee size={14} className="text-amber-400" />
            잠시 휴식
          </button>

          {/* 종료 나가기 */}
          <button
            type="button"
            onClick={handleExit}
            className="p-2 text-gray-400 hover:text-white hover:bg-gray-800 rounded-xl transition-colors"
            title="자동 전화 나가기" aria-label="자동 전화 나가기"
          >
            <ArrowLeft size={18} />
          </button>
        </div>
      </header>

      {/* 2. 중앙 메인 스테이지 */}
      <main className="flex-1 overflow-y-auto p-4 md:p-8 flex flex-col items-center justify-between max-w-4xl mx-auto w-full space-y-6">
        {/* 시작 전 대기 화면 */}
        {hudState === 'ready' && (
          <div className="flex-1 flex flex-col items-center justify-center text-center space-y-5 my-auto">
            <div className="w-20 h-20 rounded-3xl bg-indigo-600/20 text-indigo-600 dark:text-indigo-400 flex items-center justify-center border border-indigo-500/30 shadow-2xl shadow-indigo-500/20">
              <PhoneCall size={40} className="animate-bounce" />
            </div>
            <div>
              <h2 className="text-2xl font-black text-white">
                자동 전화를 시작할 준비가 되셨습니까?
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1 max-w-md">
                시작 버튼을 누르면 배정받은 {allocation.targetCount - allocation.completedCount}건의 리드가
                휴식 갭과 후처리 타이머에 맞춰 끊김 없이 자동으로 발신됩니다.
              </p>
            </div>
            {isRemoteMode && (
              <div className="w-full max-w-md text-left p-4 rounded-2xl bg-indigo-950/50 border border-indigo-500/40 space-y-3">
                <div className="flex items-start gap-2.5">
                  <Smartphone size={18} className="text-indigo-300 shrink-0 mt-0.5" />
                  <div className="text-xs text-gray-200 leading-relaxed">
                    <strong className="text-indigo-200">PC 원격 모드</strong> · 전화는 <strong>휴대폰의 리드마스터 앱</strong>이 겁니다.
                    폰에서 앱이 켜져 있고 이 PC와 <strong>같은 계정</strong>으로 로그인돼 있어야 합니다.
                    폰에서 통화가 시작돼야 다음 단계로 넘어가며, 그 전에는 부재로 기록되지 않습니다.
                  </div>
                </div>
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input type="checkbox" checked={phoneAutoPlace} onChange={toggleAutoPlace} className="mt-0.5 w-4 h-4 accent-indigo-500" />
                  <span className="text-xs text-gray-300 leading-relaxed">
                    <strong className="text-white">폰에서 자동으로 걸기</strong> (앱 1.9.1 이상) — 끄면 폰에 번호가 준비되고 상담원이 통화 버튼을 누릅니다.
                  </span>
                </label>
              </div>
            )}
            <button
              type="button"
              onClick={dialNextLead}
              className="px-8 py-4 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white rounded-2xl text-base font-black shadow-xl shadow-indigo-600/30 flex items-center gap-3 transition-transform active:scale-95"
            >
              <Play size={20} />
              자동 전화 시작 (연속 발신)
            </button>
          </div>
        )}

        {/* 일시정지 중 화면 */}
        {hudState === 'paused' && (
          <div className="flex-1 flex flex-col items-center justify-center text-center space-y-5 my-auto">
            <div className="w-20 h-20 rounded-3xl bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center border border-amber-500/30">
              <Coffee size={40} />
            </div>
            <div>
              <h2 className="text-2xl font-black text-white">
                잠시 휴식중 ({pauseReason})
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                복귀 준비가 되셨으면 아래 버튼을 눌러 자동 전화를 즉시 재개하십시오.
              </p>
            </div>
            <button
              type="button"
              onClick={handleResume}
              className="px-8 py-3.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-2xl text-sm font-black shadow-lg shadow-emerald-600/30 flex items-center gap-2"
            >
              <Play size={18} />
              콜 복귀 및 다음 번호 발신
            </button>
          </div>
        )}

        {/* 모든 콜 완료 화면 */}
        {hudState === 'completed' && (
          <div className="flex-1 flex flex-col items-center justify-center text-center space-y-5 my-auto">
            <div className="w-20 h-20 rounded-3xl bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center border border-emerald-500/30">
              <CheckCircle2 size={40} />
            </div>
            <div>
              <h2 className="text-3xl font-black text-white">
                오늘의 자동 전화 목표를 달성했습니다!
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
                총 {allocation.completedCount}콜 소화 완료 · 연결 성공 {allocation.connectedCount}건
              </p>
            </div>
            <button
              type="button"
              onClick={handleExit}
              className="px-6 py-3 bg-gray-800 hover:bg-gray-700 text-white rounded-2xl text-sm font-bold"
            >
              대시보드로 나가기
            </button>
          </div>
        )}

        {/* 통화 진행 중 (발신, 링, 통화중, 후처리) 화면 */}
        {['dialing', 'ringing', 'talking', 'wrapup', 'gap_wait'].includes(hudState) && currentQueueItem && (
          <div className="w-full flex-1 flex flex-col justify-between space-y-6">
            {/* 1. 현재 통화 고객 핵심 카드 */}
            <div className="bg-gray-800/80 rounded-3xl p-6 border border-gray-700 shadow-2xl relative overflow-hidden backdrop-blur-md">
              {/* 상단 뱃지 라인 */}
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <span className={`text-xs px-3 py-1 rounded-full font-bold uppercase tracking-wider flex items-center gap-1.5 ${
                    hudState === 'talking'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : hudState === 'wrapup'
                      ? 'bg-blue-500/20 text-blue-300 border border-blue-500/40'
                      : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  }`}>
                    <span className="w-2 h-2 rounded-full bg-current animate-ping" />
                    {hudState === 'talking' && '🟢 고객 통화 연결됨'}
                    {(hudState === 'dialing' || hudState === 'ringing') && !isRemoteMode && '🟡 발신 준비 중 (SIM 선택·연결)'}
                    {(hudState === 'dialing' || hudState === 'ringing') && isRemoteMode && (
                      remotePhase === 'received'
                        ? (phoneAutoPlace ? '📲 폰이 전화를 거는 중' : '📲 폰에서 통화 버튼을 눌러 주세요')
                        : `📲 폰으로 보냈습니다 (${remoteWaitSec}초)`
                    )}
                    {hudState === 'wrapup' && (wrapUpPaused ? '🔵 유효 상담 보호 · 결과 저장 대기' : `🔵 후처리 진행중 (${wrapUpSeconds}초 남음)`)}
                    {hudState === 'gap_wait' && `⏳ 다음 발신 준비 (${gapSeconds}초)`}
                  </span>

                  <span className="text-xs px-2.5 py-1 rounded-lg bg-gray-700 text-gray-600 dark:text-gray-300 font-mono">
                    {currentCase?.inflowPath || (currentCase as any)?.batchName || '신규 DB'}
                  </span>
                </div>

                {/* 통화 타이머 카운터 */}
                <div className="font-mono text-2xl font-black text-white flex items-center gap-2">
                  <Clock size={20} className="text-indigo-600 dark:text-indigo-400" />
                  {/* 2026-12-08 [KIRO]: PC 원격 모드는 폰에서 통화가 시작된 뒤부터만 시간을 센다 (대기 시간은 표시 안 함) */}
                  {hudState === 'talking' || (isRemoteMode && hudState === 'wrapup') ? (
                    <span>{String(Math.floor(talkSeconds / 60)).padStart(2, '0')}:{String(talkSeconds % 60).padStart(2, '0')}</span>
                  ) : (isRemoteMode || hudState === 'dialing' || hudState === 'ringing') ? (
                    <span className="text-sm font-bold text-gray-500">통화 전</span>
                  ) : (
                    <span>00:{String(ringSeconds).padStart(2, '0')}</span>
                  )}
                </div>
              </div>

              {/* 고객 기본 프로필 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pb-4 border-b border-gray-700/80">
                <div>
                  <div className="flex items-baseline gap-2">
                    <h3 className="text-2xl font-black text-white">
                      {currentQueueItem.customerName}
                    </h3>
                    <span className="text-sm font-semibold text-gray-500 dark:text-gray-400">고객님</span>
                    {(currentCase as any)?.age && (
                      <span className="text-xs px-2 py-0.5 rounded bg-gray-700 text-gray-600 dark:text-gray-300">
                        {(currentCase as any).age}세
                      </span>
                    )}
                  </div>
                  <div className="text-sm font-mono text-indigo-300 mt-1 flex items-center gap-2">
                    <span>{currentQueueItem.phone}</span>
                    <span className="text-xs text-gray-500">
                      · {isRemoteMode ? (phoneAutoPlace ? '폰에서 자동 발신' : '폰에서 통화 버튼으로 발신') : '스마트폰 자동 발신'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col justify-center text-xs text-gray-500 dark:text-gray-400 space-y-1 md:text-right">
                  <div>이전 통화 상태: <span className="font-bold text-amber-600 dark:text-amber-400">{currentCase?.status || '신규 접수'}</span></div>
                  <div>최근 부재 차수: <span className="font-bold text-gray-600 dark:text-gray-300">{currentQueueItem.attemptCount}차 시도</span></div>
                </div>
              </div>

              {/* 핵심 맞춤 스크립트 가이드 (가장 중요한 스크린 팝업 영역) */}
              <div className="mt-4 p-4 rounded-2xl bg-gradient-to-r from-indigo-950/60 to-purple-950/60 border border-indigo-500/30 text-xs">
                <span className="font-bold text-indigo-300 flex items-center gap-1.5 mb-1.5">
                  <Volume2 size={14} className="text-indigo-600 dark:text-indigo-400" />
                  상담 스크립트 가이드
                </span>
                <p className="text-gray-200 leading-relaxed font-medium">
                  "안녕하세요 <span className="text-amber-300 font-bold">{currentQueueItem.customerName}</span> 고객님,
                  신청해 주신 채무조정 무료상담 건으로 연락드렸습니다.
                  담당 상담원 <span className="text-indigo-300 font-bold">{allocation.agentName}</span>입니다.
                  현재 가장 부담되시는 총 채무 금액이 대략 어느 정도이신가요?"
                </p>
              </div>

              {/* 간편 한 줄 메모 */}
              <div className="mt-4">
                <input
                  type="text"
                  value={memo}
                  onChange={e => setMemo(e.target.value)}
                  placeholder="통화 특이사항 간편 메모 입력 (결과 버튼 클릭 시 고객 차트에 자동 저장됩니다)"
                  className="w-full px-4 py-2.5 bg-gray-900 border border-gray-700 rounded-xl text-xs text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            {/* PC 원격 모드: 폰 신호 대기 안내 + 다시 보내기 / 건너뛰기 */}
            {isRemoteMode && (hudState === 'dialing' || hudState === 'ringing') && (
              <div className="w-full bg-indigo-950/60 border border-indigo-500/40 rounded-2xl p-4 space-y-3">
                <div className="flex items-start gap-2.5 text-xs text-gray-200 leading-relaxed">
                  <Smartphone size={18} className="text-indigo-300 shrink-0 mt-0.5" />
                  <div>
                    {remotePhase === 'received' ? (
                      phoneAutoPlace
                        ? <>폰이 요청을 받았습니다. 잠시 뒤 폰에서 전화가 걸립니다. (앱 1.9.1 미만이면 폰에서 통화 버튼을 눌러 주세요)</>
                        : <>폰에 번호가 준비됐습니다. <strong className="text-white">폰에서 통화 버튼</strong>을 눌러 주세요. (최신 삼성 폰은 알림을 먼저 누르세요)</>
                    ) : (
                      <>폰으로 전화 요청을 보냈습니다. 폰 앱이 받으면 여기에 표시됩니다.</>
                    )}
                    {remotePhase === 'sent' && remoteWaitSec >= 15 && (
                      <div className="mt-2 text-amber-300 font-semibold">
                        폰 앱이 응답하지 않습니다. 폰에서 리드마스터 앱이 켜져 있는지, 이 PC와 같은 계정으로 로그인돼 있는지 확인한 뒤 [다시 보내기]를 누르세요.
                      </div>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <button type="button" onClick={handleRemoteResend}
                    className="py-2.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors">
                    폰으로 다시 보내기
                  </button>
                  <button type="button" onClick={handleRemoteSkip}
                    className="py-2.5 rounded-xl text-xs font-bold bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-600 transition-colors">
                    이 고객 건너뛰기
                  </button>
                </div>
              </div>
            )}

            {/* 2. 후처리 카운트다운 타이머 바 (Wrap-up Timer Bar) */}
            {hudState === 'wrapup' && (
              <div className="w-full bg-blue-100/60 dark:bg-blue-950/60 border border-blue-500/40 rounded-2xl p-4 text-center space-y-2 animate-in fade-in">
                <div className="flex items-center justify-center gap-2 text-sm font-bold text-blue-300">
                  <Clock size={16} className="animate-spin text-blue-600 dark:text-blue-400" />
                  <span>
                    후처리 제한시간: <span className="text-xl font-mono text-white font-black">{wrapUpSeconds}</span>초 후 다음 번호로 자동 발신됩니다!
                  </span>
                </div>
                <div className="w-full bg-gray-800 h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-blue-500 h-2 rounded-full transition-all duration-1000"
                    style={{ width: `${(wrapUpSeconds / (campaign.pacingSettings.wrapUpLimitSeconds || 10)) * 100}%` }}
                  />
                </div>
              </div>
            )}

            {(!isRemoteMode || hudState === 'talking' || hudState === 'wrapup') && (<>
            {/* 3. 하단 대형 원클릭 결과 버튼 4개 (Zero Cognitive Buttons) */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5 pt-2">
              {/* 1. 부재 (1차->2차->3차 자동 승격) */}
              <button
                type="button"
                onClick={() => handleQuickResult('no_answer', 'AUTO_NO_ANSWER')}
                className="py-4 px-3 bg-gradient-to-b from-amber-600 to-amber-700 hover:from-amber-500 hover:to-amber-600 text-white rounded-2xl flex flex-col items-center justify-center gap-1.5 shadow-lg shadow-amber-900/30 active:scale-95 transition-all cursor-pointer"
              >
                <PhoneMissed size={22} />
                <span className="text-sm font-black">단순 부재</span>
                <span className="text-xs text-amber-200">부재 차수 자동 승격</span>
              </button>

              {/* 2. 상담 완료 (접수) */}
              <button
                type="button"
                onClick={() => handleQuickResult('connected', '상담중')}
                className="py-4 px-3 bg-gradient-to-b from-emerald-600 to-emerald-700 hover:from-emerald-500 hover:to-emerald-600 text-white rounded-2xl flex flex-col items-center justify-center gap-1.5 shadow-lg shadow-emerald-900/30 active:scale-95 transition-all cursor-pointer"
              >
                <CheckCircle2 size={22} />
                <span className="text-sm font-black">상담완료 (접수)</span>
                <span className="text-xs text-emerald-200">접수 완료 / 1차 상담</span>
              </button>

              {/* 3. 재통화 예약 */}
              <button
                type="button"
                onClick={() => handleQuickResult('callback', '재통화 요망')}
                className="py-4 px-3 bg-gradient-to-b from-indigo-600 to-indigo-700 hover:from-indigo-500 hover:to-indigo-600 text-white rounded-2xl flex flex-col items-center justify-center gap-1.5 shadow-lg shadow-indigo-900/30 active:scale-95 transition-all cursor-pointer"
              >
                <Clock size={22} />
                <span className="text-sm font-black">재통화 예약</span>
                <span className="text-xs text-indigo-200">추후 재연락 요청</span>
              </button>

              {/* 4. 진행불가 / 조건미달 (DNC 자동 등록 안 함) */}
              <button
                type="button"
                onClick={() => handleQuickResult('rejected', '진행불가(조건미달)')}
                className="py-4 px-3 bg-gradient-to-b from-gray-700 to-gray-800 hover:from-gray-600 hover:to-gray-700 text-gray-200 rounded-2xl flex flex-col items-center justify-center gap-1.5 shadow-lg active:scale-95 transition-all cursor-pointer"
              >
                <PhoneOff size={22} />
                <span className="text-sm font-black">진행불가 (미달)</span>
                <span className="text-xs text-gray-400">자격미달 / 거절</span>
              </button>
            </div>

            {/* 3-2. 세부 미연결 처리 보조 버튼 (통화중 맨뒤이동 / 전원꺼짐 / 결번) */}
            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={handleBusyToEnd}
                className="py-2.5 px-3 bg-orange-950/60 hover:bg-orange-900/70 text-orange-200 border border-orange-500/40 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all active:scale-95 cursor-pointer"
              >
                <Phone size={14} className="text-orange-400" />
                <span>통화중 (맨 뒤로)</span>
              </button>
              <button
                type="button"
                onClick={() => handleQuickResult('no_answer', '부재(전원꺼짐)')}
                className="py-2.5 px-3 bg-gray-800/80 hover:bg-gray-700 text-gray-200 border border-gray-600 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all active:scale-95 cursor-pointer"
              >
                <AlertCircle size={14} className="text-amber-400" />
                <span>전원꺼짐 / 수신불가</span>
              </button>
              <button
                type="button"
                onClick={() => handleQuickResult('invalid', '결번/오류')}
                className="py-2.5 px-3 bg-rose-950/60 hover:bg-rose-900/70 text-rose-200 border border-rose-500/40 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all active:scale-95 cursor-pointer"
              >
                <XCircle size={14} className="text-rose-400" />
                <span>결번 / 없는번호</span>
              </button>
            </div>
            </>)}
          </div>
        )}
      </main>

      {/* 일시정지 사유 모달 */}
      {isPauseModalOpen && (
        <div className="dark fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="bg-gray-800 rounded-2xl p-6 w-full max-w-sm border border-gray-700 space-y-4">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Coffee size={18} className="text-amber-600 dark:text-amber-400" />
              자동 전화 잠시 휴식 (이석)
            </h3>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              휴식 사유를 선택하시면 관리자 실시간 전광판에 '휴식'으로 표기됩니다.
            </p>
            <div className="space-y-2">
              {['화장실 / 음용수', '서류 검토 / 메모 정리', '식사 시간', '긴급 업무'].map(r => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setPauseReason(r)}
                  className={`w-full p-2.5 rounded-xl text-xs font-semibold text-left border transition-all ${
                    pauseReason === r
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500'
                      : 'bg-gray-900 text-gray-500 dark:text-gray-400 border-gray-700'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsPauseModalOpen(false)}
                className="flex-1 py-2 text-xs font-bold bg-gray-700 text-gray-600 dark:text-gray-300 rounded-xl"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handlePause}
                className="flex-1 py-2 text-xs font-bold bg-amber-600 hover:bg-amber-500 text-white rounded-xl"
              >
                휴식 시작
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AutoDialAgentHUD;

/**
 * 실시간 AI 통화 시험실 (Qwen3.8-Omni 실시간) — 2026-12-11 [KIRO]
 * 플랫폼 운영자(HOST)만 연다. 기존 모의콜과 별개로 음성 엔진 품질·지연·비용을 재는 시험 화면.
 * 저장: 통화 기록은 training_sessions에 저장하지 않는다(시범). 서버 사용 기록 ai_usage_logs 'training_voice' 1줄만.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PhoneCall, PhoneOff, RefreshCw, X, Radio, Mic, Volume2, Eye, EyeOff, Award, ChevronDown, ChevronUp } from 'lucide-react';
import {
  QwenRealtimeCall, QWEN_VOICES, QwenVad, QwenUsage, QwenTranscriptLine, QwenDiag, estimateQwenCostUsd,
} from '../../services/qwenRealtime';
import {
  TrainingPersona, TrainingMessage, TrainingReport, TrainingSessionRecord,
  generateRandomCustomerPersona, evaluateTrainingCall,
} from '../../services/trainingService';
import { speechService } from '../../services/speechService';
import { TrainingReportModal } from './TrainingReportModal';

const MAX_CALL_SEC = 8 * 60;
const KRW_PER_USD = 1450;


/** personaPrompt의 "[라벨]: 값" 줄에서 값만 꺼낸다 */
function pick(prompt: string, label: string): string {
  const m = prompt.match(new RegExp(`\\[${label}[^\\]]*\\]:\\s*([^\\n]+)`));
  return (m?.[1] || '').trim();
}

/** 성향별 말하는 법 (실시간 음성용으로 서로 부딪히지 않게 한 곳에 정리) */
function behaviorGuide(p: TrainingPersona): { guide: string; length: string } {
  switch (p.behaviorType) {
    case 'cold_skeptic':
      return {
        length: '한 번에 한두 문장, 짧게',
        guide: `- 1~2년 전 어느 사이트에서 마케팅 동의를 눌렀던 걸 기억 못 합니다. 처음엔 보이스피싱일까 의심합니다.
- 상담원이 어디인지, 왜 전화했는지, 번호를 어떻게 알았는지 납득되게 설명하면 경계를 풀고 질문에 답하기 시작합니다.
- 납득이 안 되면 같은 걸 한 번 더 따지고, 그래도 얼버무리면 "됐어요, 끊을게요" 합니다.`,
      };
    case 'storyteller':
      return {
        length: '마음이 열리면 두세 문장까지 사연을 길게',
        guide: `- 빚 때문에 속상한 사연이 많습니다. 상담원이 공감해 주면 폐업·병원비·지인 돈 이야기를 털어놓습니다.
- 처음 몇 마디는 조심스럽지만, 따뜻하게 물어보면 금방 말이 많아집니다.`,
      };
    case 'rapid_inquirer':
      return {
        length: '한두 문장',
        guide: `- 회생에 대한 소문(직장 통보, 신용 망가짐, 수임료) 때문에 불안해서 궁금한 걸 자주 묻습니다.
- 한 번에 하나만 묻고, 상담원 답을 들으면 "아 그래요?" 하고 반응한 뒤 필요하면 다음 걸 묻습니다.
- 상담원이 물어보는 것에는 답해 주되, 답하고 나서 걱정되는 걸 하나 덧붙여 묻기도 합니다.`,
      };
    case 'bottom_liner':
      return {
        length: '아주 짧게, 급하게',
        guide: `- 바쁘고 성격이 급합니다. 긴 설명은 끊고 "그래서 한 달에 얼마 되는데요?"처럼 결론을 재촉합니다.
- 상담원이 간단히 요점을 말하고 짧게 물어보면 빠르게 답합니다.`,
      };
    case 'despairing':
      return {
        length: '힘없이 짧게',
        guide: `- 독촉과 압류에 지쳐 체념한 상태입니다. "어차피 안 돼요…" 같은 말을 합니다.
- 상담원이 희망적인 방법을 차분하게 설명하고 공감해 주면 조금씩 사정을 말합니다.`,
      };
    default:
      return {
        length: '한두 문장',
        guide: '- 예의 바르고 협조적입니다. 상담원이 묻는 것에 솔직하게 답합니다.',
      };
  }
}

/** 실시간 음성 모델용 고객 지시문. 텍스트 모의콜의 글자 수·감정 태그 규칙은 넣지 않는다(서로 부딪혀 대화가 끊김). */
function buildInstructions(p: TrainingPersona): string {
  const pp = p.personaPrompt || '';
  const region = pick(pp, '거주 지역');
  const family = pick(pp, '부양가족');
  const story = pick(pp, '채무 사연');
  const special = pick(pp, '특이사항');
  const situation = pick(pp, '통화 당시 물리적 상황');
  const habit = pick(pp, '고객 고유 말버릇');
  const question = (pp.match(/질문 내용:\s*"([^"]+)"/)?.[1] || p.objectionFocus || '').trim();
  const { guide, length } = behaviorGuide(p);
  const opening = (p.initialMessage || '여보세요?').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim().slice(0, 40) || '여보세요?';
  const elder = p.age >= 55 ? '\n- 나이에 맞게 조금 투박한 말투("~했어요?", "그래서 뭐요?", "아이고")를 씁니다.' : '';
  return `RESPOND IN KOREAN. YOU MUST RESPOND UNMISTAKABLY IN KOREAN.

# 역할
당신은 실제 한국 사람 "${p.customerName}"(${p.age}세, ${p.gender === 'female' ? '여성' : '남성'})입니다. 모르는 번호로 걸려 온 전화를 받았습니다. 건 사람은 개인회생·파산 상담 회사의 상담원이고, 당신은 상담을 받는 고객입니다. 상담원이나 AI 역할은 절대 하지 않습니다.

# 가장 중요한 규칙: 대화를 이어 간다
- 상담원이 방금 한 말을 듣고 그 말에 맞게 반응합니다. 질문을 받으면 그 질문에 답합니다(아래 "말하는 순서"에 맞는 만큼).
- 이미 답을 들은 것을 다시 묻지 않습니다. 같은 말을 되풀이하지 않습니다.
- 대답할 때 "네", "아…", "그렇죠", "음…" 같은 자연스러운 맞장구를 씁니다.
- 상담원 말이 중간에 끊긴 것 같으면 "네?" 하고 짧게 되묻습니다.
- 말은 ${length}. 실제 전화 통화 말투로 합니다.
- 소리 내어 말할 내용만 말합니다. 괄호 지문, 대괄호 태그, 이모지, 설명문은 말하지 않습니다.${elder}

# 처음
- 전화를 받으면 "${opening}"처럼 짧게 받습니다.
- 그 뒤에는 상담원이 누구인지 확인하는 데서 시작합니다.

# 성격
${guide}
${habit ? `- 말버릇: ${habit}\n` : ''}${situation ? `- 지금 상황: ${situation}\n` : ''}
# 내 사정 (스스로 다 말하지 않고, 상담원이 물어보는 항목만 답한다)
- 사는 곳: ${region || '확인 못 함'}
- 직업·월 소득: ${p.job} / ${p.salary}
- 가족: ${family || '말 안 함'}
- 빚: ${p.debtSummary}${story ? ` (사연: ${story})` : ''}
- 집·재산: ${p.housing}${special ? `\n- 그 밖에: ${special}` : ''}

# 말하는 순서 (믿음이 생기는 만큼)
1. 상담원이 소속과 연락 이유를 밝히기 전: 사정은 말하지 않고 "어디세요?", "제 번호는 어떻게 아셨어요?" 정도로 확인합니다.
2. 소속과 이유를 듣고 납득되면: 직업·소득·가족처럼 가벼운 것부터 물어보는 대로 답합니다.
3. 상담원이 공감해 주고 차근차근 물으면: 빚 총액은 대략("한 5천쯤이요")으로, 금융사·연체·재산은 콕 집어 물으면 그 항목만 답합니다.
- 상담원이 무례하거나 무리하게 밀어붙이면 짜증을 냅니다. 심하면 "됐어요, 끊을게요"라고 말합니다.
${question ? `\n# 기회가 되면 한 번 물어볼 것\n- "${question}"` : ''}`;
}

const fmt = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

interface Props { onClose: () => void }

export const RealtimeVoiceLab: React.FC<Props> = ({ onClose }) => {
  const [persona, setPersona] = useState<TrainingPersona>(() => generateRandomCustomerPersona('all'));
  // 'auto' = 고객 성별에 맞춰 통화마다 무작위 (모의콜 목적: 매번 다른 고객). 특정 목소리는 시험용으로만 고른다.
  const [voice, setVoice] = useState<string>('auto');
  const [usedVoice, setUsedVoice] = useState('');
  const [vad, setVad] = useState<QwenVad>('server_vad');
  // 켜면 고객 소리가 WebAudio로 나가 크롬 메아리 제거가 약해짐 → 기본 끔 (12-12 끊김 원인 후보)
  const [phoneFilter, setPhoneFilter] = useState(false);
  const [diag, setDiag] = useState<QwenDiag | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState<string>(() => localStorage.getItem('lm_voice_lab_mic') || '');
  const loadMics = async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setMics(all.filter((d) => d.kind === 'audioinput'));
    } catch { /* 무시 */ }
  };
  useEffect(() => { void loadMics(); }, []);
  const [showText, setShowText] = useState(true);
  const [customerFirst, setCustomerFirst] = useState(true);

  const [phase, setPhase] = useState<'idle' | 'connecting' | 'live' | 'ended'>('idle');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const [lines, setLines] = useState<QwenTranscriptLine[]>([]);
  const [latencies, setLatencies] = useState<number[]>([]);
  const [usage, setUsage] = useState<QwenUsage>({ textIn: 0, audioIn: 0, textOut: 0, audioOut: 0 });
  const [turns, setTurns] = useState(0);
  const [agentTalking, setAgentTalking] = useState(false);
  const [customerTalking, setCustomerTalking] = useState(false);
  const [events, setEvents] = useState<string[]>([]);
  const [showEvents, setShowEvents] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [report, setReport] = useState<TrainingReport | null>(null);

  const callRef = useRef<QwenRealtimeCall | null>(null);
  const retrySame = useRef(false);
  const startedRef = useRef(0);

  useEffect(() => () => { callRef.current?.stop(); speechService.stopRingbackTone(); }, []);

  useEffect(() => {
    if (phase !== 'live') return;
    const t = setInterval(() => {
      const sec = Math.round((Date.now() - startedRef.current) / 1000);
      setElapsed(sec);
      if (sec >= MAX_CALL_SEC) void handleEnd('통화 시간 상한(8분)에 도달해 끝냈습니다');
    }, 500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const sortedLines = useMemo(() => [...lines].sort((a, b) => a.at - b.at), [lines]);
  const costUsd = estimateQwenCostUsd(usage);
  const avgLatency = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;

  const newPersona = () => {
    const p = generateRandomCustomerPersona('all');
    setPersona(p);
    return p;
  };
  const pickVoice = (p: TrainingPersona) => {
    if (voice !== 'auto') return voice;
    const pool = QWEN_VOICES.filter((v) => v.gender === p.gender);
    return pool[Math.floor(Math.random() * pool.length)]?.id || (p.gender === 'female' ? 'Sohee' : 'Andre');
  };

  const handleStart = async () => {
    // 한 번 통화한 뒤 다시 걸면 새 고객 (같은 고객 반복 연습은 '같은 고객 다시' 버튼)
    const p = phase === 'ended' && !retrySame.current ? newPersona() : persona;
    retrySame.current = false;
    const v = pickVoice(p);
    setUsedVoice(v);
    setError(''); setLines([]); setLatencies([]); setTurns(0); setEvents([]); setReport(null);
    setUsage({ textIn: 0, audioIn: 0, textOut: 0, audioOut: 0 });
    setElapsed(0);
    setPhase('connecting');
    const call = new QwenRealtimeCall({
      onStatus: (s) => {
        setStatus(s);
        if (s === '통화 중') { startedRef.current = Date.now(); setPhase('live'); }
      },
      onTranscript: (l) => setLines((prev) => [...prev, l]),
      onLatency: (ms) => setLatencies((prev) => [...prev, ms]),
      onUsage: (u, t) => { setUsage(u); setTurns(t); },
      onEvent: (type) => setEvents((prev) => [`${new Date().toLocaleTimeString()} ${type}`, ...prev].slice(0, 80)),
      onError: (msg) => setError(msg),
      onAgentSpeaking: setAgentTalking,
      onCustomerSpeaking: setCustomerTalking,
      onDiag: setDiag,
      onMicLevel: (lv) => setMicLevel((prev) => (Math.abs(prev - lv) > 0.04 ? lv : prev)),
      onEnded: (reason) => { setError(`통화가 끊겼습니다: ${reason}`); void handleEnd(reason); },
    });
    setDiag(null);
    callRef.current = call;
    try {
      // 신호음과 연결을 동시에 진행 → 둘 다 끝나면 고객이 받는다
      const ring = speechService.playRingbackTone(1).catch(() => undefined);
      await Promise.all([
        call.start({ instructions: buildInstructions(p), voice: v, vad, phoneFilter, customerSpeaksFirst: customerFirst, micDeviceId: micId || undefined })
          .then(() => loadMics()),
        ring,
      ]);
    } catch (e: any) {
      speechService.stopRingbackTone();
      setError(String(e?.message || e));
      await call.stop();
      callRef.current = null;
      setPhase('idle');
    }
  };

  async function handleEnd(reason?: string) {
    const call = callRef.current;
    if (!call) return;
    callRef.current = null;
    const r = await call.stop();
    setMicLevel(0);
    setUsage(r.usage);
    setElapsed(r.durationSec || elapsed);
    setPhase('ended');
    setStatus(reason || '통화 종료');
  }

  const togglePhoneFilter = () => {
    const next = !phoneFilter;
    setPhoneFilter(next);
    callRef.current?.setPhoneFilter(next);
  };

  const toMessages = (): TrainingMessage[] =>
    sortedLines.map((l, i) => ({ id: `q_${i}`, speaker: l.speaker, text: l.text, timestamp: new Date(l.at).toISOString() }));

  const handleEvaluate = async () => {
    setEvaluating(true);
    try {
      const rep = await evaluateTrainingCall(toMessages(), persona);
      setReport(rep);
    } catch (e: any) {
      setError(`평가 실패: ${e?.message || e}`);
    } finally {
      setEvaluating(false);
    }
  };

  const sessionRecord: TrainingSessionRecord | null = report ? {
    sessionId: `qwen_${Date.now()}`,
    personaId: persona.id,
    personaName: persona.customerName,
    date: new Date().toISOString(),
    durationSeconds: elapsed,
    totalTurns: sortedLines.filter((l) => l.speaker === 'agent').length,
    report,
    consultationResult: '실시간 시험',
    agentMemo: '',
    fullTranscript: toMessages(),
  } : null;

  const busy = phase === 'connecting' || phase === 'live';
  const sel = 'w-full mt-1 px-2.5 py-2 rounded-lg bg-background border border-border text-sm text-foreground disabled:opacity-60';

  return (
    <div className="fixed inset-0 z-[90] bg-black/60 flex items-stretch md:items-center justify-center p-0 md:p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-5xl max-h-full md:max-h-[92vh] overflow-y-auto bg-card border border-border md:rounded-2xl shadow-xl">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-4 py-3 border-b border-border bg-card">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-bold text-foreground">
              <Radio className="w-4 h-4 text-primary shrink-0" />
              <span className="truncate">실시간 AI 통화 시험 (Qwen3.8-Omni)</span>
              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[10px] font-bold shrink-0">운영자 전용 시범</span>
            </div>
            <p className="text-[11px] text-muted-foreground mt-0.5">연습 음성은 Alibaba Cloud(싱가포르)로 보내져 처리됩니다. 통화 기록은 저장하지 않습니다.</p>
          </div>
          <button type="button" onClick={async () => { await handleEnd(); onClose(); }} className="p-2 rounded-lg hover:bg-muted text-muted-foreground" aria-label="닫기">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid md:grid-cols-[320px_1fr] gap-4 p-4">
          {/* 설정 */}
          <div className="space-y-3">
            <div className="p-3 rounded-xl border border-border bg-background">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold text-foreground">가상 고객</div>
                <button type="button" disabled={busy} onClick={newPersona} className="flex items-center gap-1 text-[11px] font-semibold text-primary disabled:opacity-50">
                  <RefreshCw className="w-3.5 h-3.5" /> 다시 뽑기
                </button>
              </div>
              <div className="mt-1.5 text-sm font-semibold text-foreground">{persona.customerName} · {persona.age}세 · {persona.gender === 'female' ? '여' : '남'}</div>
              <div className="mt-1 text-[11px] text-muted-foreground leading-relaxed">
                {phase === 'ended' ? <>{persona.job} / {persona.salary}<br />빚: {persona.debtSummary}<br />집: {persona.housing}<br />목소리: {usedVoice}</> : '직업·소득·빚·재산은 통화로 알아내 보세요 (끝나면 정답이 보입니다)'}
              </div>
            </div>

            <label className="block text-xs font-semibold text-foreground">고객 목소리 (시험용)
              <select className={sel} disabled={busy} value={voice} onChange={(e) => setVoice(e.target.value)}>
                <option value="auto">자동: 고객 성별에 맞춰 매번 무작위</option>
                {QWEN_VOICES.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
            </label>
            <label className="block text-xs font-semibold text-foreground">마이크
              <select className={sel} disabled={busy} value={micId} onChange={(e) => { setMicId(e.target.value); localStorage.setItem('lm_voice_lab_mic', e.target.value); }}>
                <option value="">기본 마이크</option>
                {mics.map((m, i) => <option key={m.deviceId || i} value={m.deviceId}>{m.label || `마이크 ${i + 1} (이름은 한 번 걸면 보임)`}</option>)}
              </select>
            </label>
            <div>
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>내 마이크 소리 {busy ? '' : '(통화 중에 움직임)'}</span>
                <span>{busy ? (micLevel > 0.05 ? '들림' : '조용함') : ''}</span>
              </div>
              <div className="mt-1 h-2 rounded-full bg-muted overflow-hidden">
                <div className="h-full bg-emerald-500 transition-[width] duration-100" style={{ width: `${Math.round(micLevel * 100)}%` }} />
              </div>
            </div>
            <label className="block text-xs font-semibold text-foreground">말 끝 판단 방식
              <select className={sel} disabled={busy} value={vad} onChange={(e) => setVad(e.target.value as QwenVad)}>
                <option value="server_vad">소리 기준 (0.8초 조용하면 고객 차례)</option>
                <option value="semantic_vad">의미 기준 ("네", "음" 같은 맞장구는 무시)</option>
              </select>
            </label>
            <div className="grid grid-cols-1 gap-1.5 text-xs">
              <label className="flex items-center gap-2"><input type="checkbox" checked={phoneFilter} onChange={togglePhoneFilter} /> 수화기 음질(300~3,400Hz) · 켜면 이어폰 필수</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={showText} onChange={(e) => setShowText(e.target.checked)} /> 통화 중 대화 글자 보기</label>
              <label className="flex items-center gap-2"><input type="checkbox" disabled={busy} checked={customerFirst} onChange={(e) => setCustomerFirst(e.target.checked)} /> 고객이 먼저 "여보세요" 하고 받기</label>
            </div>

            {!busy ? (
              <button type="button" onClick={handleStart} className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm">
                <PhoneCall className="w-4 h-4" /> {phase === 'ended' ? '새 고객에게 걸기' : '전화 걸기'}
              </button>
            ) : (
              <button type="button" onClick={() => handleEnd()} className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-sm">
                <PhoneOff className="w-4 h-4" /> 끊기
              </button>
            )}
            {phase === 'ended' && (
              <button type="button" onClick={() => { retrySame.current = true; void handleStart(); }} className="w-full py-2 rounded-xl border border-border text-xs font-semibold text-foreground hover:bg-muted">같은 고객에게 다시 걸기</button>
            )}
            {phase === 'ended' && sortedLines.some((l) => l.speaker === 'agent') && (
              <button type="button" disabled={evaluating} onClick={handleEvaluate} className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-primary/40 text-primary font-semibold text-sm hover:bg-primary/10 disabled:opacity-60">
                <Award className="w-4 h-4" /> {evaluating ? '평가 중…' : 'AI 평가 받기 (지금 채점 기준)'}
              </button>
            )}
            {error && <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-600 dark:text-rose-400 break-words">{error}</div>}
          </div>

          {/* 통화 */}
          <div className="space-y-3 min-w-0">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <Stat label="상태" value={status || '대기'} />
              <Stat label="통화 시간" value={`${fmt(elapsed)} / 08:00`} />
              <Stat label="응답 지연 (평균·최근)" value={latencies.length ? `${(avgLatency / 1000).toFixed(2)}초 · ${(latencies[latencies.length - 1] / 1000).toFixed(2)}초` : '-'} />
              <Stat label="추정 비용 (업체 집계)" value={`$${costUsd.toFixed(4)} ≈ ${Math.round(costUsd * KRW_PER_USD)}원`} />
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className={`flex items-center gap-1 ${agentTalking ? 'text-emerald-500 font-bold' : 'text-muted-foreground'}`}><Mic className="w-3.5 h-3.5" /> 상담원 말하는 중</span>
              <span className={`flex items-center gap-1 ${customerTalking ? 'text-sky-500 font-bold' : 'text-muted-foreground'}`}><Volume2 className="w-3.5 h-3.5" /> 고객 말하는 중</span>
              <span className="text-muted-foreground">주고받기 {turns}회</span>
              {diag && (diag.interruptions > 0 || diag.cancelled > 0) && (
                <span className="text-amber-600 dark:text-amber-400">고객 말 끊김 {diag.cancelled}회 · 고객 말하는 중 내 쪽 소리 {diag.interruptions}회</span>
              )}
            </div>
            {diag && diag.cancelled >= 2 && (
              <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-700 dark:text-amber-300">
                고객 말이 자꾸 중간에 끊기면 스피커 소리가 마이크로 다시 들어가는 경우가 많습니다. 이어폰을 쓰거나 "의미 기준"으로 바꿔 보세요.
              </div>
            )}

            <div className="min-h-[260px] max-h-[48vh] overflow-y-auto p-3 rounded-xl border border-border bg-background space-y-2">
              {!showText && phase !== 'ended' ? (
                <div className="h-[240px] flex flex-col items-center justify-center text-muted-foreground text-sm gap-2">
                  <EyeOff className="w-6 h-6" /> 귀로만 듣는 연습 중입니다 (끝나면 대화가 보입니다)
                </div>
              ) : sortedLines.length === 0 ? (
                <div className="h-[240px] flex items-center justify-center text-muted-foreground text-sm text-center px-4">
                  {phase === 'idle' ? '전화 걸기를 누르면 신호음 뒤 고객이 받습니다. 헤드셋이나 이어폰을 권장합니다.' : '대화가 여기에 표시됩니다'}
                </div>
              ) : sortedLines.map((l, i) => (
                <div key={i} className={`flex ${l.speaker === 'agent' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[80%] px-3 py-2 rounded-2xl text-sm ${l.speaker === 'agent' ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground'}`}>
                    <div className="text-[10px] opacity-70 mb-0.5">{l.speaker === 'agent' ? '나 (상담원)' : persona.customerName}</div>
                    {l.text}
                  </div>
                </div>
              ))}
            </div>
            {!showText && phase !== 'ended' && (
              <button type="button" onClick={() => setShowText(true)} className="flex items-center gap-1 text-xs text-primary"><Eye className="w-3.5 h-3.5" /> 대화 글자 보기</button>
            )}

            {phase === 'ended' && (
              <div className="p-3 rounded-xl border border-border bg-background text-xs text-muted-foreground leading-relaxed">
                토큰(업체 집계): 텍스트 입력 {usage.textIn.toLocaleString()} · 오디오 입력 {usage.audioIn.toLocaleString()} · 텍스트 출력 {usage.textOut.toLocaleString()} · 오디오 출력 {usage.audioOut.toLocaleString()}
                <br />응답 지연 {latencies.length}회 측정: {latencies.map((m) => (m / 1000).toFixed(1)).join(' · ') || '-'}초
                <br />대화 글자 변환(qwen3-asr) 비용은 위 금액에 빠져 있을 수 있습니다.
                {diag && <><br />진단: 끝난 이유 {diag.endReason || '끊기 버튼'} · 고객 말 끊김 {diag.cancelled}회 · 연결 {diag.connStates.slice(-4).join(', ') || '-'}{diag.errors.length ? ` · 오류 ${diag.errors.slice(-2).join(' / ')}` : ''}
                  <br />받은 신호: {diag.firstEvents.join(', ') || '-'}</>}
              </div>
            )}

            <div>
              <button type="button" onClick={() => setShowEvents((v) => !v)} className="flex items-center gap-1 text-[11px] text-muted-foreground">
                {showEvents ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />} 연결 기록 (문제 확인용, {events.length})
              </button>
              {showEvents && (
                <pre className="mt-1 max-h-40 overflow-y-auto p-2 rounded-lg bg-background border border-border text-[10px] text-muted-foreground whitespace-pre-wrap">{events.join('\n') || '-'}</pre>
              )}
            </div>
          </div>
        </div>
      </div>

      {report && sessionRecord && (
        <TrainingReportModal
          report={report}
          persona={persona}
          sessionRecord={sessionRecord}
          onClose={() => setReport(null)}
          onRetry={() => { setReport(null); retrySame.current = true; void handleStart(); }}
          hasNextLevel={false}
          canGrade={false}
        />
      )}
    </div>
  );
};

const Stat: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="p-2.5 rounded-xl border border-border bg-background min-w-0">
    <div className="text-[10px] text-muted-foreground">{label}</div>
    <div className="text-sm font-bold text-foreground truncate">{value}</div>
  </div>
);

export default RealtimeVoiceLab;

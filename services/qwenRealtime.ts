/**
 * Qwen3.8-Omni-Flash-Realtime 실시간 음성 통화 (모의콜 시범, 2026-12-11 [KIRO])
 *
 * 흐름: 마이크 → RTCPeerConnection → 연결 요청(SDP)은 서버 함수 training-voice가 대신 보냄(키는 서버에만)
 *       → 이후 소리는 브라우저 ↔ Alibaba(싱가포르) 직접. 이벤트는 DataChannel(서버 채널 이름 'txt').
 * 문서: https://www.alibabacloud.com/help/en/model-studio/realtime
 * 단가(싱가포르, 100만 토큰): 텍스트 입력 $0.23 · 오디오 입력 $0.93 · 텍스트 출력 $0.70 · 오디오 출력 $1.87
 */
import { supabase } from './supabase';

export const QWEN_PRICE_PER_M = { textIn: 0.23, audioIn: 0.93, textOut: 0.7, audioOut: 1.87 };

export interface QwenVoiceOption { id: string; label: string; gender: 'female' | 'male' }
/** 공식 음성 목록 중 한국어 가능 음성 (한국인 설정은 Sohee 1개, 나머지는 억양 확인용) */
export const QWEN_VOICES: QwenVoiceOption[] = [
  { id: 'Sohee', label: 'Sohee (여, 한국인 설정)', gender: 'female' },
  { id: 'Katerina', label: 'Katerina (여, 성숙한 톤)', gender: 'female' },
  { id: 'Serena', label: 'Serena (여, 부드러움)', gender: 'female' },
  { id: 'Tina', label: 'Tina (여, 기본)', gender: 'female' },
  { id: 'Maia', label: 'Maia (여, 차분)', gender: 'female' },
  { id: 'Andre', label: 'Andre (남, 차분·안정)', gender: 'male' },
  { id: 'Raymond', label: 'Raymond (남, 맑은 톤)', gender: 'male' },
  { id: 'Ryan', label: 'Ryan (남, 힘 있는 톤)', gender: 'male' },
  { id: 'Theo Calm', label: 'Theo Calm (남, 조용함)', gender: 'male' },
  { id: 'Li Cassian', label: 'Li Cassian (남, 말수 적음)', gender: 'male' },
  { id: 'Arda', label: 'Arda (남, 담백)', gender: 'male' },
  { id: 'Aiden', label: 'Aiden (남, 젊음)', gender: 'male' },
];

export type QwenVad = 'server_vad' | 'semantic_vad';

export interface QwenUsage { textIn: number; audioIn: number; textOut: number; audioOut: number }
export interface QwenTranscriptLine { speaker: 'agent' | 'customer'; text: string; at: number }

export interface QwenCallbacks {
  onStatus?: (s: string) => void;
  onTranscript?: (line: QwenTranscriptLine) => void;
  onLatency?: (ms: number) => void;
  onUsage?: (u: QwenUsage, turns: number) => void;
  onEvent?: (type: string, raw: any) => void;
  onError?: (msg: string) => void;
  onAgentSpeaking?: (speaking: boolean) => void;
  onCustomerSpeaking?: (speaking: boolean) => void;
  /** 통화가 저절로 끝났을 때 (연결 끊김·서버 종료) */
  onEnded?: (reason: string) => void;
  onDiag?: (d: QwenDiag) => void;
  /** 내 마이크 소리 크기 0~1 */
  onMicLevel?: (level: number) => void;
}

export interface QwenDiag {
  /** 고객이 말하는 중에 상담원 쪽 소리가 잡힌 횟수 (메아리·끼어들기) */
  interruptions: number;
  /** 고객 답이 중간에 끊긴 횟수 (response.done status ≠ completed) */
  cancelled: number;
  connStates: string[];
  errors: string[];
  endReason: string;
  firstEvents: string[];
}

export interface QwenStartOptions {
  instructions: string;
  voice: string;
  vad: QwenVad;
  phoneFilter: boolean;
  /** 고객이 먼저 "여보세요?" 하고 받게 한다 */
  customerSpeaksFirst: boolean;
  /** 고른 마이크 장치 (없으면 기본 장치) */
  micDeviceId?: string;
  /** 자주 쓰는 단어 → 받아쓰기 힌트 (업체가 안 받으면 조용히 빼고 진행) */
  vocabulary?: string[];
}

export function estimateQwenCostUsd(u: QwenUsage): number {
  const p = QWEN_PRICE_PER_M;
  return (u.textIn * p.textIn + u.audioIn * p.audioIn + u.textOut * p.textOut + u.audioOut * p.audioOut) / 1_000_000;
}

function normalizeSdp(sdp: string): string {
  let s = String(sdp).trim().replace(/\r?\n/g, '\r\n');
  if (!s.endsWith('\r\n')) s += '\r\n';
  return s;
}

async function invokeVoice(body: Record<string, unknown>): Promise<any> {
  if (!supabase) throw new Error('서버 연결이 설정되지 않았습니다');
  const { data, error } = await supabase.functions.invoke('training-voice', { body });
  if (error) {
    let msg = error.message || '서버 함수 오류';
    try {
      const ctx: any = (error as any).context;
      if (ctx && typeof ctx.json === 'function') {
        const j = await ctx.json();
        if (j?.error) msg = j.error;
      }
    } catch { /* 본문 없음 */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

// ── 복제 목소리 (2026-12-12) ────────────────────────────────────────────────
export interface ClonedVoice { voice: string; label: string; gender: 'male' | 'female'; ageBand: string; createdAt: string; createdBy: string }

export async function listClonedVoices(): Promise<ClonedVoice[]> {
  const d = await invokeVoice({ action: 'voice_list' });
  return Array.isArray(d?.voices) ? d.voices : [];
}
export async function createClonedVoice(input: { file: File; label: string; gender: 'male' | 'female'; ageBand: string; consent: boolean }): Promise<ClonedVoice> {
  if (input.file.size > 8 * 1024 * 1024) throw new Error('파일이 8MB를 넘습니다. 10~20초 길이로 잘라 주세요');
  const buf = new Uint8Array(await input.file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  const ext = input.file.name.split('.').pop()?.toLowerCase() || '';
  const mime = input.file.type || (ext === 'mp3' ? 'audio/mpeg' : ext === 'wav' ? 'audio/wav' : ext === 'm4a' ? 'audio/mp4' : '');
  const d = await invokeVoice({ action: 'voice_create', data: btoa(bin), mime, label: input.label, gender: input.gender, ageBand: input.ageBand, consent: input.consent });
  return d.voice;
}
export async function deleteClonedVoice(voice: string): Promise<void> {
  await invokeVoice({ action: 'voice_delete', voice });
}
/** 고객 나이대·성별에 맞는 복제 목소리 (같은 나이대 → ±10살 → 없음) */
export function matchClonedVoice(voices: ClonedVoice[], gender: 'male' | 'female', ageBand: string): ClonedVoice | null {
  const same = voices.filter((v) => v.gender === gender && v.ageBand === ageBand);
  const near = voices.filter((v) => v.gender === gender && Math.abs(Number(v.ageBand) - Number(ageBand)) === 10);
  const pool = same.length ? same : near;
  return pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
}

/** 통화 전 마이크 시험: 고른 장치로 seconds초 동안 소리 크기를 재서 최대값(0~1)을 돌려준다 */
export async function testMicrophone(deviceId: string | undefined, seconds: number, onLevel: (lv: number) => void): Promise<{ peak: number; label: string }> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const track = stream.getAudioTracks()[0];
  const AC = window.AudioContext || (window as any).webkitAudioContext;
  const ctx: AudioContext = new AC();
  try { await ctx.resume(); } catch { /* 무시 */ }
  const an = ctx.createAnalyser(); an.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Uint8Array(an.fftSize);
  let peak = 0;
  const end = performance.now() + seconds * 1000;
  await new Promise<void>((resolve) => {
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / buf.length);
      peak = Math.max(peak, rms);
      onLevel(Math.min(1, rms * 8));
      if (performance.now() < end) requestAnimationFrame(tick); else resolve();
    };
    requestAnimationFrame(tick);
  });
  stream.getTracks().forEach((t) => t.stop());
  try { await ctx.close(); } catch { /* 무시 */ }
  onLevel(0);
  return { peak, label: track.label || '' };
}

/**
 * 받아 적은 글자 정리: 중국어 감탄사(呃·嗯·啊…)는 한국어 소리로 바꾸고,
 * 그래도 한자만 남은 줄은 버린다 (한국어 통화에 한자 줄이 나오지 않게).
 */
const FILLER_MAP: Record<string, string> = { '呃': '어', '嗯': '음', '啊': '아', '哦': '오', '唉': '아이고', '诶': '에', '欸': '에', '喂': '여보세요', '哎': '아', '嘿': '헤', '哈': '하', '嗯嗯': '음음' };
export function cleanKoreanTranscript(text: string): string {
  let t = String(text || '');
  for (const [zh, ko] of Object.entries(FILLER_MAP)) t = t.split(zh).join(ko);
  t = t.replace(/[。，、！？]/g, (m) => ({ '。': '.', '，': ',', '、': ',', '！': '!', '？': '?' } as Record<string, string>)[m] || m);
  const han = (t.match(/[\u4e00-\u9fff]/g) || []).length;
  const hangul = (t.match(/[\uac00-\ud7a3]/g) || []).length;
  if (han > 0 && hangul === 0) return '';      // 한자만 있는 줄은 버림
  return t.replace(/[\u4e00-\u9fff]+/g, '').replace(/\s{2,}/g, ' ').trim();
}

export class QwenRealtimeCall {
  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private ctx: AudioContext | null = null;
  private srcNode: MediaStreamAudioSourceNode | null = null;
  private hp: BiquadFilterNode | null = null;
  private lp: BiquadFilterNode | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId = 0;
  private sendCh: RTCDataChannel | null = null;
  private clientCh: RTCDataChannel | null = null;
  private logId: string | null = null;
  private startedAt = 0;
  private speechStoppedAt = 0;
  private lastStopWall = 0;
  private responseStartWall = 0;
  private customerSpeaking = false;
  private turns = 0;
  private usage: QwenUsage = { textIn: 0, audioIn: 0, textOut: 0, audioOut: 0 };
  private sessionReady = false;
  private updated = false;
  private greetPending = false;
  private greetTries = 0;
  /** 'idle' → 'sent'(받아쓰기 힌트 보냄, 응답 대기) → 'ok' | 'rejected' */
  private vocabState: 'idle' | 'sent' | 'ok' | 'rejected' = 'idle';
  private voiceRetry = false;
  private opts: QwenStartOptions | null = null;
  private closed = false;
  private phoneFilter = false;
  private diag: QwenDiag = { interruptions: 0, cancelled: 0, connStates: [], errors: [], endReason: '', firstEvents: [] };
  private responding = false;
  private micTrack: MediaStreamTrack | null = null;
  private micSender: RTCRtpSender | null = null;
  private micPeak = 0;
  private micRaf = 0;
  private speechCount = 0;

  constructor(private cb: QwenCallbacks = {}) {}

  get durationSec(): number { return this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0; }
  get turnCount(): number { return this.turns; }
  get currentUsage(): QwenUsage { return { ...this.usage }; }

  async start(opts: QwenStartOptions): Promise<void> {
    this.opts = opts;
    this.phoneFilter = opts.phoneFilter;
    this.cb.onStatus?.('마이크 준비 중…');
    // 오디오는 사용자 클릭 시점에 만든다 (모바일 자동재생 막힘 방지)
    const AC = window.AudioContext || (window as any).webkitAudioContext;
    this.ctx = AC ? new AC() : null;
    try { await this.ctx?.resume(); } catch { /* 무시 */ }

    try {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(opts.micDeviceId ? { deviceId: { exact: opts.micDeviceId } } : {}),
          echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
        },
      });
    } catch (e: any) {
      throw new Error(e?.name === 'NotAllowedError' ? '마이크 권한이 꺼져 있습니다. 브라우저(앱) 설정에서 마이크를 허용해 주세요' : `마이크를 열 수 없습니다 (${e?.name || e})`);
    }
    const micTrack = this.localStream.getAudioTracks()[0];
    this.micTrack = micTrack;
    this.diag.connStates.push(`mic:${(micTrack.label || '?').slice(0, 40)} ${micTrack.readyState}${micTrack.muted ? ' muted' : ''}`);
    micTrack.onmute = () => { this.diag.connStates.push(`mic-muted@${this.durationSec}s`); this.emitDiag(); };
    micTrack.onended = () => { this.diag.connStates.push(`mic-ended@${this.durationSec}s`); this.emitDiag(); this.cb.onError?.('마이크가 꺼졌습니다 (다른 프로그램이 마이크를 가져갔거나 장치가 빠짐)'); };
    this.startMicMeter();

    const pc = new RTCPeerConnection();
    this.pc = pc;
    // 12-12: track.enabled=false로 막아 두던 방식 대신 공식 예제처럼 보낼 트랙을 비워 두었다가(replaceTrack) 세션이 준비되면 넣는다
    this.micSender = pc.addTrack(micTrack, this.localStream);
    await this.micSender.replaceTrack(null);

    this.audioEl = new Audio();
    this.audioEl.autoplay = true;
    (this.audioEl as any).playsInline = true;
    pc.ontrack = (ev) => {
      if (ev.track.kind !== 'audio') return;
      this.remoteStream = ev.streams[0] || new MediaStream([ev.track]);
      this.audioEl!.srcObject = this.remoteStream;
      this.audioEl!.play().catch(() => { /* 다음 사용자 동작에서 다시 시도 */ });
      this.wireAudioGraph();
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      this.diag.connStates.push(`conn:${st}@${this.durationSec}s`);
      this.emitDiag();
      if (this.closed) return;
      if (st === 'failed' || st === 'closed') this.endBy(`인터넷 연결이 끊겼습니다 (${st})`);
      if (st === 'disconnected') {
        // 잠깐 끊겼다 다시 붙는 경우가 있어 4초 기다린다
        setTimeout(() => {
          if (!this.closed && pc.connectionState === 'disconnected') this.endBy('인터넷 연결이 끊겼습니다 (4초 넘게 끊김)');
        }, 4000);
      }
    };
    pc.oniceconnectionstatechange = () => { this.diag.connStates.push(`ice:${pc.iceConnectionState}@${this.durationSec}s`); };

    this.clientCh = pc.createDataChannel('oai-events');
    this.clientCh.onmessage = (e) => this.handleMessage(e.data, this.clientCh!);
    this.clientCh.onclose = () => this.onChannelClosed('oai-events');
    pc.ondatachannel = (ev) => {
      const ch = ev.channel;
      ch.onmessage = (e) => this.handleMessage(e.data, ch);
      ch.onclose = () => this.onChannelClosed(ch.label);
    };

    this.cb.onStatus?.('연결 요청 만드는 중…');
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await new Promise<void>((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      const t = setTimeout(resolve, 3000);
      pc.addEventListener('icegatheringstatechange', () => {
        if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
      });
    });
    if (this.closed) return;

    this.cb.onStatus?.('Qwen 서버에 연결 중…');
    const res = await invokeVoice({ action: 'qwen_sdp', sdp: pc.localDescription?.sdp || offer.sdp });
    this.logId = res?.logId || null;
    if (this.closed) return;
    await pc.setRemoteDescription({ type: 'answer', sdp: normalizeSdp(res.sdp) });
    this.cb.onStatus?.('세션 준비 중…');
  }

  /** 내 마이크 소리 크기 (0~1) — 화면 막대와 진단용 */
  private startMicMeter() {
    if (!this.ctx || !this.localStream) return;
    try {
      const src = this.ctx.createMediaStreamSource(this.localStream);
      const an = this.ctx.createAnalyser(); an.fftSize = 512;
      src.connect(an); // 스피커로는 안 보냄
      const buf = new Uint8Array(an.fftSize);
      const tick = () => {
        if (this.closed) return;
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / buf.length);
        if (rms > this.micPeak) this.micPeak = rms;
        this.cb.onMicLevel?.(Math.min(1, rms * 8));
        this.micRaf = requestAnimationFrame(tick);
      };
      this.micRaf = requestAnimationFrame(tick);
    } catch { /* 측정 실패는 무시 */ }
  }

  private async checkMicSending(atSec: number) {
    if (this.closed || !this.pc) return;
    let bytes = 0;
    try {
      const stats = await this.pc.getStats(this.micSender?.track ? this.micSender.track : null);
      stats.forEach((r: any) => { if (r.type === 'outbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) bytes += Number(r.bytesSent || 0); });
    } catch { /* 무시 */ }
    this.diag.connStates.push(`send@${atSec}s=${Math.round(bytes / 1024)}KB peak=${this.micPeak.toFixed(3)} speech=${this.speechCount}`);
    this.emitDiag();
    if (atSec >= 15 && this.speechCount === 0) {
      if (this.micPeak < 0.01) this.cb.onError?.('마이크에 소리가 거의 안 들어옵니다. 윈도우 소리 설정·이어폰 마이크·음소거 버튼을 확인하고 아래 "마이크" 목록에서 다른 장치를 골라 보세요');
      else if (bytes < 5000) this.cb.onError?.('마이크 소리는 들어오는데 서버로 안 나갑니다. 끊고 다시 걸어 주세요');
      else this.cb.onError?.('마이크 소리는 서버로 가는데 말소리로 인식이 안 됩니다. 조금 더 크게 말하거나 "말 끝 판단 방식"을 바꿔 보세요');
    }
  }

  private onChannelClosed(label: string) {
    this.diag.connStates.push(`dc-closed:${label}@${this.durationSec}s`);
    if (!this.closed && this.sessionReady) this.endBy(`Qwen 서버가 세션을 닫았습니다 (채널 ${label})`);
  }

  private endBy(reason: string) {
    if (this.closed || this.diag.endReason) return;
    this.diag.endReason = reason;
    this.emitDiag();
    this.cb.onEnded?.(reason);
  }

  private emitDiag() {
    this.cb.onDiag?.({ ...this.diag, connStates: [...this.diag.connStates], errors: [...this.diag.errors] });
  }

  private send(obj: any) {
    const ch = (this.sendCh && this.sendCh.readyState === 'open') ? this.sendCh
      : (this.clientCh && this.clientCh.readyState === 'open') ? this.clientCh : null;
    if (!ch) return false;
    ch.send(JSON.stringify({ event_id: `ev_${Date.now()}_${Math.floor(Math.random() * 1e4)}`, ...obj }));
    return true;
  }

  private sessionUpdatePayload(voiceTopLevel: boolean) {
    const o = this.opts!;
    const session: any = {
      modalities: ['text', 'audio'],
      instructions: o.instructions,
      audio: {
        input: { format: { type: 'pcm', sample_rate: 16000 } },
        output: voiceTopLevel
          ? { format: { type: 'pcm', sample_rate: 24000 } }
          : { format: { type: 'pcm', sample_rate: 24000 }, voice: o.voice },
      },
      // 12-12: 언어를 안 주면 "어"를 중국어 "呃"로 받아 적음 → 한국어 고정
      input_audio_transcription: { model: 'qwen3-asr-flash-realtime', language: 'ko' },
      turn_detection: o.vad === 'semantic_vad'
        ? { type: 'semantic_vad' }
        : { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 800 },
      smooth_output: false,
      temperature: 0.8,
    };
    if (voiceTopLevel) session.voice = o.voice;
    return { type: 'session.update', session };
  }

  private handleMessage(data: any, ch: RTCDataChannel) {
    let ev: any;
    try { ev = JSON.parse(data); } catch { return; }
    const type: string = String(ev?.type || '');
    this.cb.onEvent?.(type, ev);
    // 진단용: 처음 받은 이벤트 이름 15개 (시범 중 업체 이벤트 이름 확인)
    if (this.diag.firstEvents.length < 15) this.diag.firstEvents.push(`${type}@${this.durationSec}s`);

    if (type === 'session.created' && !this.sessionReady) {
      this.sessionReady = true;
      this.sendCh = ch;
      this.startedAt = Date.now();
      this.send(this.sessionUpdatePayload(false));
      // 12-12: 1.5초 만에 시작했더니 설정(고객 역할 지시)이 아직 안 붙어
      // "Cannot create response without input, history, or instructions" 오류 → 설정 적용(session.updated)을 기다린다.
      setTimeout(() => {
        if (this.updated || this.closed) return;
        this.diag.connStates.push(`update-resend@${this.durationSec}s`);
        this.send(this.sessionUpdatePayload(this.voiceRetry));
        setTimeout(() => {
          if (this.updated || this.closed) return;
          this.diag.connStates.push(`update-timeout@${this.durationSec}s`);
          this.emitDiag();
          // 설정 확인을 못 받았어도 마이크는 연다. 첫마디는 "전화 연결됨" 글을 대화에 넣고 요청한다.
          this.beginCall(false);
          if (this.opts?.customerSpeaksFirst) this.greet();
        }, 4000);
      }, 4000);
      return;
    }
    if (type === 'session.updated') {
      // 설정이 실제로 붙었는지 확인용: 서버가 돌려준 지시문 길이·목소리
      const s = ev?.session || {};
      this.diag.connStates.push(`updated@${this.durationSec}s ins=${String(s.instructions || '').length} voice=${s.voice || s?.audio?.output?.voice || '?'}`);
      if (this.vocabState === 'sent') { this.vocabState = 'ok'; this.diag.connStates.push(`vocab-ok@${this.durationSec}s`); this.emitDiag(); }
      if (!this.updated) {
        this.beginCall(!!this.opts?.customerSpeaksFirst);
        this.sendVocabHint();
      } else if (this.greetPending) this.greet();
      return;
    }

    if (type === 'error') {
      const msg = String(ev?.error?.message || ev?.message || JSON.stringify(ev).slice(0, 200));
      if (this.vocabState === 'sent' && /corpus|transcription|param|invalid|unknown|unsupported/i.test(msg)) {
        // 받아쓰기 단어 힌트를 업체가 안 받음 → 힌트 없이 원래 설정 그대로 진행
        this.vocabState = 'rejected';
        this.diag.connStates.push(`vocab-rejected@${this.durationSec}s`);
        this.diag.errors.push(`단어 힌트 거절: ${msg.slice(0, 80)}`);
        this.emitDiag();
        this.send(this.sessionUpdatePayload(this.voiceRetry));
        return;
      }
      if (/without input, history, or instructions/i.test(msg)) {
        this.diag.connStates.push(`greet-retry@${this.durationSec}s`);
        if (this.updated && this.greetTries < 3) {
          setTimeout(() => this.greet(), 600);
        } else if (!this.updated) {
          this.greetPending = true;
        } else {
          this.diag.errors.push(`@${this.durationSec}s 첫마디 3번 거절: ${msg.slice(0, 80)}`);
          this.emitDiag();
          this.cb.onError?.('고객이 먼저 받지 못했습니다. 먼저 "여보세요, OOO 고객님 되시죠?"라고 말해 보세요');
        }
        return;
      }
      if (!this.voiceRetry && /voice/i.test(msg)) {
        // 음성 지정 위치가 다르면 한 번 바꿔서 다시 보낸다
        this.voiceRetry = true;
        this.send(this.sessionUpdatePayload(true));
        return;
      }
      this.diag.errors.push(`@${this.durationSec}s ${msg.slice(0, 120)}`);
      this.emitDiag();
      this.cb.onError?.(`Qwen 오류: ${msg}`);
      return;
    }

    if (/^session\.(finished|closed|ended|expired)$/.test(type)) {
      this.endBy(`Qwen 서버가 세션을 끝냈습니다 (${type})`);
      return;
    }
    if (type === 'input_audio_buffer.speech_started') {
      this.speechCount += 1;
      if (this.customerSpeaking || this.responding) { this.diag.interruptions += 1; this.emitDiag(); }
      this.cb.onAgentSpeaking?.(true);
      return;
    }
    if (type === 'input_audio_buffer.speech_stopped') {
      this.speechStoppedAt = performance.now();
      this.lastStopWall = Date.now();
      this.cb.onAgentSpeaking?.(false);
      return;
    }
    if (/input_audio_transcription\.completed$/.test(type)) {
      const t = cleanKoreanTranscript(String(ev?.transcript || '').trim());
      if (t) this.cb.onTranscript?.({ speaker: 'agent', text: t, at: this.lastStopWall || Date.now() });
      return;
    }
    if (/^response\.(output_)?audio_transcript\.done$/.test(type) || type === 'response.text.done') {
      const t = cleanKoreanTranscript(String(ev?.transcript ?? ev?.text ?? '').trim());
      if (t) this.cb.onTranscript?.({ speaker: 'customer', text: t.replace(/^\s*\[[^\]]{1,6}\]\s*/, ''), at: this.responseStartWall || Date.now() });
      this.responseStartWall = 0;
      return;
    }
    if (type === 'response.created') { this.responseStartWall = Date.now(); this.responding = true; return; }
    if (type === 'response.done') {
      this.responding = false;
      const st = String(ev?.response?.status || '');
      if (st && st !== 'completed') { this.diag.cancelled += 1; this.emitDiag(); }
      this.turns += 1;
      const u = ev?.response?.usage || {};
      const inD = u.input_token_details || {};
      const outD = u.output_token_details || {};
      const audioIn = Number(inD.audio_tokens || 0);
      const textIn = Number(inD.text_tokens ?? Math.max(0, Number(u.input_tokens || 0) - audioIn));
      const audioOut = Number(outD.audio_tokens || 0);
      const textOut = Number(outD.text_tokens ?? Math.max(0, Number(u.output_tokens || 0) - audioOut));
      this.usage.textIn += textIn; this.usage.audioIn += audioIn;
      this.usage.textOut += textOut; this.usage.audioOut += audioOut;
      this.cb.onUsage?.(this.currentUsage, this.turns);
    }
  }

  /** 설정이 붙은 뒤에 마이크를 열고(그 전 소리는 기본 설정으로 답해 버림) 통화를 시작한다 */
  private beginCall(greet: boolean) {
    if (this.updated || this.closed) return;
    this.updated = true;
    if (this.micTrack) {
      this.micTrack.enabled = true;
      this.micSender?.replaceTrack(this.micTrack)
        .then(() => { this.diag.connStates.push(`mic-on@${this.durationSec}s`); })
        .catch((e) => { this.diag.errors.push(`마이크 연결 실패 ${String(e?.message || e).slice(0, 80)}`); this.emitDiag(); });
    }
    // 5초·15초 뒤 실제로 마이크 소리가 서버로 나가는지 확인
    setTimeout(() => this.checkMicSending(3), 3000);
    setTimeout(() => this.checkMicSending(5), 5000);
    setTimeout(() => this.checkMicSending(15), 15000);
    this.cb.onStatus?.('통화 중');
    if (greet) this.greet();
  }

  /**
   * 12-12: 설정이 적용된 뒤에도 response.create만 보내면 Qwen이 "입력·대화·지시 없음"으로 거절함
   * (이 모델은 대화에 들어온 내용이 있어야 답을 만든다) → "전화 연결됨" 글을 대화에 먼저 넣는다.
   */
  private sendVocabHint() {
    const words = (this.opts?.vocabulary || []).map((w) => w.trim()).filter(Boolean).slice(0, 80);
    if (!words.length || this.vocabState !== 'idle') return;
    this.vocabState = 'sent';
    this.diag.connStates.push(`vocab-sent(${words.length})@${this.durationSec}s`);
    // 일부만 보내면 지시문이 지워질 수 있어 전체 설정 + 단어 힌트를 같이 보낸다
    const full: any = this.sessionUpdatePayload(this.voiceRetry);
    full.session.input_audio_transcription = { model: 'qwen3-asr-flash-realtime', language: 'ko', corpus: { text: words.join(' ') } };
    this.send(full);
  }

  private greet() {
    if (this.closed) return;
    this.greetPending = false;
    this.greetTries += 1;
    this.speechStoppedAt = performance.now();
    this.send({
      type: 'conversation.item.create',
      item: {
        type: 'message', role: 'user',
        content: [{ type: 'input_text', text: '(전화벨이 울려서 방금 전화를 받았습니다. 고객으로서 "여보세요?"처럼 짧게 받으세요.)' }],
      },
    });
    setTimeout(() => { if (!this.closed) this.send({ type: 'response.create' }); }, 150);
  }

  /** 수화기 필터(300~3,400Hz) + 소리 크기 측정(응답 지연 계산용) */
  private wireAudioGraph() {
    if (!this.ctx || !this.remoteStream || !this.audioEl) {
      if (this.audioEl) this.audioEl.muted = false;
      return;
    }
    try {
      this.srcNode?.disconnect();
      this.srcNode = this.ctx.createMediaStreamSource(this.remoteStream);
      this.hp = this.ctx.createBiquadFilter(); this.hp.type = 'highpass'; this.hp.frequency.value = 300;
      this.lp = this.ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 3400;
      this.analyser = this.ctx.createAnalyser(); this.analyser.fftSize = 512;
      this.applyRouting();
      this.startMeter();
    } catch {
      this.audioEl.muted = false;
    }
  }

  private applyRouting() {
    if (!this.ctx || !this.srcNode || !this.hp || !this.lp || !this.analyser || !this.audioEl) return;
    try { this.srcNode.disconnect(); this.hp.disconnect(); this.lp.disconnect(); this.analyser.disconnect(); } catch { /* 무시 */ }
    if (this.phoneFilter) {
      // 크롬은 원격 소리를 <audio>에 붙여 둬야 WebAudio로도 흐른다 → 요소는 음소거
      this.audioEl.muted = true;
      this.srcNode.connect(this.hp); this.hp.connect(this.lp); this.lp.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    } else {
      this.audioEl.muted = false;
      this.srcNode.connect(this.analyser); // 측정만, 스피커로는 <audio>가 냄
    }
  }

  setPhoneFilter(on: boolean) {
    this.phoneFilter = on;
    this.applyRouting();
  }

  private startMeter() {
    if (!this.analyser) return;
    const buf = new Uint8Array(this.analyser.fftSize);
    let quietFrames = 0;
    const tick = () => {
      if (this.closed || !this.analyser) return;
      this.analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
      const rms = Math.sqrt(sum / buf.length);
      const loud = rms > 0.02;
      if (loud) {
        quietFrames = 0;
        if (!this.customerSpeaking) {
          this.customerSpeaking = true;
          this.cb.onCustomerSpeaking?.(true);
          if (this.speechStoppedAt) {
            this.cb.onLatency?.(Math.round(performance.now() - this.speechStoppedAt));
            this.speechStoppedAt = 0;
          }
        }
      } else if (this.customerSpeaking && ++quietFrames > 30) {
        this.customerSpeaking = false;
        this.cb.onCustomerSpeaking?.(false);
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  async stop(): Promise<{ durationSec: number; turns: number; usage: QwenUsage }> {
    const result = { durationSec: this.durationSec, turns: this.turns, usage: this.currentUsage };
    if (this.closed) return result;
    // 끝내기 전에 마이크 진단 한 줄 (짧게 끊어도 원인을 볼 수 있게)
    try {
      let bytes = 0;
      const stats = await this.pc?.getStats();
      stats?.forEach((r: any) => { if (r.type === 'outbound-rtp' && (r.kind === 'audio' || r.mediaType === 'audio')) bytes += Number(r.bytesSent || 0); });
      this.diag.connStates.push(`end@${this.durationSec}s sent=${Math.round(bytes / 1024)}KB peak=${this.micPeak.toFixed(3)} speech=${this.speechCount} track=${this.micTrack?.readyState || '?'}${this.micTrack?.muted ? '-muted' : ''}${this.micTrack?.enabled === false ? '-disabled' : ''}`);
    } catch { /* 무시 */ }
    this.closed = true;
    cancelAnimationFrame(this.rafId);
    cancelAnimationFrame(this.micRaf);
    try { this.localStream?.getTracks().forEach((t) => t.stop()); } catch { /* 무시 */ }
    try { this.pc?.close(); } catch { /* 무시 */ }
    try { if (this.audioEl) { this.audioEl.pause(); this.audioEl.srcObject = null; } } catch { /* 무시 */ }
    try { await this.ctx?.close(); } catch { /* 무시 */ }
    if (this.logId) {
      const u = result.usage;
      invokeVoice({
        action: 'log_end', logId: this.logId, durationSec: result.durationSec,
        inputTokens: u.textIn + u.audioIn, outputTokens: u.textOut + u.audioOut,
        diag: JSON.stringify({
          end: this.diag.endReason || 'user', intr: this.diag.interruptions, cancel: this.diag.cancelled,
          conn: this.diag.connStates.slice(-14), err: this.diag.errors.slice(-3),
          ev: this.diag.firstEvents.slice(0, 10).map((e) => e.replace(/^(conversation|response|input_audio_buffer|session)\./, '')),
        }).slice(0, 1400),
      }).catch(() => { /* 기록 실패는 무시 */ });
    }
    return result;
  }
}

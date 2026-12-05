// ============================================
// 통화 녹음 자동 업로드 + AI 채무 정리 (DB: 014_call_recordings.sql, 함수: recording-analyze)
// 앱이 리드 통화 녹음을 올리면 call_recordings에 쌓이고, 웹은 듣기·AI 정리 보기·상담 정보 반영만 한다.
// ============================================
import { supabase } from './supabase';
import { loadCachedOrg } from './org';

export const RECORDING_BUCKET = 'call-recordings';

export interface Creditor { name: string | null; kind: string; amount_manwon: number | null; note: string | null; }
export interface ExtractedInfo {
  debt: { total_manwon: number | null; monthly_payment_manwon: number | null; overdue: string | null; creditors: Creditor[] };
  income: { net_monthly_manwon: number | null; salary_manwon: number | null; business_manwon: number | null; freelance_manwon: number | null; job: string | null; job_types: string[]; insurance4: '가입' | '미가입' | null; workplace?: string | null; business_place?: string | null };
  family: { marital_status: '미혼' | '기혼' | '사실혼' | '이혼' | '사별' | null; children_count: number | null; note: string | null };
  housing: { type: '자가' | '전세' | '월세' | '무상거주' | null; detail: '아파트' | '빌라' | '단독주택' | '오피스텔' | '기타' | null; deposit_manwon: number | null; rent_manwon: number | null; deposit_loan_manwon: number | null; own_house_price_manwon: number | null; own_house_loan_manwon: number | null; contractor: '본인' | '배우자' | null };
  assets: { type: string; owner: '본인' | '배우자' | '배우자 공동명의' | null; amount_manwon: number | null; loan_manwon: number | null; desc: string | null }[];
  personal: { birth_year: string | null; gender: '남' | '여' | null; region: string | null };
  credit_card: { use: '사용' | '미사용' | null; amount_manwon: number | null };
  history: string | null;
  special_notes: string | null;
  next_action: string | null;
  customer_intent: string;
  // 거래처 설정 연동 결과
  office_summary?: string | null;          // 사무실 요약문 양식대로 쓴 보고서
  missing_items?: string[];                // 필수 확인 항목 중 통화에서 확인 못 한 것
  classification?: { label: string; reason: string | null } | null;  // 분류 기준에 따른 분류
  case_type_suggestion?: string | null;
}

export interface CallRecording {
  id: string;
  caseId: string;
  userId?: string;
  direction?: 'CALL_IN' | 'CALL_OUT';
  callStartedAt: string;
  durationSec: number;
  storagePath: string;
  sizeBytes: number;
  mimeType: string;
  sourceApp?: string;
  status: 'uploaded' | 'queued' | 'processing' | 'done' | 'failed' | 'skipped';
  error?: string;
  summary?: string;
  transcript?: { t: string; speaker: string; text: string }[];
  extracted?: ExtractedInfo;
  model?: string;
  analyzedAt?: string;
  appliedAt?: string;
  audioDeletedAt?: string;
  createdAt: string;
  /** 'supabase' = 리드마스터 서버 임시 보관, 'gdrive' = 회사 구글 드라이브 원본 (017) */
  storageKind: 'supabase' | 'gdrive';
  driveFileId?: string;
  archiveStatus?: 'pending' | 'uploading' | 'archived' | 'failed';
  source?: 'app' | 'web' | 'import';
  fileName?: string;
  expiresAt?: string;
  downloadCount?: number;
  lastDownloadedAt?: string;
  bitrateKbps?: number;
}

export interface ExpiringRecordingItem {
  id: string;
  caseId: string;
  phone: string;
  callStartedAt: string;
  durationSec: number;
  sizeBytes: number;
  storagePath: string;
  fileName: string;
  expiresAt: string;
  daysLeft: number;
  summary?: string;
  downloadCount: number;
}

export interface RecordingSettings {
  autoUpload: boolean;
  autoAnalyze: boolean;
  minDurationSec: number;
  retentionDays: number;
  dailyAnalyzeCap: number;
  wifiOnly: boolean;
  exists: boolean;
}
export const RECORDING_RETENTION_DAYS = 180; // 6개월 고정
export const RECORDING_GRACE_DAYS = 21; // 만료 후 3주(21일) 유예

export const DEFAULT_RECORDING_SETTINGS: RecordingSettings = {
  autoUpload: false, autoAnalyze: false, minDurationSec: 30, retentionDays: RECORDING_RETENTION_DAYS, dailyAnalyzeCap: 300, wifiOnly: false, exists: false,
};

export interface RecordingUsage {
  files: number; bytes: number; total: number; analyzedToday: number; analyzedMonth: number;
  tokensInMonth: number; tokensOutMonth: number; failed7d: number; uploadedToday: number;
}

const need = () => {
  if (!supabase) throw new Error('Supabase가 설정되지 않았습니다');
  return supabase;
};
const fail = (error: any): never => { throw new Error(String(error?.message || error || '알 수 없는 오류')); };
/** 014 적용 전(표·함수 없음)인지 */
export const isNotReadyError = (e: any) => /does not exist|Could not find|schema cache|PGRST20/i.test(String(e?.message || e));

const mapRow = (r: any): CallRecording => ({
  id: r.id, caseId: r.case_id, userId: r.user_id || undefined, direction: r.direction || undefined,
  callStartedAt: r.call_started_at, durationSec: r.duration_sec || 0, storagePath: r.storage_path,
  sizeBytes: Number(r.size_bytes || 0), mimeType: r.mime_type || 'audio/mp4', sourceApp: r.source_app || undefined,
  status: r.status, error: r.error || undefined, summary: r.summary || undefined,
  transcript: Array.isArray(r.transcript) ? r.transcript : undefined, extracted: r.extracted || undefined,
  model: r.model || undefined, analyzedAt: r.analyzed_at || undefined, appliedAt: r.applied_at || undefined,
  audioDeletedAt: r.audio_deleted_at || undefined, createdAt: r.created_at,
  storageKind: r.storage_kind === 'gdrive' ? 'gdrive' : 'supabase',
  driveFileId: r.drive_file_id || undefined, archiveStatus: r.archive_status || undefined,
  source: r.source || undefined, fileName: r.file_name || undefined,
  expiresAt: r.expires_at || undefined,
  downloadCount: Number(r.download_count || 0),
  lastDownloadedAt: r.last_downloaded_at || undefined,
  bitrateKbps: r.bitrate_kbps ? Number(r.bitrate_kbps) : undefined,
});

const LIST_COLS_014: string = 'id, case_id, user_id, direction, call_started_at, duration_sec, storage_path, size_bytes, mime_type, source_app, status, error, summary, transcript, extracted, model, analyzed_at, applied_at, audio_deleted_at, created_at';
const LIST_COLS: string = `${LIST_COLS_014}, storage_kind, drive_file_id, archive_status, source, file_name, expires_at, download_count, last_downloaded_at, bitrate_kbps`;

// 017 칸이 없는 서버(스테이징 일부 등)에서도 동작하도록 한 번 실패하면 014 칸만 읽는다
let cols017 = true;
const isMissingColumn = (e: any) => /column .* does not exist|42703/i.test(String(e?.message || e?.code || ''));

export const fetchCaseRecordings = async (caseId: string): Promise<CallRecording[]> => {
  let { data, error } = await need().from('call_recordings').select(cols017 ? LIST_COLS : LIST_COLS_014)
    .eq('case_id', caseId).order('call_started_at', { ascending: false }).limit(50);
  if (error && cols017 && isMissingColumn(error)) {
    cols017 = false;
    ({ data, error } = await need().from('call_recordings').select(LIST_COLS_014).eq('case_id', caseId).order('call_started_at', { ascending: false }).limit(50));
  }
  if (error) fail(error);
  return (data || []).map(mapRow);
};

export const fetchRecording = async (id: string): Promise<CallRecording | null> => {
  let { data, error } = await need().from('call_recordings').select(cols017 ? LIST_COLS : LIST_COLS_014).eq('id', id).maybeSingle();
  if (error && cols017 && isMissingColumn(error)) {
    cols017 = false;
    ({ data, error } = await need().from('call_recordings').select(LIST_COLS_014).eq('id', id).maybeSingle());
  }
  if (error) fail(error);
  return data ? mapRow(data) : null;
};

/** 듣기용 임시 주소 (1시간) */
export const getRecordingUrl = async (path: string): Promise<string> => {
  const { data, error } = await need().storage.from(RECORDING_BUCKET).createSignedUrl(path, 3600);
  if (error || !data?.signedUrl) fail(error || '주소를 만들지 못했습니다');
  return data!.signedUrl;
};

/** 서버(recording-play)가 회사 드라이브에서 흘려보내는 1시간짜리 듣기 주소 */
const signPlay = async (body: Record<string, unknown>): Promise<string> => {
  const { data, error } = await need().functions.invoke('recording-play', { body });
  if (error) {
    let msg = error.message;
    try { const b = await (error as any).context?.json?.(); if (b?.error) msg = b.error; } catch { /* ignore */ }
    throw new Error(msg);
  }
  if (!data?.ok || !data.url) throw new Error(data?.error || '듣기 주소를 만들지 못했습니다');
  return data.url as string;
};

// --------------------------------------------
// [2026-11-02] 직접 올리는 녹음도 앱과 같은 길: 회사 구글 드라이브(비공개) + call_recordings(source 'web')
// 서버(recording-upload)가 권한 확인 후 드라이브 업로드 주소를 주고, 브라우저가 드라이브에 직접 올린다.
// --------------------------------------------
const callUpload = async (body: Record<string, unknown>) => {
  const { data, error } = await need().functions.invoke('recording-upload', { body });
  if (error) {
    let msg = error.message;
    try { const b = await (error as any).context?.json?.(); if (b?.error) msg = b.error; } catch { /* ignore */ }
    throw new Error(msg);
  }
  if (!data?.ok) throw new Error(data?.error || '요청 실패');
  return data;
};

const sha256Hex = async (file: File) => {
  const buf = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
};

/** 녹음 파일 길이(초). 못 읽으면 0 */
const audioDurationSec = (file: File) => new Promise<number>(resolve => {
  const url = URL.createObjectURL(file);
  const a = new Audio();
  const done = (v: number) => { URL.revokeObjectURL(url); resolve(Number.isFinite(v) ? Math.round(v) : 0); };
  a.preload = 'metadata';
  a.onloadedmetadata = () => done(a.duration);
  a.onerror = () => done(0);
  setTimeout(() => done(0), 8000);
  a.src = url;
});

/** 파일 이름 속 통화 시각 (T전화 yyyyMMddHHmmss, 삼성 yyMMdd_HHmmss). 없으면 파일 수정 시각 - 길이 */
const startedAtFromFile = (file: File, durSec: number) => {
  const base = file.name.replace(/\.[^.]+$/, '');
  const m = base.match(/(20\d{2})(\d{2})(\d{2})_?(\d{2})(\d{2})(\d{2})/) || base.match(/(?<!\d)(\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?!\d)/);
  if (m) {
    const y = m[1].length === 2 ? `20${m[1]}` : m[1];
    const d = new Date(`${y}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return new Date((file.lastModified || Date.now()) - durSec * 1000).toISOString();
};

export interface WebUploadResult { recordingId: string; driveFileId: string; exists: boolean; durationSec: number; startedAt: string }

/** 녹음 파일 → 회사 드라이브 (비공개) + 녹음 기록. 실패하면 한국어 문구의 Error */
export const uploadRecordingToDrive = async (caseId: string, phone: string, file: File, onStep?: (s: string) => void): Promise<WebUploadResult> => {
  if (!file || file.size === 0) throw new Error('녹음 파일이 비어 있습니다');
  onStep?.('파일 확인 중');
  const [sha256, durationSec] = await Promise.all([sha256Hex(file), audioDurationSec(file)]);
  const startedAt = startedAtFromFile(file, durationSec);
  const mime = (file.type && file.type.startsWith('audio/')) ? file.type : (/\.m4a$/i.test(file.name) ? 'audio/mp4' : /\.mp3$/i.test(file.name) ? 'audio/mpeg' : /\.wav$/i.test(file.name) ? 'audio/wav' : 'audio/mp4');
  // [2026-12-06 KIRO] 기본은 앱과 같은 Supabase Storage(비공개 call-recordings). 회사마다 구글 드라이브를 연결하지 않아도 된다.
  // (예전엔 드라이브 연결이 없으면 409 not_connected로 새 고객사가 수동 업로드를 못 했다)
  const orgId = loadCachedOrg()?.orgId;
  if (orgId) {
    onStep?.('중복 확인 중');
    const { data: dup } = await need().from('call_recordings').select('id').eq('org_id', orgId).eq('sha256', sha256).maybeSingle();
    if (dup?.id) return { recordingId: dup.id, driveFileId: '', exists: true, durationSec, startedAt };
    const ext = (file.name.match(/\.([a-z0-9]{2,5})$/i)?.[1] || 'm4a').toLowerCase();
    const storagePath = `${orgId}/${caseId}/${sha256.slice(0, 16)}_${Date.now()}.${ext}`;
    onStep?.('비공개 저장소에 올리는 중');
    const { error: upErr } = await need().storage.from(RECORDING_BUCKET).upload(storagePath, file, { contentType: mime, upsert: false });
    if (upErr) throw new Error(`녹음 업로드 실패: ${upErr.message}`);
    onStep?.('보관 확인 중');
    const { data: row, error: insErr } = await need().from('call_recordings').insert({
      case_id: caseId,
      phone: String(phone || '').replace(/[^0-9]/g, ''),
      call_started_at: startedAt,
      duration_sec: durationSec,
      storage_path: storagePath,
      storage_kind: 'supabase',
      file_name: file.name.slice(0, 200),
      size_bytes: file.size,
      mime_type: mime,
      sha256,
      source: 'web',
    }).select('id').single();
    if (insErr || !row?.id) {
      await need().storage.from(RECORDING_BUCKET).remove([storagePath]).catch(() => { /* 정리 실패는 무시 */ });
      throw new Error(`녹음 기록 저장 실패: ${insErr?.message || '알 수 없는 오류'}`);
    }
    return { recordingId: row.id, driveFileId: '', exists: false, durationSec, startedAt };
  }
  onStep?.('드라이브 준비 중');
  const st = await callUpload({
    action: 'start', source: 'web', case_id: caseId, phone: String(phone || '').replace(/[^0-9]/g, ''),
    call_started_at: startedAt, duration_sec: durationSec, size_bytes: file.size, mime_type: mime,
    file_name: file.name.slice(0, 200), sha256,
  });
  if (st.status === 'exists') {
    const rec = await fetchRecording(st.recording_id);
    return { recordingId: st.recording_id, driveFileId: rec?.driveFileId || '', exists: true, durationSec, startedAt };
  }
  onStep?.('드라이브에 올리는 중');
  const put = await fetch(st.upload_url, { method: 'PUT', headers: { 'Content-Type': mime }, body: file });
  const pj: any = await put.json().catch(() => ({}));
  if (!put.ok || !pj.id) throw new Error(`드라이브 업로드 실패 (HTTP ${put.status})`);
  onStep?.('보관 확인 중');
  await callUpload({ action: 'finish', recording_id: st.recording_id, drive_file_id: pj.id });
  return { recordingId: st.recording_id, driveFileId: pj.id, exists: false, durationSec, startedAt };
};

/** 녹음 저장 위치에 맞는 듣기 주소 */
export const getPlayableUrl = (rec: CallRecording): Promise<string> =>
  (rec.storageKind === 'gdrive' && rec.driveFileId) ? signPlay({ recording_id: rec.id }) : getRecordingUrl(rec.storagePath);

/** 녹음 다운로드용 1시간 임시 주소 발급 및 다운로드 횟수 기록 */
export const getRecordingDownloadUrl = async (rec: CallRecording): Promise<string> => {
  if (rec.storageKind === 'gdrive' && rec.driveFileId) {
    return signPlay({ recording_id: rec.id });
  }
  const cleanName = rec.fileName || `${rec.caseId}_${rec.callStartedAt?.replace(/[:.]/g, '-') || 'recording'}.m4a`;
  const { data, error } = await need().storage.from(RECORDING_BUCKET).createSignedUrl(rec.storagePath, 3600, {
    download: cleanName,
  });
  if (error || !data?.signedUrl) fail(error || '다운로드 주소를 생성하지 못했습니다');

  // 다운로드 카운트 백그라운드 기록
  need().rpc('record_recording_download', { p_recording_id: rec.id }).then(() => {}, () => {});
  return data!.signedUrl;
};

/** D-30 이내 만료 예정 녹음 목록 조회 */
export const fetchExpiringRecordings = async (orgId: string, daysThreshold = 30): Promise<ExpiringRecordingItem[]> => {
  try {
    const { data, error } = await need().rpc('get_expiring_recordings', {
      p_org_id: orgId,
      p_days_threshold: daysThreshold,
    });
    if (!error && Array.isArray(data)) {
      return data.map((r: any) => ({
        id: r.id,
        caseId: r.case_id,
        phone: r.phone,
        callStartedAt: r.call_started_at,
        durationSec: Number(r.duration_sec || 0),
        sizeBytes: Number(r.size_bytes || 0),
        storagePath: r.storage_path,
        fileName: r.file_name || `${r.case_id}_recording.m4a`,
        expiresAt: r.expires_at,
        daysLeft: Number(r.days_left || 0),
        summary: r.summary || undefined,
        downloadCount: Number(r.download_count || 0),
      }));
    }
  } catch {}
  return [];
};

export const driveFileIdFromUrl = (url: string) => (url.match(/\/d\/([A-Za-z0-9_-]{10,})/) || url.match(/[?&]id=([A-Za-z0-9_-]{10,})/) || [])[1] || '';

/** 리드 상세 예전 녹음(드라이브 링크)의 비공개 듣기 주소 */
export const getLegacyDrivePlayUrl = (caseId: string, url: string): Promise<string> => {
  const fid = driveFileIdFromUrl(url);
  if (!fid) return Promise.reject(new Error('드라이브 링크가 아닙니다'));
  return signPlay({ case_id: caseId, drive_file_id: fid });
};

/** 리드 상세 녹음 아카이브 항목(드라이브 링크) → 서버 녹음 기록. 없으면 null */
export const findRecordingByDriveFile = async (caseId: string, driveFileId: string): Promise<CallRecording | null> => {
  if (!driveFileId) return null;
  const { data, error } = await need().from('call_recordings').select(LIST_COLS)
    .eq('case_id', caseId).eq('drive_file_id', driveFileId).order('created_at', { ascending: false }).limit(1);
  if (error) fail(error);
  return data && data[0] ? mapRow(data[0]) : null;
};

/** AI 정리가 끝날 때까지 기다림 (기본 4분). 끝난 기록을 돌려줌 */
export const waitAnalyzed = async (id: string, timeoutMs = 240_000): Promise<CallRecording | null> => {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    await new Promise(r => setTimeout(r, 4000));
    const r = await fetchRecording(id).catch(() => null);
    if (r && (r.status === 'done' || r.status === 'failed')) return r;
  }
  return null;
};

/** AI 정리 요청 (백그라운드에서 진행, 결과는 status로 확인) */
export const requestAnalyze = async (id: string, auto = false): Promise<{ queued: boolean; reason?: string }> => {
  const { data, error } = await need().functions.invoke('recording-analyze', { body: { recordingId: id, ...(auto ? { auto: true } : {}) } });
  if (error) {
    let msg = error.message;
    try { const b = await (error as any).context?.json?.(); if (b?.error) msg = b.error; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return { queued: !!data?.queued, reason: data?.reason };
};

export const markRecordingApplied = async (id: string): Promise<void> => {
  const { error } = await need().rpc('mark_recording_applied', { p_id: id });
  if (error) fail(error);
};

export const fetchRecordingSettings = async (): Promise<RecordingSettings> => {
  const { data, error } = await need().from('org_recording_settings').select('*').maybeSingle();
  if (error) fail(error);
  if (!data) return { ...DEFAULT_RECORDING_SETTINGS };
  return {
    autoUpload: !!data.auto_upload, autoAnalyze: !!data.auto_analyze, minDurationSec: data.min_duration_sec,
    retentionDays: RECORDING_RETENTION_DAYS, dailyAnalyzeCap: data.daily_analyze_cap, wifiOnly: !!data.wifi_only, exists: true,
  };
};

export const saveRecordingSettings = async (orgId: string, s: RecordingSettings): Promise<void> => {
  const { error } = await need().from('org_recording_settings').upsert({
    org_id: orgId,
    auto_upload: s.autoUpload,
    auto_analyze: s.autoAnalyze,
    min_duration_sec: Math.min(Math.max(Math.round(s.minDurationSec || 0), 0), 3600),
    retention_days: RECORDING_RETENTION_DAYS,
    daily_analyze_cap: Math.min(Math.max(Math.round(s.dailyAnalyzeCap || 0), 0), 100000),
    wifi_only: s.wifiOnly,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'org_id' });
  if (error) fail(error);
};

export const fetchRecordingUsage = async (): Promise<RecordingUsage> => {
  const { data, error } = await need().rpc('get_recording_usage');
  if (error) fail(error);
  const u = data || {};
  return {
    files: Number(u.files || 0), bytes: Number(u.bytes || 0), total: Number(u.total || 0),
    analyzedToday: Number(u.analyzed_today || 0), analyzedMonth: Number(u.analyzed_month || 0),
    tokensInMonth: Number(u.tokens_in_month || 0), tokensOutMonth: Number(u.tokens_out_month || 0),
    failed7d: Number(u.failed_7d || 0), uploadedToday: Number(u.uploaded_today || 0),
  };
};

export const fmtBytes = (b: number) => b >= 1073741824 ? `${(b / 1073741824).toFixed(2)}GB` : b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.round(b / 1024)}KB`;
export const fmtDuration = (sec: number) => `${Math.floor(sec / 60)}분 ${String(sec % 60).padStart(2, '0')}초`;
export const fmtManwon = (v: number | null | undefined) => {
  if (v === null || v === undefined) return '-';
  if (v >= 10000) { const eok = Math.floor(v / 10000); const rest = v % 10000; return `${eok}억${rest ? ` ${rest.toLocaleString()}만` : ''}원`; }
  return `${v.toLocaleString()}만원`;
};

/** 리드의 가장 최근 AI 정리 완료 녹음 (텔레그램 전달 기본 글 등) */
export const fetchLatestAnalyzedRecording = async (caseId: string): Promise<CallRecording | null> => {
  const { data, error } = await need().from('call_recordings').select(LIST_COLS)
    .eq('case_id', caseId).eq('status', 'done').order('call_started_at', { ascending: false }).limit(1);
  if (error) return null;
  return data && data[0] ? mapRow(data[0]) : null;
};

/** 통화 녹음 AI 정리 → 텔레그램 전달·메모용 글 */
export const extractedToText = (rec: CallRecording): string => {
  const e = rec.extracted;
  const lines: string[] = [];
  if (rec.summary) lines.push(rec.summary.trim());
  if (e) {
    lines.push('', '[채무 정리]');
    lines.push(`- 총 채무: ${fmtManwon(e.debt.total_manwon)}${e.debt.monthly_payment_manwon ? ` (월 상환 ${fmtManwon(e.debt.monthly_payment_manwon)})` : ''}`);
    e.debt.creditors.forEach(cr => lines.push(`  · ${cr.name || cr.kind}${cr.name ? ` (${cr.kind})` : ''} ${fmtManwon(cr.amount_manwon)}${cr.note ? ` - ${cr.note}` : ''}`));
    if (e.debt.overdue) lines.push(`- 연체: ${e.debt.overdue}`);
    const job = [e.income.job, ...(e.income.job_types || [])].filter(Boolean).join(', ');
    lines.push(`- 소득: ${fmtManwon(e.income.net_monthly_manwon)}${job ? ` (${job})` : ''}${e.income.insurance4 ? `, 4대보험 ${e.income.insurance4}` : ''}`);
    const fam = [e.family.marital_status, e.family.children_count ? `자녀 ${e.family.children_count}명` : '', e.family.note].filter(Boolean).join(', ');
    if (fam) lines.push(`- 가족: ${fam}`);
    const h = e.housing;
    if (h.type) lines.push(`- 주거: ${h.type}${h.detail ? `(${h.detail})` : ''}${h.deposit_manwon ? ` 보증금 ${fmtManwon(h.deposit_manwon)}` : ''}${h.rent_manwon ? ` 월세 ${fmtManwon(h.rent_manwon)}` : ''}${h.own_house_price_manwon ? ` 시세 ${fmtManwon(h.own_house_price_manwon)}` : ''}${h.own_house_loan_manwon ? ` 담보 ${fmtManwon(h.own_house_loan_manwon)}` : ''}`);
    e.assets.forEach(a => lines.push(`- 재산: ${a.type}${a.owner ? `(${a.owner})` : ''} ${fmtManwon(a.amount_manwon)}${a.loan_manwon ? `, 대출 ${fmtManwon(a.loan_manwon)}` : ''}${a.desc ? ` - ${a.desc}` : ''}`));
    if (e.history) lines.push(`- 이력: ${e.history}`);
    if (e.special_notes) lines.push(`- 특이사항: ${e.special_notes}`);
    if (e.next_action) lines.push(`- 다음 할 일: ${e.next_action}`);
  }
  return lines.join('\n').trim();
};

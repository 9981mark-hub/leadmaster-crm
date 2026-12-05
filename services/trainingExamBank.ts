import { ExamLevel, ExamRoundResult, LevelExamProgress, TrainingExamQuestion } from './exam/types';
import { BEGINNER_QUESTIONS } from './exam/beginnerQuestions';
import { INTERMEDIATE_QUESTIONS } from './exam/intermediateQuestions';
import { ADVANCED_QUESTIONS } from './exam/advancedQuestions';
import { supabase } from './supabase';
import { loadCachedOrg } from './org';

export * from './exam/types';
export { BEGINNER_QUESTIONS } from './exam/beginnerQuestions';
export { INTERMEDIATE_QUESTIONS } from './exam/intermediateQuestions';
export { ADVANCED_QUESTIONS } from './exam/advancedQuestions';

const STORAGE_KEY_PREFIX_BASE = 'lm_training_exam_results_v1';
/** 2026-12-05 [KIRO]: 사용자별 키 (공용 PC에서 이전 상담원 기록이 보이던 문제) */
const examKeyPrefix = (): string => {
  const uid = loadCachedOrg()?.userId;
  return uid ? `${STORAGE_KEY_PREFIX_BASE}_u_${uid}` : STORAGE_KEY_PREFIX_BASE;
};

/**
 * 특정 난이도와 회차(Round 1~4)에 해당하는 25문항을 반환합니다.
 */
export function getQuestionsByLevelAndRound(
  level: ExamLevel,
  round: 1 | 2 | 3 | 4
): TrainingExamQuestion[] {
  let source: TrainingExamQuestion[] = [];
  if (level === 'beginner') {
    source = BEGINNER_QUESTIONS;
  } else if (level === 'intermediate') {
    source = INTERMEDIATE_QUESTIONS;
  } else {
    source = ADVANCED_QUESTIONS;
  }

  return source.filter((q) => q.round === round);
}

/**
 * 특정 난이도의 100문항 전체를 반환합니다.
 */
export function getAllQuestionsByLevel(level: ExamLevel): TrainingExamQuestion[] {
  if (level === 'beginner') return BEGINNER_QUESTIONS;
  if (level === 'intermediate') return INTERMEDIATE_QUESTIONS;
  return ADVANCED_QUESTIONS;
}

/**
 * 시험 응시 결과를 로컬스토리지 및 서버(training_exam_results)에 저장합니다.
 */
export function saveExamRoundResult(result: ExamRoundResult): void {
  try {
    const key = `${examKeyPrefix()}_${result.level}_round_${result.round}`;
    localStorage.setItem(key, JSON.stringify(result));
  } catch (e) {
    console.error('Failed to save exam round result:', e);
  }

  // 서버 동기화 (관리자 원격 조회용, 실패해도 로컬 진행 차단 안 함)
  const org = loadCachedOrg();
  if (supabase && org?.orgId && org?.userId) {
    Promise.resolve(
      supabase.from('training_exam_results').upsert(
        {
          org_id: org.orgId,
          user_id: org.userId,
          agent_name: org.displayName || null,
          level: result.level,
          round: result.round,
          score: result.score,
          total_questions: result.totalCount ?? result.totalQuestions ?? 25,
          passed: result.passed,
          result_json: result,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'org_id,user_id,level,round' }
      )
    ).catch((err) => {
      console.warn('[TrainingExam] server sync skipped:', err);
    });
  }
}

/**
 * 특정 난이도 및 회차의 최근 시험 결과를 불러옵니다.
 */
export function loadExamRoundResult(
  level: ExamLevel,
  round: 1 | 2 | 3 | 4
): ExamRoundResult | null {
  try {
    const key = `${examKeyPrefix()}_${level}_round_${round}`;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as ExamRoundResult;
  } catch (e) {
    console.error('Failed to load exam round result:', e);
    return null;
  }
}

/**
 * 난이도별 4개 회차(Round 1~4)의 종합 진행도 및 마스터 여부를 계산합니다.
 */
export function loadLevelExamProgress(level: ExamLevel): LevelExamProgress {
  const roundResults: { [round: number]: ExamRoundResult | null } = {};
  let totalScore = 0;
  let takenRoundsCount = 0;
  let allPassed = true;

  for (let r = 1; r <= 4; r++) {
    const res = loadExamRoundResult(level, r as 1 | 2 | 3 | 4);
    roundResults[r] = res;
    if (res) {
      takenRoundsCount++;
      totalScore += res.score;
      if (!res.passed) {
        allPassed = false;
      }
    } else {
      allPassed = false;
    }
  }

  const averageScore = takenRoundsCount > 0 ? Math.round(totalScore / takenRoundsCount) : 0;
  const isMastered = takenRoundsCount === 4 && allPassed;

  return {
    level,
    roundResults,
    isMastered,
    averageScore,
  };
}

/**
 * 특정 난이도의 시험 기록을 초기화합니다.
 */
export function resetLevelExamProgress(level: ExamLevel): void {
  try {
    for (let r = 1; r <= 4; r++) {
      const key = `${examKeyPrefix()}_${level}_round_${r}`;
      localStorage.removeItem(key);
    }
    // 서버 기록은 지우지 않으므로(관리자 열람용) 초기화 시각 이전 서버 결과는 다시 가져오지 않는다
    localStorage.setItem(`${examKeyPrefix()}_${level}_reset_at`, new Date().toISOString());
  } catch (e) {
    console.error('Failed to reset level exam progress:', e);
  }
}

// ─────────────────────────────────────────────────────────────
// 서버(training_exam_results) 조회 — 2026-12-06 [KIRO]
// ─────────────────────────────────────────────────────────────

/** 관리자 화면용 결과 한 줄 (result_json 제외) */
export interface OrgExamResultRow {
  userId: string;
  agentName?: string;
  level: ExamLevel;
  round: 1 | 2 | 3 | 4;
  score: number;
  totalQuestions: number;
  passed: boolean;
  updatedAt: string;
}

/** 내 결과 한 줄 (다른 PC 복원용으로 result_json 포함, 최대 12줄) */
export interface MyExamResultRow extends OrgExamResultRow {
  result?: Partial<ExamRoundResult> | null;
}

const EXAM_LEVELS: ExamLevel[] = ['beginner', 'intermediate', 'advanced'];

const toRow = (r: any): OrgExamResultRow | null => {
  const level = r?.level as ExamLevel;
  const round = Number(r?.round);
  if (!EXAM_LEVELS.includes(level) || !(round >= 1 && round <= 4)) return null;
  return {
    userId: String(r.user_id || ''),
    agentName: r.agent_name || undefined,
    level,
    round: round as 1 | 2 | 3 | 4,
    score: Number(r.score || 0),
    totalQuestions: Number(r.total_questions || 25),
    passed: Boolean(r.passed),
    updatedAt: r.updated_at || '',
  };
};

/**
 * 현재 회사의 모든 상담원 시험 결과 (관리자 전용, RLS가 관리자만 전체를 보여줌).
 * 1,000줄씩 나눠 받는다. result_json은 받지 않는다.
 */
export async function fetchOrgExamResults(): Promise<OrgExamResultRow[]> {
  const org = loadCachedOrg();
  if (!supabase || !org?.orgId) return [];
  const PAGE = 1000;
  const MAX_PAGES = 20;
  const out: OrgExamResultRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * PAGE;
    const { data, error } = await supabase
      .from('training_exam_results')
      .select('user_id, agent_name, level, round, score, total_questions, passed, updated_at')
      .eq('org_id', org.orgId)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message || '시험 결과를 불러오지 못했습니다');
    const rows = data || [];
    rows.forEach((r) => {
      const row = toRow(r);
      if (row) out.push(row);
    });
    if (rows.length < PAGE) break;
  }
  return out;
}

/** 내 시험 결과 (현재 회사 기준, 최대 3난이도 × 4회차) */
export async function fetchMyExamResults(): Promise<MyExamResultRow[]> {
  const org = loadCachedOrg();
  if (!supabase || !org?.orgId || !org?.userId) return [];
  const { data, error } = await supabase
    .from('training_exam_results')
    .select('user_id, agent_name, level, round, score, total_questions, passed, updated_at, result_json')
    .eq('org_id', org.orgId)
    .eq('user_id', org.userId)
    .limit(100);
  if (error) throw new Error(error.message || '내 시험 결과를 불러오지 못했습니다');
  const out: MyExamResultRow[] = [];
  (data || []).forEach((r: any) => {
    const row = toRow(r);
    if (row) out.push({ ...row, result: r.result_json && typeof r.result_json === 'object' ? r.result_json : null });
  });
  return out;
}

const timeOf = (iso?: string | null): number => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** 서버 한 줄 → 이 PC 저장 형식. result_json이 비어 있으면 요약 칸으로 만든다. */
const serverRowToResult = (row: MyExamResultRow): ExamRoundResult => {
  const j = (row.result || {}) as Partial<ExamRoundResult>;
  const total = row.totalQuestions || j.totalQuestions || j.totalCount || 25;
  return {
    ...j,
    level: row.level,
    round: row.round,
    score: row.score,
    passed: row.passed,
    correctCount: typeof j.correctCount === 'number' ? j.correctCount : Math.round((row.score / 100) * total),
    totalQuestions: total,
    completedAt: j.completedAt || row.updatedAt,
    timeSpentSeconds: typeof j.timeSpentSeconds === 'number' ? j.timeSpentSeconds : 0,
    answers: j.answers && typeof j.answers === 'object' ? j.answers : {},
  } as ExamRoundResult;
};

let mySyncPromise: Promise<boolean> | null = null;
let mySyncOwner = '';

/**
 * 서버에 있는 내 시험 결과를 이 PC(localStorage)에 합친다. 페이지를 새로 열 때 한 번만 서버에 묻는다.
 * - 이 PC에 결과가 없는 회차 → 서버 결과 사용
 * - 둘 다 있으면 서버 updated_at이 이 PC completedAt보다 새로울 때만 서버 결과로 교체
 * - 이 PC에서 '기록 초기화'한 난이도는 초기화 시각 이전 서버 결과를 가져오지 않음
 * @returns 이 PC 기록이 바뀌었으면 true
 */
export function syncMyExamResultsFromServer(): Promise<boolean> {
  const org = loadCachedOrg();
  const owner = org?.userId && org?.orgId ? `${org.userId}:${org.orgId}` : '';
  if (!owner) return Promise.resolve(false);
  if (mySyncPromise && mySyncOwner === owner) return mySyncPromise;
  mySyncOwner = owner;
  mySyncPromise = fetchMyExamResults()
    .then((rows) => {
      let changed = false;
      const prefix = examKeyPrefix();
      rows.forEach((row) => {
        try {
          const resetAt = timeOf(localStorage.getItem(`${prefix}_${row.level}_reset_at`));
          const serverAt = timeOf(row.updatedAt);
          if (resetAt && serverAt <= resetAt) return;
          const local = loadExamRoundResult(row.level, row.round);
          if (local && serverAt <= timeOf(local.completedAt)) return;
          const merged = serverRowToResult(row);
          // 같은 응시가 이미 있으면(같은 점수·완료 시각) 다시 쓰지 않음
          if (local && local.completedAt === merged.completedAt && local.score === merged.score) return;
          localStorage.setItem(`${prefix}_${row.level}_round_${row.round}`, JSON.stringify(merged));
          changed = true;
        } catch (e) {
          console.warn('[TrainingExam] merge skipped:', e);
        }
      });
      return changed;
    })
    .catch((err) => {
      console.warn('[TrainingExam] server results fetch skipped:', err);
      mySyncPromise = null; // 실패하면 다음 진입 때 다시 시도
      return false;
    });
  return mySyncPromise;
}

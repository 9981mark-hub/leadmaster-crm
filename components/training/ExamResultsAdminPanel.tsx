import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Award, Loader2, RefreshCw, Search, AlertCircle } from 'lucide-react';
import { ExamLevel, OrgExamResultRow, fetchOrgExamResults } from '../../services/trainingExamBank';
import { fetchTeamMembers, TeamMember } from '../../services/team';

/**
 * 상담역량 평가시험(300제) 결과 — 관리자 전용 (2026-12-06 [KIRO])
 * training_exam_results를 상담원별로 묶어 초급/중급/고급 합격 회차(4회 중)와 최고 점수를 보여준다.
 * 팀 범위 관리자(canViewAll=false)는 자기 팀 상담원만 본다.
 */
interface Props {
  canViewAll: boolean;
  myTeam: string;
  /** 전사 권한일 때 상단 팀 필터 값 ('all' 또는 팀 이름) */
  teamFilter: string;
}

const LEVELS: { key: ExamLevel; label: string }[] = [
  { key: 'beginner', label: '초급' },
  { key: 'intermediate', label: '중급' },
  { key: 'advanced', label: '고급' },
];

interface LevelSummary {
  passedRounds: number;
  takenRounds: number;
  bestScore: number | null;
}

interface AgentExamRow {
  userId: string;
  name: string;
  teamName: string;
  levels: Record<ExamLevel, LevelSummary>;
  lastUpdatedAt: string;
}

const emptyLevel = (): LevelSummary => ({ passedRounds: 0, takenRounds: 0, bestScore: null });

const fmtDateTime = (iso: string): string => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
};

export const ExamResultsAdminPanel: React.FC<Props> = ({ canViewAll, myTeam, teamFilter }) => {
  const [results, setResults] = useState<OrgExamResultRow[]>([]);
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nameFilter, setNameFilter] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rows, mem] = await Promise.all([
        fetchOrgExamResults(),
        fetchTeamMembers().catch((e) => {
          console.warn('[ExamResults] member list skipped:', e);
          return null;
        }),
      ]);
      setResults(rows);
      setMembers(mem);
    } catch (e: any) {
      setError(e?.message || '시험 결과를 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const agentRows = useMemo<AgentExamRow[]>(() => {
    const memberMap = new Map<string, TeamMember>();
    (members || []).forEach((m) => memberMap.set(m.userId, m));

    const map = new Map<string, AgentExamRow>();
    const ensure = (userId: string, fallbackName?: string): AgentExamRow => {
      let row = map.get(userId);
      if (!row) {
        const m = memberMap.get(userId);
        row = {
          userId,
          name: m?.displayName || fallbackName || '상담원',
          teamName: m?.teamName || '',
          levels: { beginner: emptyLevel(), intermediate: emptyLevel(), advanced: emptyLevel() },
          lastUpdatedAt: '',
        };
        map.set(userId, row);
      }
      return row;
    };

    results.forEach((r) => {
      if (!r.userId) return;
      const row = ensure(r.userId, r.agentName);
      const lv = row.levels[r.level];
      lv.takenRounds += 1;
      if (r.passed) lv.passedRounds += 1;
      lv.bestScore = lv.bestScore === null ? r.score : Math.max(lv.bestScore, r.score);
      if (r.updatedAt && (!row.lastUpdatedAt || Date.parse(r.updatedAt) > Date.parse(row.lastUpdatedAt))) {
        row.lastUpdatedAt = r.updatedAt;
      }
    });

    // 아직 응시하지 않은 활성 상담원도 '미응시'로 표시
    (members || []).forEach((m) => {
      if (m.status === 'active' && m.role === 'agent') ensure(m.userId);
    });

    let list = Array.from(map.values());

    // 팀 범위: 팀장은 자기 팀만 (멤버 정보를 못 받으면 팀을 확인할 수 없으므로 표시하지 않음)
    if (!canViewAll) {
      list = members ? list.filter((r) => (r.teamName || '1팀') === myTeam) : [];
    } else if (teamFilter !== 'all') {
      list = list.filter((r) => (r.teamName || '1팀') === teamFilter);
    }

    const q = nameFilter.trim().toLowerCase();
    if (q) list = list.filter((r) => r.name.toLowerCase().includes(q));

    return list.sort((a, b) => {
      const ta = a.lastUpdatedAt ? Date.parse(a.lastUpdatedAt) : 0;
      const tb = b.lastUpdatedAt ? Date.parse(b.lastUpdatedAt) : 0;
      if (ta !== tb) return tb - ta;
      return a.name.localeCompare(b.name, 'ko');
    });
  }, [results, members, canViewAll, myTeam, teamFilter, nameFilter]);

  return (
    <div className="pt-5 mt-2 border-t border-border space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Award className="w-5 h-5 text-primary" strokeWidth={1.75} />
          <div>
            <h3 className="text-sm font-bold text-foreground">상담역량 평가시험 결과</h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              난이도별 4회차 중 합격(80점 이상)한 회차 수와 최고 점수입니다.
              {!canViewAll && ` ${myTeam} 소속만 표시됩니다.`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="상담원명 검색..."
              value={nameFilter}
              onChange={(e) => setNameFilter(e.target.value)}
              className="text-xs pl-8 pr-3 py-1.5 rounded-lg border border-input bg-background text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary w-44 sm:w-56"
            />
          </div>
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-border bg-background text-muted-foreground hover:text-foreground hover:bg-muted transition-colors flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            새로고침
          </button>
        </div>
      </div>

      {loading ? (
        <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 size={16} className="animate-spin text-primary" />
          시험 결과를 불러오는 중...
        </div>
      ) : error ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-destructive">
          <AlertCircle size={16} />
          {error}
        </div>
      ) : !canViewAll && !members ? (
        <div className="py-8 text-center text-xs text-muted-foreground">
          팀원 정보를 불러오지 못해 팀별 결과를 표시할 수 없습니다. 새로고침해 주세요.
        </div>
      ) : agentRows.length === 0 ? (
        <div className="py-10 text-center text-xs text-muted-foreground">
          {nameFilter.trim() ? `'${nameFilter.trim()}'에 해당하는 상담원이 없습니다.` : '아직 시험 결과가 없습니다.'}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead>
              <tr className="bg-muted/50 border-b border-border text-muted-foreground font-semibold whitespace-nowrap">
                <th className="py-3 px-4">상담원</th>
                <th className="py-3 px-4">소속 팀</th>
                {LEVELS.map((l) => (
                  <th key={l.key} className="py-3 px-4">{l.label}</th>
                ))}
                <th className="py-3 px-4 text-right">최근 응시</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {agentRows.map((row) => (
                <tr key={row.userId} className="hover:bg-muted/30 transition-colors">
                  <td className="py-3 px-4 font-semibold text-foreground whitespace-nowrap">{row.name}</td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    {row.teamName ? (
                      <span className="px-2 py-0.5 rounded text-2xs font-semibold bg-muted text-foreground border border-border font-mono">
                        {row.teamName}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </td>
                  {LEVELS.map((l) => {
                    const lv = row.levels[l.key];
                    if (lv.takenRounds === 0) {
                      return (
                        <td key={l.key} className="py-3 px-4 text-muted-foreground whitespace-nowrap">미응시</td>
                      );
                    }
                    const mastered = lv.passedRounds >= 4;
                    return (
                      <td key={l.key} className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded font-bold font-mono tabular-nums border ${
                            mastered
                              ? 'bg-primary/10 text-primary border-primary/25'
                              : 'bg-muted/60 text-foreground border-border'
                          }`}
                        >
                          {lv.passedRounds}/4 합격
                        </span>
                        <span className="ml-1.5 text-muted-foreground font-mono tabular-nums">
                          최고 {lv.bestScore ?? 0}점
                        </span>
                      </td>
                    );
                  })}
                  <td className="py-3 px-4 text-right text-muted-foreground font-mono tabular-nums whitespace-nowrap">
                    {fmtDateTime(row.lastUpdatedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default ExamResultsAdminPanel;

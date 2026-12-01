import React from 'react';
import { Headset, User } from 'lucide-react';

export interface TranscriptChatLine {
  id?: string | number;
  speaker: string;
  time?: string;
  text: string;
}

const LINE_PATTERN =
  /^(?:\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*)?(상담원|고객|담당자|사무장|의뢰인|신청인)\s*:\s*(.*)$/;

/**
 * 일반 텍스트(예: 상담 특이사항 메모) 안에 `[00:42] 상담원: ... / [00:47] 고객: ...` 형식의
 * 대화록이 2줄 이상 포함되어 있으면 메신저형 발화 배열로 파싱한다.
 */
export function parseTranscriptTextToLines(raw: string): TranscriptChatLine[] | null {
  if (!raw || !raw.trim()) return null;
  const rawLines = raw.split(/\r?\n/);
  const parsed: TranscriptChatLine[] = [];
  let matchCount = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed) continue;
    const m = trimmed.match(LINE_PATTERN);
    if (m) {
      matchCount++;
      parsed.push({
        id: `memo-line-${i}`,
        time: m[1] || undefined,
        speaker: m[2],
        text: (m[3] || '').trim(),
      });
    } else if (parsed.length > 0) {
      parsed[parsed.length - 1].text = `${parsed[parsed.length - 1].text}\n${trimmed}`.trim();
    } else {
      return null;
    }
  }

  return matchCount >= 2 ? parsed : null;
}

interface TranscriptChatViewProps {
  lines: TranscriptChatLine[];
  compact?: boolean;
}

/**
 * 카카오톡/메신저 스타일 대화록 뷰어
 * - 고객: 좌측 정렬 · 에메랄드 아이콘 · 화이트/슬레이트 말풍선
 * - 상담원/담당자/사무장: 우측 정렬 · 블루 아이콘 · 소프트 블루 말풍선 & 딥 블루 텍스트
 */
export const TranscriptChatView: React.FC<TranscriptChatViewProps> = ({ lines, compact = false }) => {
  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      {lines.map((line, idx) => {
        const isAgent = /상담원|담당자|사무장/.test(line.speaker);
        const prev = idx > 0 ? lines[idx - 1] : null;
        const prevIsAgent = prev ? /상담원|담당자|사무장/.test(prev.speaker) : null;
        const isConsecutive = prev !== null && prevIsAgent === isAgent && prev.speaker === line.speaker;

        const avatarSize = compact ? 'w-6 h-6' : 'w-7 h-7';
        const iconSize = compact ? 12 : 14;

        return (
          <div
            key={line.id ?? idx}
            className={`flex items-start gap-2 ${isAgent ? 'justify-end' : 'justify-start'} ${
              isConsecutive ? 'mt-0.5' : idx > 0 ? (compact ? 'mt-2.5' : 'mt-3') : ''
            }`}
          >
            {/* 고객 아바타 (좌측) */}
            {!isAgent && (
              <div className="shrink-0 w-7 flex justify-center">
                {!isConsecutive ? (
                  <div
                    className={`${avatarSize} rounded-full bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-600 dark:text-emerald-400`}
                    title={line.speaker}
                  >
                    <User size={iconSize} strokeWidth={2} />
                  </div>
                ) : null}
              </div>
            )}

            {/* 말풍선 본문 */}
            <div className={`flex flex-col max-w-[85%] ${isAgent ? 'items-end' : 'items-start'}`}>
              {!isConsecutive && (
                <div className={`flex items-center gap-1.5 mb-1 px-0.5 ${isAgent ? 'flex-row-reverse' : 'flex-row'}`}>
                  <span
                    className={`text-[11px] font-bold ${
                      isAgent
                        ? 'text-primary'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {line.speaker}
                  </span>
                  {line.time && (
                    <span className="text-[11px] text-muted-foreground font-mono tabular-nums">
                      {line.time}
                    </span>
                  )}
                </div>
              )}

              <div className={`flex items-end gap-1.5 ${isAgent ? 'flex-row-reverse' : 'flex-row'}`}>
                <div
                  className={`px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap break-keep shadow-2xs border ${
                    isAgent
                      ? 'bg-blue-50/95 dark:bg-blue-950/45 border-blue-200/80 dark:border-blue-800/60 text-blue-950 dark:text-blue-100 rounded-2xl rounded-tr-xs'
                      : 'bg-card border-border text-slate-800 dark:text-slate-100 rounded-2xl rounded-tl-xs'
                  }`}
                >
                  {line.text}
                </div>
                {isConsecutive && line.time && (
                  <span className="text-[10px] text-muted-foreground/80 font-mono tabular-nums shrink-0 pb-0.5">
                    {line.time}
                  </span>
                )}
              </div>
            </div>

            {/* 상담원 아바타 (우측) */}
            {isAgent && (
              <div className="shrink-0 w-7 flex justify-center">
                {!isConsecutive ? (
                  <div
                    className={`${avatarSize} rounded-full bg-primary/10 border border-primary/25 flex items-center justify-center text-primary`}
                    title={line.speaker}
                  >
                    <Headset size={iconSize} strokeWidth={2} />
                  </div>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

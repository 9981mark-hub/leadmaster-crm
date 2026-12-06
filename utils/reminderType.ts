// 리마인더(일정) 종류 정리 (2026-12-07 [KIRO])
// 텔레그램 자동 일정(웹훅)은 '방문'·'출장'·'미팅' 같은 짧은 이름으로 저장해 왔고, 화면은 '방문미팅'·'출장미팅'만 알았다.
// 그래서 일정 캘린더의 종류 필터(통화·재통화·입금·문자·기타)에 걸리지 않아 목록에서 사라졌다.
// 저장된 값은 그대로 두고, 화면에서는 이 함수로 종류를 묶어서 본다.

export type ReminderCategory = '통화' | '미팅' | '입금' | '문자' | '기타';
export const REMINDER_CATEGORIES: ReminderCategory[] = ['통화', '미팅', '입금', '문자', '기타'];

/** 저장된 종류 이름 → 화면 필터 묶음 */
export const reminderCategory = (type?: string | null): ReminderCategory => {
  const t = (type || '통화').replace(/\s/g, '');
  if (/통화|전화|콜/.test(t)) return '통화';
  if (/미팅|방문|내방|출장|상담예약|면담/.test(t)) return '미팅';
  if (/입금|수임료|착수금/.test(t)) return '입금';
  if (/문자|SMS/i.test(t)) return '문자';
  return '기타';
};

/** 저장된 종류 이름 → 표준 이름 (색상·아이콘용). 예: '방문' → '방문미팅', '출장' → '출장미팅' */
export const canonicalReminderType = (type?: string | null): string => {
  const t = (type || '통화').replace(/\s/g, '');
  if (t === '방문미팅' || t === '출장미팅') return t;
  if (/출장/.test(t)) return '출장미팅';
  if (/미팅|방문|내방|면담/.test(t)) return '방문미팅';
  if (/재통화|통화예약/.test(t)) return '재통화';
  return type || '통화';
};

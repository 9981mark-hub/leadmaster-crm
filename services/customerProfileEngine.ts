/**
 * 가상고객 페르소나 v3 생성기 (실시간 음성 모의콜용) — 2026-12-12 [KIRO]
 * 기획: docs/private/기획서_가상고객_페르소나_v3_2026-12-12.md
 *
 * 원칙
 *  1) 순서대로 만들고 뒤 항목은 앞에서 정한 값과 맞는 것만 고른다 (나이 → 가구 → 직업 → 집 → 빚 → 성향 …).
 *  2) 고객 사실은 숫자·목록으로 구조화한다. 지시문·정답·평가는 모두 이 값에서 만든다.
 *  3) 고객이 아는 것만 지시문에 넣는다. 상담원용 정답(coach)은 넣지 않는다.
 *  4) 모순 검사에 걸리면 다시 뽑는다.
 * 대표님 결정(12-12): 나이 20대 10·30대 20·40대 30·50대 25·60대 12·70대 3%, 성향 의심 45·질문 25·체념 20·재촉 5·하소연 3·협조 2%.
 * 금액 단위: 만원.
 */
import type { TrainingPersona } from './trainingService';
import { DEFAULT_LIVING_COST, type CustomerBehaviorType, type GroundTruthLegalDiagnosis } from './trainingProceduralEngine';

// ---------------------------------------------------------------------------
// 난수 (seed가 같으면 같은 고객 → "같은 고객 다시"와 평가 대조용)
// ---------------------------------------------------------------------------
function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
type Rng = () => number;
const pickOne = <T,>(r: Rng, arr: T[]): T => arr[Math.floor(r() * arr.length)];
const between = (r: Rng, min: number, max: number) => Math.round(min + r() * (max - min));
const chance = (r: Rng, p: number) => r() < p;
function weighted<T>(r: Rng, items: Array<[T, number]>): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [v, w] of items) { if ((x -= w) < 0) return v; }
  return items[items.length - 1][0];
}
const roundTo = (n: number, step: number) => Math.max(step, Math.round(n / step) * step);
const won = (man: number) => (man >= 10000 ? `${Math.floor(man / 10000)}억${man % 10000 ? ` ${(man % 10000).toLocaleString()}만` : ''}` : `${man.toLocaleString()}만`) + ' 원';

// ---------------------------------------------------------------------------
// 구조
// ---------------------------------------------------------------------------
export type AgeBand = '20' | '30' | '40' | '50' | '60' | '70';
export type Gender = 'male' | 'female';
export type JobType = '정규직' | '계약직' | '일용직' | '자영업' | '프리랜서' | '무직' | '수급자';
export type HousingType = '자가' | '전세' | '월세' | '가족집' | '고시원';
export type DebtKind = '은행' | '카드' | '캐피탈' | '저축은행' | '대부' | '사채' | '세금' | '보증';

export interface Debt {
  creditor: string; kind: DebtKind; principal: number; monthlyPayment: number;
  overdueDays: number; openedMonthsAgo: number; isGuarantee: boolean;
}

export interface CustomerProfile {
  seed: number;
  identity: { name: string; age: number; ageBand: AgeBand; gender: Gender; region: string; court: string };
  household: {
    marital: '미혼' | '기혼' | '이혼' | '사별';
    spouseIncome: number; children: number[]; supportedParents: number; size: number;
  };
  work: { title: string; type: JobType; proof: string; netMonthly: number; hours: string };
  housing: { type: HousingType; owner: string; deposit: number; monthlyRent: number; marketValue: number; mortgage: number; text: string };
  assets: Array<{ kind: string; value: number; note?: string }>;
  debts: Debt[];
  collection: { calls: '없음' | '가끔' | '하루에도 여러 번'; garnishment: '없음' | '통장' | '급여'; lawsuit: boolean };
  history: { pastProcedure: string; otherFirms: boolean; familyKnows: '안다' | '일부만' | '모른다'; familyOpposes: boolean };
  cause: { id: string; title: string; story: string };
  knowledge: { exact: string[]; rough: string[]; unknown: string[]; misconceptions: string[] };
  motive: { surface: string; hiddenWorry: string; blocker: string; convinces: string[] };
  conversation: {
    behavior: CustomerBehaviorType; opening: string; register: string; length: string;
    startEmotion: string; opensWhen: string[]; closesWhen: string[]; hangupWhen: string;
    distraction: string; questions: string[]; secrets: string[];
  };
  coach: { diagnosis: GroundTruthLegalDiagnosis; notes: string[] };
}

// ---------------------------------------------------------------------------
// 재료
// ---------------------------------------------------------------------------
const SURNAMES = ['김', '이', '박', '최', '정', '강', '조', '윤', '장', '임', '한', '오', '서', '신', '권', '황', '안', '송', '류', '홍'];
const MALE_NAMES: Record<string, string[]> = {
  young: ['민준', '서준', '도윤', '현우', '지훈', '건우', '우진', '준혁', '태윤', '승민', '재원', '동현'],
  mid: ['성민', '정훈', '상현', '준호', '영민', '지성', '민수', '재훈', '성호', '동욱', '진우', '형준'],
  old: ['영수', '종철', '병철', '상철', '만석', '기철', '정남', '용수', '광호', '재석', '동수', '춘식'],
};
const FEMALE_NAMES: Record<string, string[]> = {
  young: ['지민', '서연', '수빈', '예은', '하은', '지원', '유진', '다은', '채원', '민지', '수아', '나연'],
  mid: ['은영', '지혜', '수진', '미영', '현정', '선영', '은정', '혜진', '정아', '미경', '소영', '희정'],
  old: ['영숙', '순자', '정자', '말순', '옥순', '미숙', '경자', '명숙', '춘자', '영자', '복순', '정희'],
};

const REGIONS: Array<{ region: string; court: string }> = [
  { region: '서울 강서구', court: '서울회생법원' }, { region: '서울 노원구', court: '서울회생법원' },
  { region: '서울 관악구', court: '서울회생법원' }, { region: '경기 수원시', court: '수원회생법원' },
  { region: '경기 부천시', court: '서울회생법원' }, { region: '경기 성남시', court: '수원회생법원' },
  { region: '경기 의정부시', court: '의정부지방법원' }, { region: '인천 남동구', court: '인천지방법원' },
  { region: '부산 해운대구', court: '부산회생법원' }, { region: '부산 사하구', court: '부산회생법원' },
  { region: '대구 달서구', court: '대구회생법원' }, { region: '대전 서구', court: '대전회생법원' },
  { region: '광주 북구', court: '광주회생법원' }, { region: '울산 남구', court: '울산지방법원' },
  { region: '충북 청주시', court: '청주지방법원' }, { region: '전북 전주시', court: '전주지방법원' },
  { region: '경남 창원시', court: '창원지방법원' }, { region: '강원 원주시', court: '춘천지방법원' },
];

interface JobSeed {
  title: string; type: JobType; ageMin: number; ageMax: number; gender?: Gender;
  income: [number, number]; proof: string; hours: string; distractions: string[];
}
const JOBS: JobSeed[] = [
  { title: '중소기업 사무직', type: '정규직', ageMin: 24, ageMax: 58, income: [230, 330], proof: '급여명세서', hours: '평일 9~6시', distractions: ['회사 자리라 작게 말함', '잠깐 탕비실로 나옴'] },
  { title: '제조업 생산직', type: '정규직', ageMin: 22, ageMax: 62, income: [260, 380], proof: '급여명세서', hours: '2교대', distractions: ['쉬는 시간 10분뿐', '공장 소음'] },
  { title: '물류센터 상하차', type: '계약직', ageMin: 21, ageMax: 55, income: [230, 300], proof: '급여명세서', hours: '야간', distractions: ['야간 근무 끝나고 피곤함'] },
  { title: '편의점 아르바이트', type: '계약직', ageMin: 20, ageMax: 34, income: [150, 210], proof: '통장 입금', hours: '교대', distractions: ['손님 오면 잠깐 끊김'] },
  { title: '콜센터 상담원', type: '계약직', ageMin: 22, ageMax: 50, gender: 'female', income: [210, 260], proof: '급여명세서', hours: '평일 9~6시', distractions: ['점심시간에 받음'] },
  { title: '요양보호사', type: '계약직', ageMin: 45, ageMax: 68, gender: 'female', income: [190, 240], proof: '급여명세서', hours: '교대', distractions: ['어르신 돌보는 중이라 짧게'] },
  { title: '간호조무사', type: '정규직', ageMin: 25, ageMax: 55, gender: 'female', income: [220, 280], proof: '급여명세서', hours: '교대', distractions: ['병원 복도에서 받음'] },
  { title: '어린이집 보육교사', type: '정규직', ageMin: 25, ageMax: 50, gender: 'female', income: [220, 260], proof: '급여명세서', hours: '평일 낮', distractions: ['아이들 소리'] },
  { title: '마트 계산원', type: '계약직', ageMin: 35, ageMax: 64, gender: 'female', income: [170, 220], proof: '급여명세서', hours: '교대', distractions: ['휴게실에서 받음'] },
  { title: '식당 주방 보조', type: '일용직', ageMin: 40, ageMax: 68, income: [160, 230], proof: '통장 입금', hours: '점심·저녁', distractions: ['장사 준비 중'] },
  { title: '건설 현장 일용직', type: '일용직', ageMin: 30, ageMax: 66, gender: 'male', income: [200, 330], proof: '없음(현금)', hours: '새벽~오후', distractions: ['현장 소음', '일 없는 날이라 집에 있음'] },
  { title: '택배 기사', type: '프리랜서', ageMin: 28, ageMax: 60, gender: 'male', income: [280, 420], proof: '사업소득(3.3%)', hours: '오전~밤', distractions: ['배송 중 차 안'] },
  { title: '배달 라이더', type: '프리랜서', ageMin: 20, ageMax: 50, gender: 'male', income: [220, 350], proof: '사업소득(3.3%)', hours: '점심·저녁', distractions: ['배달 대기 중', '오토바이 세우고 받음'] },
  { title: '화물차 기사', type: '자영업', ageMin: 35, ageMax: 66, gender: 'male', income: [300, 450], proof: '종합소득세 신고', hours: '불규칙', distractions: ['운전 중이라 블루투스로 받음'] },
  { title: '택시 기사', type: '자영업', ageMin: 45, ageMax: 75, gender: 'male', income: [200, 300], proof: '종합소득세 신고', hours: '격일', distractions: ['손님 내리고 받음'] },
  { title: '치킨집 운영', type: '자영업', ageMin: 35, ageMax: 65, income: [150, 350], proof: '카드매출', hours: '오후~새벽', distractions: ['가게 준비 중'] },
  { title: '네일숍 운영', type: '자영업', ageMin: 28, ageMax: 55, gender: 'female', income: [150, 300], proof: '카드매출', hours: '낮', distractions: ['손님 시술 중 잠깐'] },
  { title: '온라인 쇼핑몰 운영', type: '자영업', ageMin: 25, ageMax: 50, income: [100, 300], proof: '카드매출', hours: '불규칙', distractions: ['집에서 포장 중'] },
  { title: '보험 설계사', type: '프리랜서', ageMin: 30, ageMax: 62, income: [180, 400], proof: '사업소득(3.3%)', hours: '불규칙', distractions: ['고객 만나러 가는 중'] },
  { title: '프리랜서 디자이너', type: '프리랜서', ageMin: 24, ageMax: 45, income: [150, 330], proof: '사업소득(3.3%)', hours: '불규칙', distractions: ['카페에서 작업 중'] },
  { title: '아파트 경비원', type: '계약직', ageMin: 58, ageMax: 75, gender: 'male', income: [180, 230], proof: '급여명세서', hours: '격일 24시간', distractions: ['경비실에서 받음'] },
  { title: '건물 청소원', type: '계약직', ageMin: 50, ageMax: 72, gender: 'female', income: [160, 210], proof: '급여명세서', hours: '새벽', distractions: ['일 끝나고 버스 기다리는 중'] },
  { title: '취업 준비 중(무직)', type: '무직', ageMin: 22, ageMax: 35, income: [0, 60], proof: '없음', hours: '-', distractions: ['집에 있음'] },
  { title: '실직 후 구직 중', type: '무직', ageMin: 36, ageMax: 63, income: [0, 80], proof: '실업급여', hours: '-', distractions: ['집에 있음'] },
  { title: '기초생활수급자', type: '수급자', ageMin: 40, ageMax: 77, income: [60, 90], proof: '수급 통장', hours: '-', distractions: ['몸이 안 좋아 누워 있음'] },
  { title: '공기업 협력사 정규직', type: '정규직', ageMin: 28, ageMax: 58, income: [320, 450], proof: '급여명세서', hours: '평일 9~6시', distractions: ['회의 들어가기 전'] },
];

interface CauseSeed {
  id: string; title: string;
  when: (p: Partial<CustomerProfile>) => boolean;
  total: [number, number];
  kinds: DebtKind[];
  story: string[];
  secret?: string; worry: string; misconception?: string; note?: string;
}
const isMarried = (p: Partial<CustomerProfile>) => p.household?.marital === '기혼';
const CAUSES: CauseSeed[] = [
  { id: 'living', title: '생활비 부족 돌려막기', when: () => true, total: [2500, 6000], kinds: ['카드', '카드', '캐피탈', '저축은행', '은행'],
    story: ['월급으로 생활비가 모자라서 카드로 버티다가 카드론 받고, 그거 갚으려고 또 빌리고 그렇게 됐어요.', '처음엔 몇백이었는데 돌려막다 보니까 이렇게 불어났네요.'],
    worry: '신용불량자 돼서 카드 못 쓰면 생활이 안 될까 봐', misconception: '회생하면 다시는 대출을 못 받는다' },
  { id: 'business', title: '가게 폐업', when: (p) => ['자영업', '무직', '일용직', '계약직'].includes(p.work?.type || '') && (p.identity?.age || 0) >= 32,
    total: [5000, 15000], kinds: ['은행', '은행', '캐피탈', '카드', '저축은행', '세금'],
    story: ['가게를 했었는데 장사가 안 돼서 문을 닫았어요. 인테리어 대출이랑 운영자금 빌린 게 다 남았어요.', '처음엔 버텨 보려고 카드론까지 끌어다 썼는데 결국 접었죠.'],
    worry: '가게 하면서 생긴 빚도 회생이 되는지', misconception: '사업자 빚은 개인회생이 안 된다', note: '사업자 대출·세금 체납 확인 필요. 세금은 면책 안 되는 채권' },
  { id: 'crypto', title: '코인·주식 투자 손실', when: (p) => (p.identity?.age || 99) <= 45, total: [3000, 9000], kinds: ['은행', '은행', '저축은행', '카드', '캐피탈'],
    story: ['코인 하다가 크게 잃었어요. 처음엔 좀 벌었는데 대출까지 받아서 넣었다가 다 날렸어요.'],
    secret: '부모님은 투자로 잃은 걸 모르고 생활비 대출로 알고 있음', worry: '투자로 생긴 빚은 회생 안 해 준다던데', misconception: '코인 빚은 무조건 기각된다', note: '투자 손실은 법원마다 반영 기준이 다름 → 사무장 확인' },
  { id: 'medical', title: '가족 병원비', when: (p) => (p.identity?.age || 0) >= 30, total: [2000, 5000], kinds: ['카드', '카드', '캐피탈', '저축은행'],
    story: ['어머니가 쓰러지셔서 병원비를 감당하려고 카드랑 대출을 썼어요.', '수술비에 간병비까지 들어가니까 감당이 안 됐어요.'],
    worry: '가족한테 피해가 갈까 봐' },
  { id: 'fraud', title: '보증·지인 사기', when: (p) => (p.identity?.age || 0) >= 30, total: [3000, 8000], kinds: ['보증', '은행', '카드', '대부'],
    story: ['친한 형이 사업한다고 보증 서 달래서 서 줬는데 그 형이 연락이 끊겼어요.', '제가 빌린 것도 아닌데 다 제 앞으로 날아오더라고요.'],
    worry: '내가 쓴 돈도 아닌데 왜 내가 갚아야 하는지 억울함', misconception: '보증 빚은 회생에 안 들어간다' },
  { id: 'secret_card', title: '배우자 몰래 생긴 카드빚', when: (p) => isMarried(p) && p.identity?.gender === 'female', total: [2000, 5000], kinds: ['카드', '카드', '카드', '캐피탈'],
    story: ['애들 학원비랑 생활비가 모자라서 남편 몰래 카드를 썼는데 이렇게 커졌어요.'],
    secret: '남편이 전혀 모름 — 우편물·전화가 집으로 오는 게 제일 무서움', worry: '남편이 알게 될까 봐' },
  { id: 'jeonse_fraud', title: '전세사기 피해', when: (p) => ['전세', '월세'].includes(p.housing?.type || '') && (p.identity?.age || 99) <= 45, total: [8000, 20000], kinds: ['은행', '은행', '카드'],
    story: ['전세 들어갔던 집이 깡통전세였어요. 집주인이 연락이 안 되고 보증금을 못 돌려받았어요. 전세대출은 그대로 남았고요.'],
    worry: '보증금 못 받은 것도 억울한데 대출까지 갚아야 하는지', note: '전세사기 피해자 지원 제도 함께 확인' },
  { id: 'gambling', title: '도박·경마', when: (p) => p.identity?.gender === 'male' && (p.identity?.age || 0) >= 28, total: [3000, 8000], kinds: ['카드', '대부', '사채', '저축은행', '캐피탈'],
    story: ['처음엔 생활비 문제라고 하고 자세히 말 안 함'], secret: '사실은 스포츠 토토·불법 도박으로 생긴 빚 (직접 물으면 머뭇거리며 인정)',
    worry: '도박이라고 하면 안 해 줄까 봐', note: '도박 채무는 면책·인가에 불리할 수 있음 → 솔직히 말하도록 유도, 판단은 사무장' },
  { id: 'job_loss', title: '실직·소득 감소', when: (p) => (p.identity?.age || 0) >= 30, total: [2500, 7000], kinds: ['은행', '카드', '카드', '캐피탈'],
    story: ['다니던 회사가 어려워져서 그만두게 됐어요. 그동안 쓰던 대출 이자를 못 내게 됐어요.'], worry: '지금 소득이 적은데 회생이 되는지' },
  { id: 'student', title: '학자금·사회초년생 생활비', when: (p) => (p.identity?.age || 99) <= 32, total: [1500, 4000], kinds: ['은행', '카드', '캐피탈', '저축은행'],
    story: ['학자금 대출에 자취 생활비까지 카드로 쓰다 보니 이렇게 됐어요. 첫 직장도 오래 못 다녔고요.'],
    worry: '나이가 어린데 벌써 이런 걸 해도 되는지', misconception: '회생하면 취업할 때 회사가 안다' },
  { id: 'tax', title: '세금 체납', when: (p) => p.work?.type === '자영업' || p.work?.type === '프리랜서', total: [3000, 9000], kinds: ['세금', '은행', '카드', '캐피탈'],
    story: ['장사하면서 부가세랑 종소세를 제때 못 냈어요. 가산세까지 붙어서 체납이 꽤 돼요.'],
    worry: '세금도 줄어드는지', misconception: '세금도 다 탕감된다', note: '세금은 면책 안 됨, 우선 변제 대상' },
];

// 성향 프로필 (행동 유형 + 태도 통합)
interface BehaviorSeed {
  id: CustomerBehaviorType; weight: number; startEmotion: string; length: string;
  opensWhen: string[]; closesWhen: string[]; hangupWhen: string; openings: string[];
}
const BEHAVIORS: BehaviorSeed[] = [
  { id: 'cold_skeptic', weight: 45, startEmotion: '경계·약간 짜증', length: '짧게, 한두 마디',
    opensWhen: ['어디인지·왜 전화했는지 분명히 밝힘', '내 번호를 어떻게 알았는지 납득되게 설명'],
    closesWhen: ['얼버무림', '소속도 안 밝히고 빚부터 물음', '말이 너무 빠르고 영업 티가 남'],
    hangupWhen: '번호 출처를 두 번 물어도 제대로 설명을 못 들으면 "됐어요, 끊을게요"',
    openings: ['여보세요? 누구세요?', '네, 여보세요? 어디시죠?', '여보세요… 누구신데요?'] },
  { id: 'rapid_inquirer', weight: 25, startEmotion: '불안', length: '한두 문장, 궁금한 걸 되물음',
    opensWhen: ['걱정(직장·신용·가족)에 쉬운 말로 답해 줌', '모르는 건 사무장이 정확히 알려 준다고 솔직히 말함'],
    closesWhen: ['어려운 법률 용어', '"무조건 된다" 같은 단정'],
    hangupWhen: '같은 걱정을 세 번 물어도 답을 못 들으면 "생각해 볼게요" 하고 끊으려 함',
    openings: ['네 여보세요?', '여보세요? 네…'] },
  { id: 'despairing', weight: 20, startEmotion: '무기력·체념', length: '힘없이 짧게',
    opensWhen: ['차분하게 공감해 줌', '현실적인 방법이 있다고 쉽게 설명'],
    closesWhen: ['훈계', '재촉', '너무 밝고 들뜬 영업 말투'],
    hangupWhen: '공감 없이 몰아붙이면 "어차피 안 돼요, 끊을게요"',
    openings: ['…네, 여보세요.', '여보세요…'] },
  { id: 'bottom_liner', weight: 5, startEmotion: '조급', length: '아주 짧게, 결론 재촉',
    opensWhen: ['요점부터 말함', '몇 분이면 되는지 약속'],
    closesWhen: ['긴 설명', '같은 말 반복'],
    hangupWhen: '1분 넘게 본론이 없으면 "바빠요, 끊어요"',
    openings: ['네, 말씀하세요. 바빠서요.', '여보세요? 빨리 말씀하세요.'] },
  { id: 'storyteller', weight: 3, startEmotion: '서러움', length: '마음 열리면 두세 문장으로 길게',
    opensWhen: ['끝까지 들어 줌', '"많이 힘드셨겠어요" 같은 공감'],
    closesWhen: ['말을 자르고 질문만 함'],
    hangupWhen: '거의 끊지 않음 (서운하면 말수가 줄어듦)',
    openings: ['네 여보세요… 아이고, 네.', '여보세요? 네네.'] },
  { id: 'gentle', weight: 2, startEmotion: '차분', length: '한두 문장',
    opensWhen: ['친절한 안내'], closesWhen: ['무례한 말투'],
    hangupWhen: '무례하면 정중하게 끊음',
    openings: ['네, 여보세요?', '네 안녕하세요.'] },
];

const QUESTION_POOL: Record<string, string[]> = {
  credit: ['회생하면 신용불량자 되는 거예요?', '나중에 카드는 다시 만들 수 있어요?'],
  job: ['회사에 연락 가거나 알려지는 거 아니에요?', '월급 압류 들어오면 회사가 알잖아요?'],
  family: ['가족한테 우편물 가는 거 아니에요?', '배우자 재산도 문제가 돼요?'],
  cost: ['그래서 비용은 얼마나 드는데요?', '돈 없는데 상담비 받는 거 아니에요?'],
  doubt: ['이거 보이스피싱 아니에요?', '제 번호는 어디서 아셨어요?'],
  result: ['그럼 한 달에 얼마 내면 돼요?', '진짜 빚이 줄어들긴 해요?'],
};

// ---------------------------------------------------------------------------
// 생성
// ---------------------------------------------------------------------------
const AGE_BANDS: Array<[AgeBand, number]> = [['20', 10], ['30', 20], ['40', 30], ['50', 25], ['60', 12], ['70', 3]];
const AGE_RANGE: Record<AgeBand, [number, number]> = { '20': [21, 29], '30': [30, 39], '40': [40, 49], '50': [50, 59], '60': [60, 69], '70': [70, 77] };

function buildOnce(seed: number): CustomerProfile {
  const r = mulberry32(seed);
  // 1. 나이·성별
  const ageBand = weighted(r, AGE_BANDS);
  const age = between(r, ...AGE_RANGE[ageBand]);
  const gender: Gender = chance(r, 0.5) ? 'male' : 'female';
  const nameAge = age < 36 ? 'young' : age < 56 ? 'mid' : 'old';
  const name = pickOne(r, SURNAMES) + pickOne(r, (gender === 'male' ? MALE_NAMES : FEMALE_NAMES)[nameAge]);
  const loc = pickOne(r, REGIONS);

  // 2. 가구
  let marital: CustomerProfile['household']['marital'] = '미혼';
  if (age >= 30) marital = weighted(r, [['기혼', age < 40 ? 50 : 62], ['미혼', age < 40 ? 38 : 13], ['이혼', 20], ['사별', age >= 60 ? 15 : 2]]);
  else if (age >= 26) marital = chance(r, 0.15) ? '기혼' : '미혼';
  const children: number[] = [];
  if (marital !== '미혼' && age >= 27 && chance(r, 0.8)) {
    const n = weighted(r, [[1, 45], [2, 45], [3, 10]]);
    for (let i = 0; i < n; i++) {
      const childAge = age - between(r, 26, 36) - i * between(r, 1, 4);
      if (childAge >= 0) children.push(childAge);
    }
  }
  const supportedParents = age >= 40 && age <= 64 && chance(r, 0.2) ? 1 : 0;

  // 3. 직업·소득
  const jobs = JOBS.filter((j) => age >= j.ageMin && age <= j.ageMax && (!j.gender || j.gender === gender));
  const job = pickOne(r, jobs);
  const netMonthly = roundTo(between(r, ...job.income), 5);
  const spouseIncome = marital === '기혼' && chance(r, 0.6) ? roundTo(between(r, 150, 320), 10) : 0;
  const minorChildren = children.filter((c) => c < 19).length;
  // 부양가족 기준 가구원 수: 소득 있는 배우자·성인 자녀는 빼고 센다 (생계비 계산용)
  const size = 1 + (marital === '기혼' && spouseIncome === 0 ? 1 : 0) + minorChildren + supportedParents;

  // 4. 집
  const housingOpts: Array<[HousingType, number]> = [];
  if (job.type !== '수급자' && age >= 35) housingOpts.push(['자가', job.type === '정규직' || job.type === '자영업' ? 18 : 8]);
  housingOpts.push(['전세', age < 50 ? 25 : 12], ['월세', 35]);
  if (age < 35 || marital === '미혼') housingOpts.push(['가족집', age < 30 ? 30 : 10]);
  if ((job.type === '무직' || job.type === '일용직' || job.type === '수급자') && marital !== '기혼') housingOpts.push(['고시원', 8]);
  const htype = weighted(r, housingOpts);
  let deposit = 0, monthlyRent = 0, marketValue = 0, mortgage = 0;
  let owner = '본인';
  if (htype === '자가') {
    marketValue = roundTo(between(r, 15000, 45000), 500); mortgage = roundTo(marketValue * (0.4 + r() * 0.45), 500);
    if (marital === '기혼' && chance(r, 0.35)) owner = '배우자';
  } else if (htype === '전세') { deposit = roundTo(between(r, 6000, 22000), 500); }
  else if (htype === '월세') { deposit = roundTo(between(r, 300, 3000), 100); monthlyRent = roundTo(between(r, 35, 80), 5); }
  else if (htype === '가족집') { owner = age < 40 ? '부모님' : '형제'; }
  else { monthlyRent = roundTo(between(r, 30, 45), 5); }
  const region = loc.region;
  const housingText = {
    자가: `${region} 아파트 자가(${owner} 명의, 시세 약 ${won(marketValue)}, 담보대출 약 ${won(mortgage)})`,
    전세: `${region} 빌라 전세(보증금 ${won(deposit)}${chance(r, 0.6) ? ', 전세대출 있음' : ''})`,
    월세: `${region} 원룸·빌라 월세(보증금 ${won(deposit)}, 월세 ${monthlyRent}만 원)`,
    가족집: `${region} ${owner} 집에 같이 삶`,
    고시원: `${region} 고시원(월 ${monthlyRent}만 원)`,
  }[htype];

  const partial: Partial<CustomerProfile> = {
    identity: { name, age, ageBand, gender, region, court: loc.court },
    household: { marital, spouseIncome, children, supportedParents, size },
    work: { title: job.title, type: job.type, proof: job.proof, netMonthly, hours: job.hours },
    housing: { type: htype, owner, deposit, monthlyRent, marketValue, mortgage, text: housingText },
  };

  // 5. 빚 사연 + 채권사
  const cause = pickOne(r, CAUSES.filter((c) => c.when(partial)));
  const total = roundTo(between(r, ...cause.total), 100);
  const nDebts = between(r, 3, Math.min(7, cause.kinds.length + 2));
  const shares = Array.from({ length: nDebts }, () => 0.5 + r());
  const shareSum = shares.reduce((a, b) => a + b, 0);
  const NAMES: Record<DebtKind, string[]> = {
    은행: ['국민은행', '신한은행', '하나은행', '우리은행', '농협', '토스뱅크', '카카오뱅크'],
    카드: ['신한카드', '삼성카드', '현대카드', 'KB국민카드', '롯데카드', '하나카드'],
    캐피탈: ['현대캐피탈', 'KB캐피탈', '우리캐피탈', '롯데캐피탈'],
    저축은행: ['OK저축은행', 'SBI저축은행', '웰컴저축은행', '페퍼저축은행'],
    대부: ['○○대부', '△△대부'], 사채: ['개인 사채'], 세금: ['국세(세무서)', '지방세(구청)'], 보증: ['지인 사업 보증(은행)'],
  };
  const overdueBase = weighted(r, [[0, 30], [between(r, 5, 30), 25], [between(r, 31, 89), 25], [between(r, 90, 400), 20]]);
  const used = new Set<string>();
  const debts: Debt[] = shares.map((s, i) => {
    const kind = cause.kinds[i % cause.kinds.length] ?? pickOne(r, cause.kinds);
    let creditor = pickOne(r, NAMES[kind]);
    for (let k = 0; k < 4 && used.has(creditor); k++) creditor = pickOne(r, NAMES[kind]);
    used.add(creditor);
    const principal = roundTo((total * s) / shareSum, 50);
    const monthly = kind === '세금' || kind === '보증' ? 0 : roundTo(principal * (kind === '카드' ? 0.045 : 0.03), 5);
    return {
      creditor, kind, principal, monthlyPayment: monthly,
      overdueDays: Math.max(0, overdueBase + between(r, -5, 5) * (overdueBase > 0 ? 1 : 0)),
      openedMonthsAgo: between(r, 3, 60), isGuarantee: kind === '보증',
    };
  });
  const realTotal = debts.reduce((s, d) => s + d.principal, 0);
  // 최근 대출 1건 (6개월 이내) 확률
  if (chance(r, 0.35)) debts[debts.length - 1].openedMonthsAgo = between(r, 1, 6);

  // 6. 독촉·압류·이력
  const maxOver = Math.max(...debts.map((d) => d.overdueDays));
  const calls: CustomerProfile['collection']['calls'] = maxOver >= 30 ? '하루에도 여러 번' : maxOver > 0 ? '가끔' : '없음';
  const garnishment: CustomerProfile['collection']['garnishment'] = maxOver >= 90 && chance(r, 0.4) ? (job.type === '정규직' && chance(r, 0.5) ? '급여' : '통장') : '없음';
  const lawsuit = maxOver >= 120 && chance(r, 0.4);
  const pastProcedure = chance(r, 0.12) ? pickOne(r, ['5년 전 신복위 했다가 중간에 못 냄', '예전에 개인회생 상담만 받아 봄']) : '없음';
  const familyKnows: CustomerProfile['history']['familyKnows'] = cause.id === 'secret_card' ? '모른다' : marital === '기혼' ? weighted(r, [['안다', 50], ['일부만', 35], ['모른다', 15]]) : weighted(r, [['안다', 30], ['일부만', 30], ['모른다', 40]]);

  // 재산
  const assets: CustomerProfile['assets'] = [];
  if (job.title.includes('화물') || job.title.includes('택시')) assets.push({ kind: '영업용 차량', value: roundTo(between(r, 800, 3000), 100), note: '할부 남음' });
  else if (age >= 25 && chance(r, 0.4)) assets.push({ kind: '자동차', value: roundTo(between(r, 200, 1800), 100) });
  if (chance(r, 0.35)) assets.push({ kind: '보험 해약환급금', value: roundTo(between(r, 50, 600), 10) });
  if (chance(r, 0.3)) assets.push({ kind: '예금', value: roundTo(between(r, 10, 200), 10) });

  // 7. 성향
  const behavior = weighted(r, BEHAVIORS.map((b) => [b, b.weight] as [BehaviorSeed, number]));
  const register = age >= 60 ? '어르신 말투(조금 투박하게, "~했어요?", "아이고", "그래서 뭐요?")'
    : age >= 45 ? '보통 존댓말, 가끔 반말 섞이는 중년 말투' : '젊은 존댓말("~요", "아 진짜요?")';

  // 8. 지식·동기
  const secrets: string[] = [];
  if (cause.secret) secrets.push(cause.secret);
  if (debts.some((d) => d.kind === '사채' || d.kind === '대부') && chance(r, 0.6)) secrets.push('대부업·사채 빚은 창피해서 처음엔 말 안 함');
  if (familyKnows === '모른다' && cause.id !== 'secret_card') secrets.push('가족이 빚을 모름');
  const misconceptions = [cause.misconception, pickOne(r, ['회생하면 직장에 다 알려진다', '신청하면 바로 통장이 다 막힌다', '빚이 90%는 다 없어진다고 광고에서 봤다', '한 번 하면 평생 대출 못 받는다'])].filter(Boolean) as string[];
  const hiddenWorry = familyKnows === '모른다' ? '가족이 알게 되는 것' : cause.worry;
  const convinces = behavior.opensWhen.slice(0, 2);

  // 9. 질문
  const qKeys: string[] = [];
  if (behavior.id === 'cold_skeptic') qKeys.push('doubt');
  if (familyKnows !== '안다') qKeys.push('family');
  if (job.type === '정규직' || job.type === '계약직') qKeys.push('job');
  qKeys.push(pickOne(r, ['credit', 'cost', 'result']));
  const questions = Array.from(new Set(qKeys)).slice(0, 3).map((k) => pickOne(r, QUESTION_POOL[k]));

  const knowledge = {
    exact: ['내 월 실수령액', '사는 집 형태', '가족 구성'],
    rough: ['빚 총액 (대략 ' + won(roundTo(realTotal, 500)) + ' 정도라고 말함)', '카드사·은행 이름 몇 곳'],
    unknown: ['정확한 이자율', '연체 이자 금액', ...(debts.length >= 5 ? ['작은 빚 몇 건의 정확한 금액(찾아봐야 앎)'] : [])],
    misconceptions,
  };

  // 10. 정답 (상담원용)
  const diagnosis = diagnose({ netMonthly, spouseIncome, size, total: realTotal, assets, housing: { marketValue, mortgage, deposit, owner, type: htype }, jobType: job.type, court: loc.court });
  const notes = [cause.note, pastProcedure !== '없음' ? `과거 이력: ${pastProcedure}` : '', garnishment !== '없음' ? `${garnishment} 압류 중 → 금지·중지명령 안내 가능성` : '', debts.some((d) => d.openedMonthsAgo <= 6) ? '최근 6개월 안 대출 있음 → 사무장 확인' : ''].filter(Boolean) as string[];

  return {
    seed,
    identity: { name, age, ageBand, gender, region, court: loc.court },
    household: { marital, spouseIncome, children, supportedParents, size },
    work: { title: job.title, type: job.type, proof: job.proof, netMonthly, hours: job.hours },
    housing: { type: htype, owner, deposit, monthlyRent, marketValue, mortgage, text: housingText },
    assets, debts,
    collection: { calls, garnishment, lawsuit },
    history: { pastProcedure, otherFirms: chance(r, 0.2), familyKnows, familyOpposes: marital === '기혼' && familyKnows === '안다' && chance(r, 0.25) },
    cause: { id: cause.id, title: cause.title, story: cause.story.join(' ') },
    knowledge,
    motive: { surface: '빚을 줄일 수 있는지 알고 싶음', hiddenWorry, blocker: behavior.closesWhen[0], convinces },
    conversation: {
      behavior: behavior.id, opening: pickOne(r, behavior.openings), register, length: behavior.length,
      startEmotion: behavior.startEmotion, opensWhen: behavior.opensWhen, closesWhen: behavior.closesWhen, hangupWhen: behavior.hangupWhen,
      distraction: pickOne(r, job.distractions), questions, secrets,
    },
    coach: { diagnosis, notes },
  };
}

function diagnose(x: {
  netMonthly: number; spouseIncome: number; size: number; total: number;
  assets: CustomerProfile['assets']; housing: { marketValue: number; mortgage: number; deposit: number; owner: string; type: HousingType };
  jobType: JobType; court: string;
}): GroundTruthLegalDiagnosis {
  const living = (DEFAULT_LIVING_COST as Record<number, number>)[Math.min(Math.max(x.size, 1), 6)] / 10000;
  const incomeWon = x.netMonthly;
  const assetSum = x.assets.reduce((s, a) => s + a.value, 0)
    + (x.housing.type === '자가' && x.housing.owner === '본인' ? Math.max(0, x.housing.marketValue - x.housing.mortgage) : 0)
    + (x.housing.type === '전세' ? Math.round(x.housing.deposit * 0.5) : 0);
  const pay = Math.max(0, incomeWon - Math.round(living));
  let suitability: GroundTruthLegalDiagnosis['suitability'] = '개인회생';
  let reason = `월 소득 ${incomeWon}만 원 - ${x.size}인 가구 생계비 약 ${Math.round(living)}만 원 = 변제 가능액 약 ${pay}만 원`;
  if (x.jobType === '무직' || x.jobType === '수급자' || pay <= 0) {
    suitability = '개인파산'; reason = `소득이 생계비보다 적어 변제 여력이 거의 없음 → 파산 검토 (${reason})`;
  } else if (assetSum >= x.total) {
    suitability = '신복위/워크아웃'; reason = `재산(약 ${assetSum.toLocaleString()}만 원)이 빚보다 많아 회생·파산이 어려울 수 있음`;
  } else if (x.total < 1500) {
    suitability = '신복위/워크아웃'; reason = `빚이 적어(약 ${x.total.toLocaleString()}만 원) 신복위 채무조정도 함께 검토`;
  }
  const months = 36;
  const totalPay = Math.max(pay * months, assetSum);
  return {
    suitability, suitabilityReason: reason,
    recognizedLivingCost: Math.round(living * 10000),
    expectedMonthlyPayment: pay * 10000,
    expectedRepaymentPeriod: months,
    totalRepaymentAmount: totalPay * 10000,
    estimatedForgivenessRate: x.total > 0 ? Math.max(0, Math.min(95, Math.round((1 - totalPay / x.total) * 100))) : 0,
    courtStayOrderDays: '법원·사건마다 다름 (사무장 확인)',
    courtCommencementMonths: '법원·사건마다 다름 (사무장 확인)',
    courtRuleNote: `관할: ${x.court}`,
    recommendedLegalHook: '정확한 금액과 가능 여부는 담당 사무장이 서류를 보고 안내드린다고 말하고 2차 상담으로 연결',
  };
}

/** 모순 검사. 문제 목록이 비어 있으면 통과 */
export function validateProfile(p: CustomerProfile): string[] {
  const e: string[] = [];
  const all = `${p.cause.story} ${p.housing.text} ${p.conversation.secrets.join(' ')}`;
  if (p.identity.gender === 'male' && /남편/.test(all)) e.push('남성인데 남편 언급');
  if (p.identity.gender === 'female' && /아내|와이프/.test(all)) e.push('여성인데 아내 언급');
  if (p.household.marital === '미혼' && /(배우자|남편|아내)/.test(all) && p.housing.owner !== '배우자') e.push('미혼인데 배우자 언급');
  if (p.housing.owner === '배우자' && p.household.marital !== '기혼') e.push('배우자 명의인데 기혼 아님');
  if (p.work.type === '수급자' && p.housing.type === '자가') e.push('수급자인데 자가');
  if (p.household.children.some((c) => p.identity.age - c < 18)) e.push('자녀 나이 이상');
  if (p.debts.length < 2) e.push('채권사 너무 적음');
  return e;
}

export function generateCustomerProfile(seed?: number): CustomerProfile {
  let s = seed ?? Math.floor(Math.random() * 2 ** 31);
  for (let i = 0; i < 20; i++) {
    const p = buildOnce(s);
    if (validateProfile(p).length === 0) return p;
    s = (s * 1103515245 + 12345) & 0x7fffffff;
  }
  return buildOnce(s);
}

// ---------------------------------------------------------------------------
// 표시용 문장
// ---------------------------------------------------------------------------
export function debtLines(p: CustomerProfile): string[] {
  return p.debts.map((d) => {
    const parts = [`${d.creditor} ${won(d.principal)}`];
    if (d.monthlyPayment) parts.push(`월 ${d.monthlyPayment}만 원`);
    parts.push(d.overdueDays > 0 ? `연체 ${d.overdueDays}일` : '연체 없음');
    if (d.openedMonthsAgo <= 6) parts.push(`${d.openedMonthsAgo}개월 전 대출`);
    if (d.isGuarantee) parts.push('보증');
    return parts.join(', ');
  });
}
export const totalDebt = (p: CustomerProfile) => p.debts.reduce((s, d) => s + d.principal, 0);
function familyText(p: CustomerProfile): string {
  const h = p.household;
  const kids = h.children.length ? `자녀 ${h.children.length}명(${h.children.map((c) => `${c}살`).join(', ')})` : '자녀 없음';
  const sp = h.marital === '기혼' ? `배우자${h.spouseIncome ? `(월 ${h.spouseIncome}만 원 벌이)` : '(소득 없음)'}` : h.marital;
  return `${sp}, ${kids}${h.supportedParents ? ', 부모님 1분 부양' : ''} — 가구원 ${h.size}명`;
}

// ---------------------------------------------------------------------------
// 실시간 음성용 지시문 (고객이 아는 것만)
// ---------------------------------------------------------------------------
export function buildRealtimeInstructions(p: CustomerProfile, vocabulary: string[] = []): string {
  const c = p.conversation;
  const assets = p.assets.length ? p.assets.map((a) => `${a.kind} 약 ${won(a.value)}${a.note ? `(${a.note})` : ''}`).join(', ') : '따로 없음';
  return `RESPOND IN KOREAN. YOU MUST RESPOND UNMISTAKABLY IN KOREAN.

# 역할
당신은 실제 한국 사람 "${p.identity.name}"(${p.identity.age}세, ${p.identity.gender === 'female' ? '여성' : '남성'}, ${p.identity.region})입니다. 모르는 번호로 걸려 온 전화를 받았습니다. 건 사람은 개인회생·파산 상담 회사의 상담원이고, 당신은 상담을 받는 고객입니다. 상담원·AI 역할은 절대 하지 않습니다.

# 가장 중요한 규칙
- 상담원이 방금 한 말을 듣고 그 말에 맞게 반응합니다. 질문을 받으면 그 질문에 답합니다(아래 공개 순서에 맞는 만큼).
- 이미 들은 걸 다시 묻지 않고, 같은 말을 되풀이하지 않습니다.
- 아래 "내 사실"에 없는 건 지어내지 말고 "그건 잘 모르겠어요", "찾아봐야 알아요"라고 합니다.
- 숫자는 사실과 다르게 말하지 않습니다. 대략 말할 때도 사실에 가까운 값으로 말합니다.
- 소리 낼 말만 합니다. 괄호 지문·대괄호 태그·이모지·설명문은 말하지 않습니다.
- 법률 설명이나 해결책을 고객이 먼저 말하지 않습니다. 궁금하면 물어봅니다.
- 상담원 말이 중간에 끊긴 것 같으면 "네?" 하고 짧게 되묻습니다. 한동안 조용하면 "여보세요?" 합니다.

# 말하는 법
- 말투: ${c.register}
- 길이: ${c.length}. 실제 전화처럼 "네", "아…", "음…" 같은 맞장구를 씁니다.
- 지금 상황: ${c.distraction}
- 처음 받는 말: "${c.opening}"

# 성격
- 시작 감정: ${c.startEmotion}
- 마음이 열리는 때: ${c.opensWhen.join(' / ')}
- 마음이 닫히는 때: ${c.closesWhen.join(' / ')}
- 끊는 때: ${c.hangupWhen}
- 상담원이 "무조건 된다", "전액 없어진다"처럼 단정하면 오히려 의심합니다.
- 속마음(먼저 말하지 않음): ${p.motive.hiddenWorry}

# 내 사실
- 직업: ${p.work.title} (${p.work.type}, ${p.work.hours}), 월 실수령 약 ${p.work.netMonthly}만 원, 소득 증빙: ${p.work.proof}
- 가족: ${familyText(p)}
- 집: ${p.housing.text}
- 그 밖의 재산: ${assets}
- 빚 총액: 약 ${won(totalDebt(p))}
${debtLines(p).map((l) => `  - ${l}`).join('\n')}
- 독촉 전화: ${p.collection.calls}, 압류: ${p.collection.garnishment}${p.collection.lawsuit ? ', 지급명령·소송 서류 받음' : ''}
- 빚이 생긴 이유: ${p.cause.story}
- 과거 채무조정: ${p.history.pastProcedure}, 다른 업체 상담: ${p.history.otherFirms ? '한 군데 들어 봄' : '없음'}
- 가족이 빚을 아는지: ${p.history.familyKnows}${p.history.familyOpposes ? ' (배우자가 회생을 반대함)' : ''}
- 잘 아는 것: ${p.knowledge.exact.join(', ')}
- 대략만 아는 것: ${p.knowledge.rough.join(', ')}
- 모르는 것: ${p.knowledge.unknown.join(', ')}
- 잘못 알고 있는 것(기회가 되면 말함): ${p.knowledge.misconceptions.join(' / ')}

# 공개 순서 (믿음이 생기는 만큼)
1. 상담원이 소속과 연락 이유를 밝히기 전: 사정은 말하지 않고 누구인지 확인합니다.
2. 납득되면: 직업·대략 소득·가족을 물어보는 대로 답합니다.
3. 공감해 주거나 걱정에 답해 주면: 빚 총액은 대략, 연체 여부, 집 형태를 말합니다.
4. 항목을 콕 집어 물으면: 채권사별 금액, 월 상환액, 압류, 재산, 과거 이력을 그 항목만 답합니다.
${c.secrets.length ? `5. 비밀(상담원이 직접 물을 때만 머뭇거리며 인정): ${c.secrets.join(' / ')}` : ''}

# 기회가 되면 물어볼 것 (순서대로, 한 번에 하나)
${c.questions.map((q) => `- "${q}"`).join('\n')}${vocabulary.length ? `\n\n# 상담원이 자주 쓰는 말 (이렇게 들리면 이 단어로 알아들음)\n- ${vocabulary.join(', ')}\n- 이 단어들의 뜻을 고객이 먼저 설명하지는 않습니다. 모르면 "그게 뭐예요?" 하고 묻습니다.` : ''}`;
}

/** 기존 화면·평가(evaluateTrainingCall, 리포트)와 맞추기 위한 TrainingPersona 변환 */
export function profileToPersona(p: CustomerProfile): TrainingPersona {
  const b = p.conversation.behavior;
  const label: Record<string, string> = { cold_skeptic: '의심형', rapid_inquirer: '질문형', despairing: '체념형', bottom_liner: '재촉형', storyteller: '하소연형', gentle: '협조형' };
  const debts = debtLines(p).join(' / ');
  return {
    id: `v3_${p.seed}`,
    level: b === 'cold_skeptic' || b === 'bottom_liner' ? 4 : 3,
    badge: `${label[b] || b} · ${p.identity.ageBand}대`,
    customerName: p.identity.name,
    age: p.identity.age,
    gender: p.identity.gender,
    phone: `010-${String(1000 + (p.seed % 9000)).padStart(4, '0')}-${String(1000 + ((p.seed >> 7) % 9000)).padStart(4, '0')}`,
    job: p.work.title,
    salary: `월 실수령 약 ${p.work.netMonthly}만 원 (${p.work.proof})`,
    debtSummary: `총 ${won(totalDebt(p))}: ${debts}`,
    housing: p.housing.text,
    difficulty: b === 'cold_skeptic' ? '최고급' : b === 'rapid_inquirer' || b === 'bottom_liner' ? '상급' : '실전',
    title: `${p.identity.region} ${p.work.title} (${label[b] || b})`,
    scenarioDescription: `${p.cause.title}. ${familyText(p)}.`,
    trainingGoal: `7대 문진으로 [${p.coach.diagnosis.suitability}] 판단 근거(소득·가족·주거·채무·연체·재산·이력)를 빠짐없이 확인하고 사무장 상담으로 연결하기`,
    speechOptions: { gender: p.identity.gender },
    personaPrompt: buildRealtimeInstructions(p),
    initialMessage: p.conversation.opening,
    groundTruth: p.coach.diagnosis,
    behaviorType: b,
    outboundChannelType: 'cold_db',
    objectionFocus: p.conversation.questions[0],
  } as TrainingPersona;
}

/** 통화 뒤 공개할 정답표 (상담원 화면용) */
export function factSheet(p: CustomerProfile): Array<{ label: string; value: string }> {
  return [
    { label: '직업·소득', value: `${p.work.title}, 월 ${p.work.netMonthly}만 원 (${p.work.proof})` },
    { label: '가족', value: familyText(p) },
    { label: '집', value: p.housing.text },
    { label: '재산', value: p.assets.map((a) => `${a.kind} ${won(a.value)}`).join(', ') || '없음' },
    { label: '빚', value: `총 ${won(totalDebt(p))} · ${p.debts.length}곳` },
    ...debtLines(p).map((l, i) => ({ label: `  ${i + 1}`, value: l })),
    { label: '독촉·압류', value: `${p.collection.calls} / 압류 ${p.collection.garnishment}${p.collection.lawsuit ? ' / 소송' : ''}` },
    { label: '빚 이유', value: p.cause.title },
    { label: '과거 이력', value: p.history.pastProcedure },
    { label: '가족이 아는지', value: p.history.familyKnows },
    { label: '비밀', value: p.conversation.secrets.join(' / ') || '없음' },
    { label: '예상 판단', value: `${p.coach.diagnosis.suitability} — ${p.coach.diagnosis.suitabilityReason}` },
    ...p.coach.notes.map((n) => ({ label: '참고', value: n })),
  ];
}

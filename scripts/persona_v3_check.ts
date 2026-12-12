/**
 * 페르소나 v3 생성기 점검 (2026-12-12 [KIRO])
 * 실행: npx tsx scripts/persona_v3_check.ts
 * 3,000명을 만들어 모순·분포·지시문 길이를 확인한다.
 */
import { generateCustomerProfile, validateProfile, buildRealtimeInstructions, totalDebt, profileToPersona } from '../services/customerProfileEngine';

const N = 3000;
const bands: Record<string, number> = {};
const beh: Record<string, number> = {};
const causes: Record<string, number> = {};
const suit: Record<string, number> = {};
let bad = 0; let maxLen = 0; let sumLen = 0;
const problems: string[] = [];
for (let i = 0; i < N; i++) {
  const p = generateCustomerProfile(i * 7919 + 13);
  const e = validateProfile(p);
  if (e.length) { bad++; if (problems.length < 5) problems.push(`${p.seed}: ${e.join(', ')}`); }
  bands[p.identity.ageBand] = (bands[p.identity.ageBand] || 0) + 1;
  beh[p.conversation.behavior] = (beh[p.conversation.behavior] || 0) + 1;
  causes[p.cause.id] = (causes[p.cause.id] || 0) + 1;
  suit[p.coach.diagnosis.suitability] = (suit[p.coach.diagnosis.suitability] || 0) + 1;
  const len = buildRealtimeInstructions(p).length; maxLen = Math.max(maxLen, len); sumLen += len;
  if (totalDebt(p) <= 0) { bad++; problems.push(`${p.seed}: 빚 0`); }
  const per = profileToPersona(p);
  if (!per.customerName || !per.initialMessage) { bad++; problems.push(`${p.seed}: persona 비어 있음`); }
}
const pct = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort().map(([k, v]) => [k, `${Math.round((v / N) * 1000) / 10}%`]));
console.log('모순:', bad, problems);
console.log('나이대:', pct(bands));
console.log('성향:', pct(beh));
console.log('사연:', pct(causes));
console.log('예상 판단:', pct(suit));
console.log('지시문 길이 평균/최대:', Math.round(sumLen / N), maxLen);
console.log('\n--- 예시 ---\n' + buildRealtimeInstructions(generateCustomerProfile(42)));
if (bad) process.exitCode = 1;

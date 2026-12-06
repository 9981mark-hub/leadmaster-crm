/**
 * Supabase Edge Function: Telegram Webhook Handler
 * 
 * Receives Telegram Bot messages via webhook, parses them,
 * classifies feedback using Gemini AI, matches to CRM cases,
 * and stores results in telegram_feedbacks table.
 * 
 * Deploy: supabase functions deploy telegram-webhook --no-verify-jwt --project-ref cenksfblktflfurxjmtv
 * Set secrets: supabase secrets set TELEGRAM_BOT_TOKEN=xxx GEMINI_API_KEY=xxx
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';

const TELEGRAM_BOT_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN')!;
const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY')!;
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const TELEGRAM_WEBHOOK_SECRET = Deno.env.get('TELEGRAM_WEBHOOK_SECRET') || '';

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// ============================================
// 0. 회사(멀티테넌트) 구분 — 2026-11-01
// 웹훅 주소: .../telegram-webhook?org=<회사ID>
//   - org 없음 또는 본사 ID → 본사 봇(환경변수 TELEGRAM_BOT_TOKEN / TELEGRAM_WEBHOOK_SECRET)
//   - 그 외 → org_telegram_bots 테이블의 회사 봇 (비밀값 검증 필수)
// 모든 리드 검색·반영·저장은 이 회사의 데이터 안에서만 한다 (service_role이라 RLS가 안 막아주므로 코드에서 반드시 거른다)
// ============================================
const HQ_ORG_ID = '00000000-0000-0000-0000-000000000001';
const HQ_DEFAULT_OWN_SENDERS = ['markjin', '마크진'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface OrgContext {
  orgId: string;
  botToken: string;
  webhookSecret: string;
  ownSenders: string[];
}

async function resolveOrgContext(url: URL): Promise<OrgContext | null> {
  const orgParam = (url.searchParams.get('org') || '').trim();
  if (!orgParam || orgParam === HQ_ORG_ID) {
    const { data } = await supabase.from('org_telegram_bots').select('own_sender_names').eq('org_id', HQ_ORG_ID).maybeSingle();
    const custom = (data?.own_sender_names || []).filter(Boolean);
    return {
      orgId: HQ_ORG_ID,
      botToken: TELEGRAM_BOT_TOKEN,
      webhookSecret: TELEGRAM_WEBHOOK_SECRET,
      ownSenders: custom.length > 0 ? custom : HQ_DEFAULT_OWN_SENDERS,
    };
  }
  if (!UUID_RE.test(orgParam)) return null;
  const { data } = await supabase
    .from('org_telegram_bots')
    .select('org_id, bot_token, webhook_secret, own_sender_names')
    .eq('org_id', orgParam)
    .maybeSingle();
  if (!data) return null;
  return {
    orgId: data.org_id,
    botToken: data.bot_token,
    webhookSecret: data.webhook_secret,
    ownSenders: data.own_sender_names || [],
  };
}

const normalizeName = (s: string) => (s || '').toLowerCase().replace(/\s+/g, '');
function isOwnSender(senderName: string, ownSenders: string[]): boolean {
  const n = normalizeName(senderName);
  if (!n) return false;
  return ownSenders.some(o => {
    const t = normalizeName(o);
    return !!t && t.length >= 2 && (n === t || (t.length >= 3 && n.includes(t)));
  });
}

// ============================================
// 1. Telegram Message Parser
// ============================================

interface ParsedMessage {
  messageId: number;
  replyToMessageId?: number;
  senderName: string;
  text: string;
  timestamp: string;
  chatId: string;
  chatTitle: string;
}

// ============================================
// 1-1. 방 목록 기록 (설정 화면에서 거래처에 방을 고를 수 있게) — 실패해도 피드백 처리는 계속
// ============================================
async function recordChat(orgId: string, chat: any, fields: Record<string, unknown> = {}): Promise<void> {
  if (!chat?.id) return;
  try {
    await supabase.from('org_telegram_chats').upsert({
      org_id: orgId,
      chat_id: String(chat.id),
      title: chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ') || null,
      chat_type: chat.type || null,
      updated_at: new Date().toISOString(),
      ...fields,
    }, { onConflict: 'org_id,chat_id' });
  } catch (err) {
    console.error('[TG-Webhook] recordChat failed:', err);
  }
}

// ============================================
// 1-2. 답장 연결: 우리 봇이 보낸 전달 메시지(case_deliveries) 또는 이미 연결된 피드백에 단 답장이면 그 리드로 바로 연결
// ============================================
async function findCaseByReply(orgId: string, chatId: string, replyTo?: number): Promise<{ caseId: string; customerName: string | null; via: string } | null> {
  if (!replyTo || !chatId) return null;
  try {
    const { data: d } = await supabase.from('case_deliveries')
      .select('case_id').eq('org_id', orgId).eq('chat_id', chatId).eq('message_id', replyTo).maybeSingle();
    let caseId: string | null = d?.case_id || null;
    let via = 'delivery';
    if (!caseId) {
      const { data: f } = await supabase.from('telegram_feedbacks')
        .select('matched_case_id').eq('org_id', orgId).eq('chat_id', chatId).eq('message_id', replyTo)
        .not('matched_case_id', 'is', null).maybeSingle();
      caseId = f?.matched_case_id || null;
      via = 'reply_chain';
    }
    if (!caseId) return null;
    const { data: c } = await supabase.from('cases').select('case_id, customer_name')
      .eq('org_id', orgId).eq('case_id', caseId).maybeSingle();
    if (!c) return null;
    return { caseId: c.case_id, customerName: c.customer_name || null, via };
  } catch (err) {
    console.error('[TG-Webhook] findCaseByReply failed:', err);
    return null;
  }
}

function parseTelegramUpdate(update: any): ParsedMessage | null {
  const msg = update.message || update.edited_message;
  const text = msg?.text || msg?.caption;
  if (!msg || !text) return null;

  const sender = msg.from;
  const senderName = [sender?.first_name, sender?.last_name].filter(Boolean).join(' ');
  const chat = msg.chat;

  return {
    messageId: msg.message_id,
    replyToMessageId: msg.reply_to_message?.message_id,
    senderName,
    text,
    timestamp: new Date(msg.date * 1000).toISOString(),
    chatId: String(chat?.id || ''),
    chatTitle: chat?.title || senderName || '',
  };
}

// ============================================
// 2. Gemini AI Feedback Classifier & Extractor
// ============================================

const CLASSIFICATION_PROMPT = `당신은 법률 사무소 CRM 시스템의 피드백 분류 AI입니다.
텔레그램 그룹에서 사무장/직원이 보낸 아래 메시지를 분석하여 고객의 이름과 피드백 내용을 JSON으로 출력하세요.

중요: 담당자들이 고객 피드백을 보낼 때 여러 형태를 사용합니다. 메시지 첫 부분의 한글 이름(2~4글자)을 고객명(customerName)으로 추출하세요.

추출 우선순위:
1. "고객이름 // 내용" 또는 "고객이름/내용" (슬래시 구분)
   예: "홍선우 // 채권사목록 전달..." → "홍선우"
   예: "이희수// 아느곳에..." → "이희수"
2. "고객이름\n내용" (줄바꿈 구분 — 첫 줄이 한글 2~4자 이름만)
   예: "김우인\n5/19일 오후2시 출장예정이였으나..." → "김우인"
   예: "박영국\n신용카드 1년반정도 못쓰는..." → "박영국"
3. "고객이름님 내용" (이름 뒤 '님' + 바로 내용)
   예: "김경희님 몸이 너무 아파서..." → "김경희"
4. "고객이름+내용" (이름 뒤 띄어쓰기 없이 바로 피드백)
   예: "박현승등기부등본 발급해보니..." → "박현승"
   예: "손승완바쁘시다하셔서..." → "손승완"

단, "* 담당자 :" 로 시작하는 접수서(앞지)는 "고객이름" 필드에서 이름을 추출하세요.
고객명이 안 보이거나 단순 인사말이면 null.

피드백 유형 목록 (정확히 하나만 선택):
- 부재: 전화 안 받음, 부재
- 지속부재: 계속/지속 부재
- 진행불가: 자격 미달로 진행 불가 (청산가치 과다, 부동의 우려, 재산 > 채무, 단기미도래, 대부 과다 등). "진행불가", "진행 불가", "진행이 불가" 키워드가 포함되면 반드시 이 유형을 선택하고 suggestedStatus를 "진행불가"로 설정
- 고객거부: 고민 중, 생각해보겠다
- 통화예약: 특정 시간에 전화해달라
- 출장예약: 특정 날짜 출장/미팅 예약
- 방문예약: 내방 상담, 사무실 방문 예약
- 상담완료: 상담 마침
- 계약완료: 계약, 수임, 입금 완료
- 명함발송: 명함 발송
- 재통화요청: 전화해달라 (시간 미지정)
- 미팅취소: 미팅/출장을 취소함
- 출장방문취소: 출장 또는 방문 예약 취소
- 진행거부: 고객이 비용/실익 문제로 진행 안 하겠다
- 타사무소선택: 다른 곳에서 진행하기로 함
- 계약취소시도: 이미 계약했는데 취소하려 함
- 비용부담거절: 수임료/비용 부담으로 거절
- 자산포기불가: 차량/부동산 포기 못해서 불가
- 안부인사: 아침 인사, 저녁 인사, 주말 안부, 월초 인사, "오늘도 화이팅", "힘내세요" 등 서로 격려하고 주고받는 안부성 인사말 (특정 고객의 피드백이 아님)
- 마감인사: "퇴근합니다", "오늘 업무 마감합니다", "오늘도 수고 많으셨습니다" 등 퇴근 또는 하루/한 달의 업무 마감을 전하는 메시지 (특정 고객의 피드백이 아님)
- 일반대화: 고객 피드백이 아닌 일반적인 공지사항, 회의 진행 알림, 질문, 단순 소통 및 회사 업무 전반적인 대화 (특정 고객의 피드백이 아님)
- 일반메모: 위에 해당 안 되는 일반 고객 피드백
- 비피드백: 인사, 공지, 질문 등 피드백 아닌 메시지

응답 형식 (JSON만, 마크다운 없이):
{
  "customerName": "박현승",
  "feedbackType": "부재",
  "suggestedStatus": "부재",
  "suggestedStatusLevel": "2차",
  "suggestedDropOffReason": null,
  "suggestedMemo": "부재입니다. 재전해보겠습니다.",
  "reminder": null,
  "contract": null,
  "confidence": 0.95
}

suggestedStatusLevel 규칙:
- 대부분의 사무장 피드백 → "2차" (1차 상태 '사무장 접수' 유지)
- 최종 결과(계약완료, 진행불가, 고객취소) → "1차"
- 상태 변경 없는 메모 → null

reminder 형식 (있을 경우):
{ "type": "통화|출장미팅|방문미팅", "datetime": "YYYY-MM-DD HH:mm" }

contract 형식 (있을 경우):
{ "fee": 440, "deposits": [{ "date": "2026-04-17", "amount": 30 }] }`;

// AI 모델 우선순위 (최신 → 레거시 fallback)
const GEMINI_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
];

async function callGeminiWithFallback(prompt: string): Promise<string> {
  for (const model of GEMINI_MODELS) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Referer': 'https://9981mark-hub.github.io/'
          },
          body: JSON.stringify({
            contents: [
              { role: 'user', parts: [{ text: prompt }] }
            ],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 500,
              responseMimeType: 'application/json',
            },
          }),
        }
      );

      const result = await response.json();
      
      // 상세 에러 로깅
      if (!response.ok) {
        console.error(`[TG-Webhook] ${model} HTTP ${response.status}:`, JSON.stringify(result));
        continue;
      }

      const text = result.candidates?.[0]?.content?.parts?.[0]?.text;
      if (text) {
        console.log(`[TG-Webhook] AI success with model: ${model}`);
        return text;
      }
      
      // 빈 응답 상세 로깅
      const blockReason = result.candidates?.[0]?.finishReason || result.promptFeedback?.blockReason;
      console.warn(`[TG-Webhook] Empty response from ${model}, reason: ${blockReason}, full: ${JSON.stringify(result).substring(0, 500)}`);
    } catch (err) {
      console.warn(`[TG-Webhook] ${model} failed:`, err);
    }
  }
  throw new Error('All Gemini models returned empty responses');
}

/**
 * 정규식 기반 고객 이름 추출 (AI 실패 시 fallback)
 * "홍선우 // 내용..." 또는 "이형관// 부재입니다" 패턴에서 이름 추출
 */
function extractCustomerNameByRegex(text: string): string | null {
  const trimmed = text.trim();
  
  // 패턴 1: "이름 // 내용" 또는 "이름// 내용"
  const slashMatch = trimmed.match(/^([가-힣]{2,4})\s*\/\//);
  if (slashMatch) return slashMatch[1];
  
  // 패턴 2: "이름 / 내용" (단일 슬래시)
  const singleSlash = trimmed.match(/^([가-힣]{2,4})\s*\/\s/);
  if (singleSlash) return singleSlash[1];

  // 패턴 3: "이름\n내용" (줄바꿈 구분 — 첫 줄이 한글 이름 2~4자만)
  const newlineMatch = trimmed.match(/^([가-힣]{2,4})(?:님)?\s*\n/);
  if (newlineMatch) return newlineMatch[1];

  // 패턴 4: "이름님 내용" 또는 "이름+동사" (이름 뒤 바로 피드백)
  // 접수서("* 담당자 :")는 제외
  if (!trimmed.startsWith('*')) {
    const inlineMatch = trimmed.match(
      /^([가-힣]{2,4})(?:님)?\s*(?:몸이|수임료|비용|등기|체납|현재|바쁘|문자|집|부재|전화|진행|출장|상담|비대면|계약|내방|미팅|채권|신용|오전|오후|내일|금요|월요|화요|수요|목요|토요|일요|혹시|신복|새출발|신용회복|아들|어머니|아버지|배우자|남편|아내|\d)/
    );
    if (inlineMatch) return inlineMatch[1];
  }

  return null;
}

/**
 * ISO 타임스탬프를 한국 표준시(KST, UTC+9) 시간으로 변환하여 시간과 요일을 반환
 */
function getKstHourAndDay(isoString: string): { hour: number; dayOfWeek: number } {
  const date = new Date(isoString);
  const kstOffset = 9 * 60 * 60 * 1000;
  const kstDate = new Date(date.getTime() + kstOffset);
  return {
    hour: kstDate.getUTCHours(),
    dayOfWeek: kstDate.getUTCDay(), // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
  };
}

/**
 * 로컬 정규식 및 KST 시간대 기반 선검증 heuristic 분류기
 * 명백한 인사/마감 메시지는 Gemini API 호출 없이 즉시 판별하여 비용 절감 및 응답 속도 최적화
 */
function heuristicClassify(text: string, timestamp: string): string | null {
  const trimmed = text.trim();
  
  // 1. 고객명 구분 기호가 있는 패턴(예: "홍길동 // 부재")은 실제 피드백이므로 Heuristic 검사 제외
  const hasNamePattern = /^[가-힣]{2,4}\s*\/\//.test(trimmed) 
    || /^[가-힣]{2,4}(?:님)?\s*\n/.test(trimmed)
    || /^[가-힣]{2,4}\s*\/\s/.test(trimmed);
  if (hasNamePattern) return null;
  
  // 2. EOD 및 마감인사 키워드 검증
  const isClosingKeywords = /퇴근(합|합니|예정|하겠)|마감(합|합니|하겠)|오늘도\s*수고|수고\s*많으셨|고생\s*많으셨|수고하셨습|고생하셨습|오늘도\s*고생|즐거운\s*저녁|퇴근하겠습/.test(trimmed);
  if (isClosingKeywords) {
    return '마감인사';
  }

  // 3. 아침/주말/응원 안부인사 키워드 검증
  const isGreetingKeywords = /좋은\s*아침|좋은아침|굿모닝|즐거운\s*주말|행복한\s*주말|주말\s*잘|힘내(세요|자|시죠)|파이팅|화이팅|반갑(습|습니)|인사(드|드립)|새롭게\s*시작|시작하는\s*[가-힣]+|한\s*달\s*시작|한달\s*시작/.test(trimmed);
  if (isGreetingKeywords) {
    return '안부인사';
  }

  // 4. 특정 시간대(KST) Fallback 검증 (고객 이름이 없을 때만 적용)
  const { hour } = getKstHourAndDay(timestamp);
  
  // 아침 인사대 (오전 8시 ~ 10시 KST)
  if (hour >= 8 && hour < 10) {
    if (/^[가-힣\s!~^.]{2,45}$/.test(trimmed) && (trimmed.includes('!') || trimmed.includes('~') || trimmed.includes('^') || trimmed.includes('인사') || trimmed.includes('아침') || trimmed.includes('하루') || trimmed.includes('시작'))) {
      return '안부인사';
    }
  }

  // 퇴근/저녁 인사대 (오후 6시 ~ 8시 KST)
  if (hour >= 18 && hour < 20) {
    if (/^[가-힣\s!~^.]{2,45}$/.test(trimmed) && (trimmed.includes('!') || trimmed.includes('~') || trimmed.includes('^') || trimmed.includes('수고') || trimmed.includes('퇴근') || trimmed.includes('고생') || trimmed.includes('마감') || trimmed.includes('저녁'))) {
      return '마감인사';
    }
  }

  return null;
}

async function classifyWithGemini(
  senderName: string,
  feedbackText: string
): Promise<any> {
  const userMessage = `발신자: ${senderName}\n메시지 원본: "${feedbackText}"`;

  try {
    const text = await callGeminiWithFallback(CLASSIFICATION_PROMPT + '\n\n' + userMessage);
    return JSON.parse(text);
  } catch (err) {
    console.error('[TG-Webhook] Gemini classification error:', err);
    
    // AI 실패 시 정규식으로 고객 이름 추출 시도
    const regexName = extractCustomerNameByRegex(feedbackText);
    console.log(`[TG-Webhook] Regex fallback name extraction: "${regexName}"`);
    
    // "이름 // 내용" 패턴이면 키워드 기반 자동 판별
    let feedbackType = '일반메모';
    let suggestedStatus: string | null = null;
    
    if (/진행\s*불가|진행이?\s*불가|부동의\s*우려/.test(feedbackText)) {
      feedbackType = '진행불가';
      suggestedStatus = '진행불가';
    } else if (feedbackText.includes('부재')) {
      feedbackType = '부재';
      suggestedStatus = '부재';
    }
    
    return {
      customerName: regexName,
      feedbackType,
      suggestedStatus,
      suggestedStatusLevel: suggestedStatus ? '2차' : null,
      suggestedDropOffReason: null,
      suggestedMemo: feedbackText,
      reminder: null,
      contract: null,
      confidence: regexName ? 0.5 : 0,
      _aiError: true,
    };
  }
}

// ============================================
// 4. Customer Matching Engine
// ============================================

async function getMappedPartnerId(chatId: string, orgId: string): Promise<string | null> {
  try {
    const { data } = await supabase.from('settings').select('value').eq('org_id', orgId).eq('key', 'partners').maybeSingle();
    if (data && Array.isArray(data.value)) {
      const partner = data.value.find((p: any) => p.telegramChatId === chatId);
      if (partner) return partner.partnerId;
    }
  } catch (err) {
    console.error('[TG-Webhook] Failed to fetch partners settings:', err);
  }
  return null;
}

async function matchCustomerToCase(customerName: string, partnerId: string | null | undefined, orgId: string): Promise<{ matchedCaseId: string | null; candidates: any[] }> {
  if (!customerName) return { matchedCaseId: null, candidates: [] };

  // Strategy 1: Exact name match on active cases
  let queryExact = supabase
    .from('cases')
    .select('case_id, customer_name, status, created_at')
    .eq('org_id', orgId)
    .eq('customer_name', customerName)
    .in('status', ['사무장 접수', '상담중', '재통화 예정', '계약 완료', '1차 입금완료', '2차 입금완료']);
    
  if (partnerId) {
    queryExact = queryExact.eq('partner_id', partnerId);
  }
  
  const { data: exactMatches } = await queryExact.order('created_at', { ascending: false });

  if (exactMatches && exactMatches.length === 1) {
    return { matchedCaseId: exactMatches[0].case_id, candidates: exactMatches };
  }
  if (exactMatches && exactMatches.length > 1) {
    return { matchedCaseId: null, candidates: exactMatches };
  }

  // Strategy 2: Fuzzy match (contains)
  let queryFuzzy = supabase
    .from('cases')
    .select('case_id, customer_name, status, created_at')
    .eq('org_id', orgId)
    .ilike('customer_name', `%${customerName}%`)
    .in('status', ['사무장 접수', '상담중', '재통화 예정']);
    
  if (partnerId) {
    queryFuzzy = queryFuzzy.eq('partner_id', partnerId);
  }
  
  const { data: fuzzyMatches } = await queryFuzzy.order('created_at', { ascending: false });

  if (fuzzyMatches && fuzzyMatches.length === 1) {
    return { matchedCaseId: fuzzyMatches[0].case_id, candidates: fuzzyMatches };
  }
  if (fuzzyMatches && fuzzyMatches.length > 1) {
    return { matchedCaseId: null, candidates: fuzzyMatches };
  }

  // Strategy 3: Global Exact match (any status)
  let queryGlobal = supabase
    .from('cases')
    .select('case_id, customer_name, status, created_at')
    .eq('org_id', orgId)
    .eq('customer_name', customerName);
    
  if (partnerId) {
    queryGlobal = queryGlobal.eq('partner_id', partnerId);
  }
  
  const { data: globalMatches } = await queryGlobal.order('created_at', { ascending: false });

  if (globalMatches && globalMatches.length === 1) {
    return { matchedCaseId: globalMatches[0].case_id, candidates: globalMatches };
  }
  if (globalMatches && globalMatches.length > 1) {
    return { matchedCaseId: null, candidates: globalMatches };
  }

  return { matchedCaseId: null, candidates: [] };
}

// ============================================
// 5. Hybrid Auto-Apply Logic
// ============================================

const AUTO_APPLY_TYPES = new Set([
  '부재', '지속부재', '명함발송', '재통화요청', '통화예약', '일반메모', '비피드백', '진행불가', '안부인사', '마감인사', '일반대화',
  '출장예약', '방문예약', '내방예약', '미팅예약', '미팅', '상담예약', '서류안내', '비용부담거절'
]);

const URGENCY_MAP: Record<string, string> = {
  '계약취소시도': 'critical',
  '미팅취소': 'high',
  '출장방문취소': 'high',
  '타사무소선택': 'high',
  '진행불가': 'normal',
  '진행거부': 'normal',
  '비용부담거절': 'normal',
  '자산포기불가': 'normal',
  '고객거부': 'info',
};

function extractScheduleFromText(text: string, referenceDate: Date = new Date()): { datetimeIso: string; type: string } | null {
  const isScheduleKeyword = /출장|내방|방문|통화예약|재통화하기로|만나기|면담|미팅|상담예약|약속/.test(text);
  if (!isScheduleKeyword) return null;

  let scheduleType = '미팅';
  if (/내방/.test(text)) scheduleType = '내방';
  else if (/출장/.test(text)) scheduleType = '출장';
  else if (/방문/.test(text)) scheduleType = '방문';
  else if (/미팅/.test(text)) scheduleType = '미팅';
  else if (/통화예약|통화요청|재통화/.test(text)) scheduleType = '통화예약';

  // KST (UTC+9) 기준 날짜 계산 — 새벽 0~9시 사이 오늘/내일 오차 방지
  const kstRef = new Date(referenceDate.getTime() + 9 * 3600_000);
  const currentYear = kstRef.getUTCFullYear();
  let targetYear = currentYear;
  let targetMonth = kstRef.getUTCMonth() + 1;
  let targetDay = kstRef.getUTCDate();
  let hour = 14;
  let minute = 0;
  let foundDate = false;
  let foundTime = false;

  const hasToday = /(?:금일|오늘|당일)/.test(text);
  const hasTomorrow = /(?:내일|명일)/.test(text);
  const hasDayAfterTomorrow = /모레/.test(text);

  const canceledDateRegex = /(\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\/\d{1,2}|\d{1,2}\s*일)[^\n\.\,]*?(?:취소|연기|불발)/g;
  const canceledDates = new Set<string>();
  let cm: RegExpExecArray | null;
  while ((cm = canceledDateRegex.exec(text)) !== null) {
    canceledDates.add(cm[1].replace(/\s+/g, ''));
  }

  if (hasTomorrow) {
    const t = new Date(kstRef.getTime() + 86400_000);
    targetYear = t.getUTCFullYear();
    targetMonth = t.getUTCMonth() + 1;
    targetDay = t.getUTCDate();
    foundDate = true;
  } else if (hasDayAfterTomorrow) {
    const t = new Date(kstRef.getTime() + 2 * 86400_000);
    targetYear = t.getUTCFullYear();
    targetMonth = t.getUTCMonth() + 1;
    targetDay = t.getUTCDate();
    foundDate = true;
  } else if (hasToday) {
    targetMonth = kstRef.getUTCMonth() + 1;
    targetDay = kstRef.getUTCDate();
    foundDate = true;
  } else {
    const mdMatches = [...text.matchAll(/(\d{1,2})\s*월\s*(\d{1,2})\s*일|(\d{1,2})\/(\d{1,2})/g)];
    for (const m of mdMatches) {
      const raw = m[0].replace(/\s+/g, '');
      if (canceledDates.has(raw)) continue;
      targetMonth = parseInt(m[1] || m[3], 10);
      targetDay = parseInt(m[2] || m[4], 10);
      foundDate = true;
      break;
    }
    if (!foundDate) {
      const dMatches = [...text.matchAll(/(\d{1,2})\s*일/g)];
      for (const m of dMatches) {
        const raw = m[0].replace(/\s+/g, '');
        if (canceledDates.has(raw)) continue;
        targetDay = parseInt(m[1], 10);
        foundDate = true;
        break;
      }
    }
  }

  const colonMatch = text.match(/(\d{1,2}):(\d{2})/);
  if (colonMatch) {
    hour = parseInt(colonMatch[1], 10);
    minute = parseInt(colonMatch[2], 10);
    foundTime = true;
  } else {
    const korTimeMatch = text.match(/(오전|오후|낮|저녁|아침|밤)?\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분|\s*반)?/);
    if (korTimeMatch) {
      const ampm = korTimeMatch[1];
      let h = parseInt(korTimeMatch[2], 10);
      let m = 0;
      if (korTimeMatch[0].includes('반')) {
        m = 30;
      } else if (korTimeMatch[3]) {
        m = parseInt(korTimeMatch[3], 10);
      }
      if (ampm === '오후' || ampm === '저녁' || ampm === '밤') {
        if (h < 12) h += 12;
      } else if (ampm === '오전' || ampm === '아침') {
        if (h === 12) h = 0;
      } else {
        if (h >= 1 && h <= 6) h += 12;
      }
      hour = isNaN(h) ? 14 : h;
      minute = isNaN(m) ? 0 : m;
      foundTime = true;
    }
  }

  if (!foundDate && !foundTime) return null;

  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${targetYear}-${pad(targetMonth)}-${pad(targetDay)}`;
  const timeStr = `${pad(hour)}:${pad(minute)}`;
  return {
    datetimeIso: `${dateStr} ${timeStr}`,
    type: scheduleType,
  };
}

async function autoApplyFeedback(
  caseId: string,
  classification: any,
  senderName: string,
  originalText: string,
  orgId: string,
  orgRule?: any
): Promise<void> {
  const { feedbackType, suggestedStatus, suggestedMemo } = classification;
  const memoPrefix = `[TG-자동] ${senderName}:`;
  const memoContent = suggestedMemo || originalText;

  // Fetch current case (같은 회사 리드만)
  const { data: caseData } = await supabase
    .from('cases')
    .select('*')
    .eq('org_id', orgId)
    .eq('case_id', caseId)
    .maybeSingle();

  if (!caseData) return;

  const getArray = (val: any) => Array.isArray(val) ? val : (typeof val === 'string' ? JSON.parse(val) : []);
  const updates: Record<string, any> = {};
  const currentMemos = getArray(caseData.special_memo);

  // Always add memo
  const newMemo = {
    id: Date.now().toString(),
    createdAt: new Date().toISOString(),
    content: `${memoPrefix} ${memoContent}`,
  };
  updates.special_memo = [newMemo, ...currentMemos];

  // 회사 커스텀 규칙(telegram_feedback_rules) 우선 적용, 없으면 기본 규칙
  if (orgRule) {
    if (orgRule.targetStatus) updates.status = orgRule.targetStatus;
    if (orgRule.targetSecondaryStatus) updates.secondary_status = orgRule.targetSecondaryStatus;
    if (orgRule.incrementMissedCall) {
      updates.missed_call_count = (caseData.missed_call_count || 0) + 1;
      updates.last_missed_call_at = new Date().toISOString();
    }
  } else if (feedbackType === '부재' || feedbackType === '지속부재') {
    updates.status = '재통화 예정';
    updates.secondary_status = '부재';
    updates.missed_call_count = (caseData.missed_call_count || 0) + 1;
    updates.last_missed_call_at = new Date().toISOString();
  } else if (feedbackType === '진행불가') {
    updates.status = '진행불가';
    updates.secondary_status = '조건불가';
  } else if (feedbackType === '비용부담거절') {
    updates.status = '재통화 예정';
    updates.secondary_status = '1차 재케어 요망';
  } else if (feedbackType === '서류안내' || feedbackType === '명함발송') {
    updates.secondary_status = '서류안내중';
  }

  // Add status log ALWAYS
  const currentLogs = getArray(caseData.status_logs);
  const log = {
    logId: Date.now().toString(),
    fromStatus: `${caseData.status} (${caseData.secondary_status || '없음'})`,
    toStatus: `${updates.status || caseData.status} (${updates.secondary_status || suggestedStatus || caseData.secondary_status || '없음'})`,
    changedAt: new Date().toISOString(),
    changedBy: `TG-${senderName}`,
    memo: memoContent.substring(0, 200),
  };
  updates.status_logs = [log, ...currentLogs];

  // 출장 / 내방 / 미팅 / 방문 예약 시 캘린더 리마인더 자동 생성 (웹/앱 공통 포맷 'YYYY-MM-DD HH:mm' + content)
  const shouldAutoCalendar = orgRule ? Boolean(orgRule.autoCalendar) : (
    ['출장예약', '방문예약', '내방예약', '미팅예약', '미팅', '통화예약'].includes(feedbackType) ||
    /출장|내방|방문|미팅|통화예약/.test(originalText)
  );
  if (shouldAutoCalendar) {
    const sched = extractScheduleFromText(originalText, new Date());
    if (sched && sched.datetimeIso) {
      const currentReminders = getArray(caseData.reminders);
      // 2026-12-07 [KIRO]: 웹 ReminderType 표준 이름으로 저장 ('방문'·'미팅'·'출장'은 일정 캘린더 필터에 안 걸렸다)
      const reminderType = (sched.type === '내방' || sched.type === '방문' || sched.type === '미팅' ? '방문미팅' : sched.type === '통화예약' ? '재통화' : '출장미팅');
      const remContent = `[TG-${senderName}] ${originalText.substring(0, 100)}`;
      const newReminder = {
        id: `rem-tg-${Date.now()}`,
        type: reminderType,
        datetime: sched.datetimeIso,
        content: remContent,
        note: remContent,
        isCompleted: false,
        createdAt: new Date().toISOString(),
      };
      updates.reminders = [newReminder, ...currentReminders];
      if (!orgRule?.targetStatus && caseData.status !== '상담중' && caseData.status !== '계약 완료' && caseData.status !== '계약완료') {
        updates.status = '상담중';
      }
      if (!orgRule?.targetSecondaryStatus) {
        updates.secondary_status = feedbackType;
      }
    }
  }

  // 웹 CRM의 증분 동기화(updated_at 기준)가 이 변경을 놓치지 않도록 명시적으로 기록
  updates.updated_at = new Date().toISOString();

  // Apply updates (같은 회사 리드만)
  await supabase
    .from('cases')
    .update(updates)
    .eq('org_id', orgId)
    .eq('case_id', caseId);
}

// ============================================
// 6. Main Webhook Handler
// ============================================

serve(async (req: Request) => {
  // [SECURITY 2026-11-01] 예전 GET 디버그 주소(고정 debug_key로 웹훅 정보 조회·재등록)는 삭제.
  // 웹훅 등록·상태 확인은 관리자 로그인이 필요한 telegram-admin 함수에서 한다.
  if (req.method === 'GET') {
    return new Response('OK', { status: 200 });
  }

  const url = new URL(req.url);
  const ctx = await resolveOrgContext(url);
  if (!ctx) {
    return new Response('Unknown org', { status: 404 });
  }

  // [SECURITY] Telegram Secret Token 검증 — 텔레그램 외 요청 차단
  // 고객사 봇은 비밀값이 항상 있으므로 항상 검증. 본사는 환경변수에 비밀값이 있을 때 검증(기존 동작 유지)
  if (ctx.webhookSecret || ctx.orgId !== HQ_ORG_ID) {
    const secretHeader = req.headers.get('x-telegram-bot-api-secret-token');
    if (!ctx.webhookSecret || secretHeader !== ctx.webhookSecret) {
      return new Response('Forbidden', { status: 403 });
    }
  }

  try {
    const update = await req.json();

    // 봇이 방에 초대·추방됨 → 방 목록만 갱신하고 끝
    if (update.my_chat_member) {
      await recordChat(ctx.orgId, update.my_chat_member.chat, {
        bot_status: update.my_chat_member.new_chat_member?.status || null,
      });
      return new Response(JSON.stringify({ ok: true, skipped: 'chat member update' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }
    // 메시지가 온 방 기록 (일반 그룹 → 슈퍼그룹 전환 시 새 방 ID도 남김)
    const anyMsg = update.message || update.edited_message;
    if (anyMsg?.chat) {
      await recordChat(ctx.orgId, anyMsg.chat, {
        last_message_at: new Date((anyMsg.date || Date.now() / 1000) * 1000).toISOString(),
        ...(anyMsg.migrate_to_chat_id ? { migrated_to: String(anyMsg.migrate_to_chat_id) } : {}),
      });
    }

    const parsed = parseTelegramUpdate(update);

    if (!parsed) {
      return new Response(JSON.stringify({ ok: true, skipped: 'no text message' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // [SKIP] 우리 쪽 직원(회사 설정 "우리 쪽 발신자 이름")이 보낸 메시지는 수집하지 않음
    if (isOwnSender(parsed.senderName, ctx.ownSenders)) {
      return new Response(JSON.stringify({ ok: true, skipped: 'admin sent message' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 우리 봇이 보낸 전달 메시지(또는 이미 연결된 피드백)에 단 답장이면 그 리드로 바로 연결
    const replyLink = await findCaseByReply(ctx.orgId, parsed.chatId, parsed.replyToMessageId);

    // Trivial skip for meaningless short texts to save AI calls
    if (parsed.text.trim().length <= 2) {
      return new Response(JSON.stringify({ ok: true, skipped: 'too short' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 2026-12-07 [KIRO] X-3: 이미 저장한 메시지(텔레그램 재전송·수정 메시지)는 AI를 부르기 전에 건너뛴다
    // (예전엔 AI 분류를 다 한 뒤 저장 단계의 중복 오류(23505)로만 걸러져 재전송마다 AI 비용이 들었다)
    {
      const { data: existing } = await supabase
        .from('telegram_feedbacks')
        .select('id')
        .eq('chat_id', parsed.chatId)
        .eq('message_id', parsed.messageId)
        .limit(1);
      if (existing && existing.length > 0) {
        return new Response(JSON.stringify({ ok: true, skipped: 'duplicate' }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    // 1. Heuristic 선검증 필터 (Gemini API 호출 스킵으로 비용 절감 및 응답 속도 최적화)
    const heuristicType = heuristicClassify(parsed.text, parsed.timestamp);
    let classification: any;

    if (heuristicType) {
      console.log(`[TG-Webhook] Heuristic classification success: "${heuristicType}". Skipping Gemini API.`);
      classification = {
        customerName: null,
        feedbackType: heuristicType,
        suggestedStatus: null,
        suggestedStatusLevel: null,
        suggestedDropOffReason: null,
        suggestedMemo: parsed.text,
        reminder: null,
        contract: null,
        confidence: 1.0,
        _heuristicUsed: true,
      };
    } else {
      // AI Classification directly on raw text
      classification = await classifyWithGemini(
        parsed.senderName,
        parsed.text
      );
    }

    // Skip only confirmed non-feedback messages (NOT AI errors)
    // AI 에러로 customerName이 null인 경우에도 원본 메시지를 DB에 저장
    // "이름 // 내용" 패턴이 있으면 비피드백이라도 스킵하지 않음
    const hasNamePattern = /^[가-힣]{2,4}\s*\/\//.test(parsed.text.trim())
        || /^[가-힣]{2,4}(?:님)?\s*\n/.test(parsed.text.trim())
        || /^[가-힣]{2,4}\s*\/\s/.test(parsed.text.trim());
        
    // 비피드백 유형은 무의미한 저장 방지를 위해 DB 저장 스킵 (단, 이름 패턴이 있거나 AI 에러인 경우는 제외)
    // 안부인사, 마감인사, 일반대화는 히스토리 조회를 위해 DB에 저장함
    if (classification.feedbackType === '비피드백' && !classification._aiError && !hasNamePattern && !classification.customerName && !replyLink) {
      return new Response(JSON.stringify({ ok: true, skipped: 'non-feedback' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 답장 연결 사용 여부:
    //  - 우리 전달 메시지에 단 답장 → 항상 그 리드
    //  - 이미 연결된 피드백에 단 답장 → AI가 다른 고객 이름을 찾지 않았을 때만
    const aiName = normalizeName(classification.customerName || '');
    const useReplyLink = !!replyLink && (
      replyLink.via === 'delivery' || !aiName || aiName === normalizeName(replyLink.customerName || '')
    );

    let matchedCaseId: string | null;
    let candidates: any[];
    let customerName: string | null;
    if (useReplyLink) {
      matchedCaseId = replyLink!.caseId;
      candidates = [];
      customerName = replyLink!.customerName || classification.customerName || null;
      classification.linkedBy = replyLink!.via;
    } else {
      customerName = classification.customerName;
      // Get Partner Mapping from Chat ID
      const mappedPartnerId = await getMappedPartnerId(parsed.chatId, ctx.orgId);
      // Match to CRM case (이 회사 리드 안에서만)
      ({ matchedCaseId, candidates } = await matchCustomerToCase(customerName as string, mappedPartnerId, ctx.orgId));
    }
    classification.candidates = candidates;

    // 회사별 텔레그램 자동화 규칙(settings.telegram_feedback_rules) 조회
    const { data: rulesRow } = await supabase
      .from('settings')
      .select('value')
      .eq('org_id', ctx.orgId)
      .eq('key', 'telegram_feedback_rules')
      .maybeSingle();
    const orgRules = (rulesRow?.value && typeof rulesRow.value === 'object') ? (rulesRow.value as Record<string, any>) : null;
    const matchedRule = orgRules ? orgRules[classification.feedbackType] : null;

    // Determine apply mode and urgency (Never auto apply if multiple matches / null id)
    const isAutoApplyInfo = matchedRule
      ? matchedRule.applyMode === 'auto'
      : AUTO_APPLY_TYPES.has(classification.feedbackType);
    const isAutoApply = isAutoApplyInfo && !!matchedCaseId;
    
    // 안부인사, 마감인사, 일반대화, 비피드백은 대기목록(pending) 및 알림 배지에서 완전히 제외하기 위해 즉시 확인(is_confirmed = true) 처리
    const isNonAlertingType = ['안부인사', '마감인사', '일반대화', '비피드백'].includes(classification.feedbackType);
    const isConfirmed = isNonAlertingType || isAutoApply;
    const applyMode = isNonAlertingType ? 'auto' : (isAutoApply ? 'auto' : 'pending');
    const urgency = URGENCY_MAP[classification.feedbackType] || 'info';

    // Store in telegram_feedbacks table
    const { error: insertError } = await supabase
      .from('telegram_feedbacks')
      .insert({
        org_id: ctx.orgId,
        message_id: parsed.messageId,
        reply_to_message_id: parsed.replyToMessageId || null,
        sender_name: parsed.senderName,
        customer_name: customerName,
        feedback_type: classification.feedbackType,
        feedback_content: parsed.text,
        chat_id: parsed.chatId,
        chat_title: parsed.chatTitle,
        matched_case_id: matchedCaseId,
        is_applied: isAutoApply,
        is_confirmed: isConfirmed,
        apply_mode: applyMode,
        urgency,
        ai_classification: classification,
      });

    if (insertError) {
      // Duplicate message_id → skip silently
      if (insertError.code === '23505') {
        return new Response(JSON.stringify({ ok: true, skipped: 'duplicate' }), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw insertError;
    }

    // Auto-apply if applicable
    if (isAutoApply && matchedCaseId) {
      await autoApplyFeedback(matchedCaseId, classification, parsed.senderName, parsed.text, ctx.orgId, matchedRule);
    }

    return new Response(
      JSON.stringify({
        ok: true,
        feedbackType: classification.feedbackType,
        customerName,
        matchedCaseId,
        applyMode: isAutoApply ? 'auto' : 'pending',
        urgency,
      }),
      { headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    // 2026-12-07 [KIRO] X-3: 500을 돌려주면 텔레그램이 같은 업데이트를 계속 재전송하고(뒤 메시지도 밀림)
    // 재전송마다 AI가 다시 불렸다. 오류는 기록만 하고 200으로 받는다 (원본 메시지는 텔레그램 방에 남아 있음).
    console.error('[TG-Webhook] Error:', err);
    return new Response(
      JSON.stringify({ ok: false, error: String(err) }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }
});

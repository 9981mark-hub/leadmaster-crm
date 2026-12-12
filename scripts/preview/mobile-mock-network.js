// 개발용: Playwright browser_run_code(filename)로 실행. 모든 Supabase 요청을 가짜 응답으로 처리하고 가짜 로그인 세션을 넣는다.
// 사용 순서: 이 파일 실행 → scripts/preview/mobile-preview.config.ts 서버 주소로 이동.
async (page) => {
  // 모든 Supabase 요청을 브라우저 안에서 가짜 응답으로 처리 (운영 서버에 요청이 나가지 않음)
  const now = Date.now();
  const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();
  const kst = (minAhead) => { const d = new Date(now + minAhead * 60000 + 9 * 3600000); return d.toISOString().slice(0, 16).replace('T', ' '); };
  const names = ['홍길동', '김영희', '이철수', '박민지', '최준호', '정수빈', '강다은', '윤서준', '임하늘', '한지민', '오세훈', '서지우', '문가영', '배수현'];
  const statuses = ['신규접수', '신규접수', '상담중', '부재', '부재', '상담중', '사무장 접수', '계약 완료', '고객취소', '진행불가', '신규접수', '상담중', '부재', '사무장 접수'];
  const paths = ['토스광고', '메타', '카카오'];
  const cases = names.map((n, i) => ({
    id: 'id' + i, case_id: 'case' + (1000 + i), created_at: iso(i * 170 + 5), updated_at: iso(i * 60), status: statuses[i],
    secondary_status: null, tertiary_status: null, is_viewed: i > 1, is_starred: i % 5 === 0, is_archived: false, deleted_at: null,
    assigned_user_id: '11111111-1111-1111-1111-111111111111', customer_name: n, phone: `010-${String(2000 + i * 37).padStart(4, '0')}-${String(5000 + i * 91).padStart(4, '0')}`,
    birth: String(1965 + i * 2), gender: i % 2 ? '여' : '남', region: ['서울 강남', '경기 수원', '부산 해운대', '인천 남동'][i % 4], manager_name: '김상담',
    partner_id: i % 3 === 2 ? 'p2' : 'p1', case_type: i % 2 ? '개인파산' : '개인회생', inbound_path: paths[i % 3],
    pre_info: '채무 금액: 5천만원~1억 / 월 소득: 200~300만원 / 연체 여부: 3개월 이상', history_type: '없음', job_types: ['직장인'], income_net: 250 + i * 10,
    income_details: { salary: 250 + i * 10 }, insurance4: '가입', housing_type: '월세', housing_detail: '빌라', rent_contractor: null, deposit: 1000, deposit_loan_amount: 0, rent: 50,
    own_house_price: 0, own_house_loan: 0, own_house_owner: null, credit_card_use: '사용', credit_card_amount: 300, loan_monthly_pay: 120, marital_status: '기혼', children_count: i % 3,
    contract_at: statuses[i] === '계약 완료' ? iso(600) : null, contract_fee: statuses[i] === '계약 완료' ? 400 : 0, installment_months: null, use_capital: false, assets: [],
    credit_loan: [{ id: 'l' + i, amount: 2500 + i * 300, desc: '국민카드 카드론' }, { id: 'm' + i, amount: 8000, desc: '저축은행' }],
    special_memo: [{ id: 'sm' + i, createdAt: iso(i * 30 + 10), content: i % 2 ? '저녁 7시 이후 통화 가능. 배우자 모르게 진행 원함.' : '독촉 심함, 급여 압류 걱정' }],
    reminders: i < 6 ? [{ id: 'r' + i, datetime: kst(i * 45 - 60), type: '통화', content: '재통화' }] : [],
    recordings: [], deposit_history: [], status_logs: [], missed_call_count: statuses[i] === '부재' ? (i % 3) + 1 : 0,
    last_missed_call_at: statuses[i] === '부재' ? iso(90) : null, ai_summary: null, formatted_summary: null,
  }));
  const partners = [
    { partnerId: 'p1', name: '법무법인 미리보기', active: true, vatMode: 'separate', requiredFields: [], summaryTemplate: '', settlementConfig: { cutoffDay: 0, payoutDay: 2, payoutWeekDelay: 0, downPaymentPercentage: 10, firstPayoutPercentage: 50 }, commissionRules: [] },
    { partnerId: 'p2', name: '한빛 법률사무소', active: true, vatMode: 'separate', requiredFields: [], summaryTemplate: '', settlementConfig: { cutoffDay: 0, payoutDay: 2, payoutWeekDelay: 0, downPaymentPercentage: 10, firstPayoutPercentage: 50 }, commissionRules: [] },
  ];
  const settings = [
    { key: 'partners', value: partners, updated_at: iso(1000) },
    { key: 'inboundPaths', value: paths, updated_at: iso(1000) },
    { key: 'statuses', value: ['신규접수', '상담중', '부재', '사무장 접수', '계약 완료', '고객취소', '진행불가'], updated_at: iso(1000) },
    { key: 'secondaryStatuses', value: ['서류 준비', '접수 완료'], updated_at: iso(1000) },
    { key: 'managerName', value: '김상담', updated_at: iso(1000) },
  ];
  const fakeUser = { id: '11111111-1111-1111-1111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'preview@example.com', app_metadata: {}, user_metadata: { full_name: '미리보기' }, created_at: iso(99999) };
  await page.context().route(/supabase\.co\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const json = (body, status = 200, headers = {}) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'content-range': '0-0/*', ...headers }, body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (p.startsWith('/auth/v1/user')) return json(fakeUser);
    if (p.startsWith('/auth/v1/')) return json({ access_token: 'preview', token_type: 'bearer', expires_in: 360000, refresh_token: 'preview', user: fakeUser });
    if (req.method() !== 'GET' && !p.startsWith('/rest/v1/rpc/')) return json([], 201);
    if (p === '/rest/v1/cases') {
      const single = (req.headers()['accept'] || '').includes('vnd.pgrst.object');
      const eq = url.searchParams.get('case_id');
      if (eq) { const c = cases.find(x => 'eq.' + x.case_id === eq); return json(single ? (c || null) : (c ? [c] : [])); }
      if ((url.searchParams.get('is_archived') || '') === 'eq.true') return json([]);
      return json(cases);
    }
    if (p === '/rest/v1/settings') return json(settings);
    if (p.startsWith('/rest/v1/rpc/')) return json(null);
    if (p.startsWith('/functions/v1/')) return json({ ok: true });
    if (p.startsWith('/storage/v1/')) return json([]);
    return json([]);
  });
  await page.context().addInitScript(() => {
    if (location.search.includes('app=1')) {
      const bridge = new Proxy({}, { get: (_t, k) => {
        if (k === 'isAndroidApp') return () => true;
        if (k === 'getAppTheme') return () => (localStorage.theme || 'light');
        if (k === 'getAppVersionCode') return () => 44;
        if (k === 'supportsCallStartSignal') return () => true;
        if (k === 'getPhoneAccounts' || k === 'getAvailableTemplates') return () => '[]';
        if (k === 'getPopupSettings') return () => '{}';
        return () => '';
      } });
      window.AndroidBridge = bridge;
    }
  });
  await page.context().addInitScript(() => {
    // 가짜 로그인 세션 (서명 없는 가짜 값, 모든 요청은 위 route에서 가로챔)
    const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const exp = Math.floor(Date.now() / 1000) + 86400 * 30;
    const jwt = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: '11111111-1111-1111-1111-111111111111', exp, role: 'authenticated', email: 'preview@example.com' }) + '.sig';
    const user = { id: '11111111-1111-1111-1111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'preview@example.com', app_metadata: {}, user_metadata: {} };
    localStorage.setItem('sb-cenksfblktflfurxjmtv-auth-token', JSON.stringify({ access_token: jwt, refresh_token: 'preview', expires_at: exp, expires_in: 2592000, token_type: 'bearer', user }));
    // 개발용 React Query 버튼 숨김 (운영에는 없음)
    addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = '.tsqd-open-btn-container{display:none!important}'; document.head.appendChild(st); });
  });
  return 'mock ready, cases=' + cases.length;
}


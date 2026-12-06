# 리드마스터(LeadMaster) 프로젝트 맥락

모든 답변·보고는 한국어로 한다.

**작업을 다시 시작할 때는 아래 3개 문서를 먼저 읽는다 (최신순):**
1. **`docs/작업_이어가기.md` 최상단(1번 줄~)** — 최신 `[AGY]`/`[KIRO]` 작업 내역이 **최상단 역순**으로 기록됨.
2. **`docs/두세션_대화및작업_통합동기화_2026-11-10_to_11-17.md`** — 11/10~11/17 두 대형 세션에서 대표님과 확정된 모든 비즈니스 의사결정·절대 되돌리면 안 되는 원칙(Do-Not-Revert)·UI/정책 변경 이유 총정리.
3. **`docs/출시전_전체점검_체크리스트_Kiro용_2026-11-18.md`** — 출시 전 전수 점검 마스터 체크리스트 및 사전 포착 P0~P1 결함 목록.

작업이 끝날 때마다 `docs/작업_이어가기.md` **최상단**에 `[KIRO]` 태그로 갱신한다.

- **최신 (2026-12-05 밤 [KIRO])**: 운영 실측 점검 → 운영 DB `055_launch_p0_fixes.sql` 적용(녹음 업로드 복구: 버킷 상한 50MB·storage/call_recordings INSERT 정책·md5, 직급 통제 DB 적용 `lm_admin_has`, organizations 라이선스 칸 보호, 오토콜 DNC 선점 제외, `platform_init_org_presets`·`get_org_feature_permissions`·`lm_filter_untouched_cases`), 웹 4.5.1, 앱 **1.9.0 (versionCode 42)** 게시. 오픈 체크리스트 v2(미수정 보안 내용 포함, 비공개) = `docs/private/리드마스터_오픈_마스터체크리스트_v2_2026-12-05.md`. 2026-12-06 057 적용(녹음 만료=회사 보관 기간, 굳은 AI 정리 복구 cron, AI 메모 보존 트리거, 근태 RPC, 가입 2단계 RPC), 웹 4.5.2(실적 KPI 054 이름 맞춤 등), `verify:multitenant` 036~057 268개 통과. 2026-12-06 새 범위 토큰(kiro-deploy-2, 30일)으로 telegram-deliver·send-invite-email 배포, edge-tts 삭제, recording-purge 배포 + pg_net + cron `lm-recording-purge`(04:10 KST), 056 적용. 배포 명령에 `--yes` 필요. 대표님: 오픈 전 Supabase Pro 전환 확정.
- **최신 현황 (2026-12-05 기준, [AGY] 3개 회사·70명 오픈 대비 P0 전수 패치 · DB/Edge Functions 실서버 적용 · 앱 v1.8.9 배포 완료)**:
  - **DB 마이그레이션 실서버(`cenksfblktflfurxjmtv`) 일괄 적용 (`036`~`054`)**:
    - 깨진 SQL(`042`, `043`, `046`, `048`) 수정 및 미적용 마이그레이션(`036`~`040`, `042`~`043`, `046`~`048`, `051`, `053`, `019`) 실서버 적용 완료.
    - **`054_prelaunch_security_and_scale_fixes.sql` 신설·적용**: 녹취 RPC 타사 IDOR 차단(`044`/`050`), `org_invites` 좌석 상한 트리거 & `set_org_feature_permissions` RPC(자체 변조 차단), 상담원 `settings` 재무/비밀 키 조회 차단, `training_sessions`·`training_exam_results` 테이블/RLS 신설, `training_daily_cap` 분리, `get_monthly_attendance_summary`·`claim_next_autodial_item`·`complete_autodial_call_atomic` 대용량/동시성 RPC, 복합 인덱스 3종 추가.
  - **Edge Functions 6종 실서버 재배포 완료**: `ai-proxy`, `google-tts`(하드코딩 키 제거), `recording-analyze`(21일 유예기간 반영·타임아웃/재시도), `telegram-deliver`(`admin_security_alert` 추가), `telegram-webhook`(KST 리마인더 포맷 통일·`telegram_feedback_rules` 서버 반영·`edited_message`/`caption`), `send-invite-email`(`loginUrl` 화이트리스트).
  - **웹 CRM (`01_03-leadmaster-crm`, 커밋 `0faa9a7`)**:
    - `teamCallAudit.ts`·`hr.ts` 1,000건 절삭 해결, `ExecutiveFinancialView.tsx` `contractFee` 만원→원 단위 통일, `TeamPage.tsx` `canModifyRules` 복구, `Dashboard.tsx` 1.5초 디바운스, `api.ts` `sessionStorage` 초과 시 `localStorage` PII 폴백 제거, `trainingService.ts`·`trainingExamBank.ts` 서버 저장, `EducationHubTab`·`OnboardingPipelineTab` `isAdmin` 복구, `speechService.ts` 캐시된 blob revoke 제거.
  - **안드로이드 앱 (`LeadMasterApp v1.8.9`, `versionCode 41`, 커밋 `271afb1`)**:
    - Play 프로텍트/스토어 정책 대응을 위해 **`READ_SMS`·`RECEIVE_SMS` 및 `CommunicationSyncWorker.kt` 내 SMS/MMS 조회 코드 완전 제거** (통화 기록 `CallLog.Calls` 전용 동기화, 문자 발송 연동 `pending_sms`→`ACTION_SENDTO`는 100% 유지, 웹 `enqueueSmsToSupabase`에서 `communication_logs` `SMS_OUT` 자동 기록).
    - `RecordingSyncWorker` 네트워크 오류/미등록 번호 분리(녹취 영구 스킵 방지), `+82` 정규화, `PhoneMonitorService` `SupervisorJob` 추가, `AudioTranscoder` 드랍 방지, `QuickMemoActivity` `RECEIVER_NOT_EXPORTED` 적용.
    - 정식 APK(`D:\LeadMaster_APK\LeadMaster_Release_v1.8.9.apk`) → `public/app/LeadMaster.apk` 배포 완료. (Play Console 조직 계정 D-U-N-S 신청 진행 중, 추후 스토어 제출 시 `REQUEST_INSTALL_PACKAGES`/`UpdateChecker` 제거 `.aab` 빌드 예정)

- **과거 현황 (2026-11-18 기준, [AGY] 11/14~11/17 대규모 고도화 완료 → Kiro 출시 전 전체 점검 인계)**:
  - **공식 도메인·라우팅·메일**:
    - 공식 운영 도메인 **`https://www.lmaster.xyz/`** (가비아 도메인 + Cloudflare DNS/Email Routing `ceo@lmaster.xyz`, `support@lmaster.xyz` + Brevo 발신 인증 + Vercel 프로덕션 연결).
    - 클린 URL(`BrowserRouter`, `#` 제거) 적용 완료 (GitHub Pages 접속 시에만 `HashRouter` 자동 분기).
    - 앱 `AppConfig.WEB_BASE = "https://www.lmaster.xyz/"`.
    - Supabase / GitHub / Vercel은 **첫 고객사 계약·입금 후 Pro 일괄 전환** 예정 (현재 무료 플랜 Egress 주의 유지).
  - **인증·요금제·전자계약·어뷰징 차단 (Migration `046`, `047`)**:
    - **구글 로그인 전용** (이메일 OTP 탭 의도적 삭제). 첫 승인 무료 체험 **7일**.
    - **5대 볼륨 요금제(`/pricing`, `PricingModal`)**: 스타터 ₩58,000 / 비즈니스 ₩52,000 / 프로 ₩46,000 / 엔터프라이즈 ₩42,000 / 메가센터 ₩38,000 (연간 17% 할인, 1~120명 시뮬레이터).
    - **B2B Clickwrap 4대 약관 전자계약(`CompanySignupModal`, `TermsDetailModal`, `termsContent.ts`)**: 무통장입금(카카오뱅크 `3333-35-6862273`, 2026-12-06 대표 확정. 옛 번호 `3333-21-490199` 쓰지 말 것) + 세금계산서 발행. (**주의: 2단계 세금계산서 입력 미저장 P0 버그 점검 필요**)
    - **세션 가드 & 좌석 하드 리밋(`sessionGuard.ts`, `SessionKickoutModal`)**: **1계정 = [PC 웹 1대 + 안드로이드 폰 1대] 동시 사용은 정상 업무 환경으로 100% 보장**, 동일 플랫폼(PC-PC / 폰-폰) 중복 로그인만 0.1초 Realtime 킥아웃 + 45초 하트비트 + `maxSeats` 초대 차단.
  - **통화 녹음 Supabase Storage 전환 & 32kbps AAC 강제화 (Migration `044`, `045`, 앱 커밋 `85d60ee`·`d78a253`)**:
    - 구글 드라이브 → **Supabase Storage `call-recordings` 비공개 버킷 직접 업로드**, **180일(6개월) 보관 + 만료 후 21일 유예 뒤 파일 자동 삭제(AI 요약·대화록은 유지)** (2026-12-06 대표 확정, 예전 "1년/365일" 문구 쓰지 말 것), 만료 **D-30 대표/총괄 알림 배너 + JSZip 일괄 백업 센터**, 차세대 `SmartAudioPlayer`(배속·A-B루프·대화록 클릭 점프).
    - 안드로이드 단말 순수 `MediaCodec` H/W 가속 **`AudioTranscoder.kt`(16kHz 모노 32kbps AAC `.m4a`)** 강제 압축 + DB 48kbps 초과 게이트 트리거. (**주의: 최신 APK v36+ 릴리즈 재빌드·배포 및 `3650일` 잔존 코드 정리 P0 필수**)
  - **전사 4대 직급(대표·총괄실장·팀장·상담원) + Admin Tier 1~3 권한 & 브랜딩·빌링 (Migration `039`~`043`, 커밋 `26cb03f`)**:
    - 대시보드(대표 겸직 올인원 하이브리드 모드 포함), 정산·손익 센터, 팀 관리, 텔레그램 연동 센터, 사내 공지·업무지시, AI 트레이닝 센터, 시스템 설정, 마이페이지 전사 직급별 권한 분리 완료.
    - **TM 대표 전용 빌링 & 광고비 통합 관제 센터(`/billing`)** 신설 (구독·좌석 증설·광고비 타임라인·ROAS·월별 청구서/세금계산서).
    - **커스텀 아바타(`AvatarSettingModal`)** 및 **TM 대표 전용 회사명/로고 설정(`CompanyProfileModal`)** 전역 동기화.
  - **AI 트레이닝 센터 전면 고도화**:
    - `Edge-TTS`(0원 무제한) 60인 분신술 음성 + 2026 기준 중위소득 60% 생계비 + 2026 전국 6대 전문 회생법원 + Cold DB 심리 현실화(단답형) + **아웃바운드 ⇄ 인바운드(광고 신청 DB 발신형) 듀얼 모드**.
    - **신입 3일 완성 온보딩 패스트트랙(9단계 + 관리자 발신권한 승인)** & **상담역량 평가시험 300제(초·중·고급 각 100제, 25문항×4회차)** & **실전 교육자료/모범녹취/FAQ/AI Q&A(`**` 제거)**.
    - 기술 배지(`v3.56`, `ko-KR-*Neural`, `1안 Edge-TTS`) 의도적 삭제, 수화기 음질 필터는 상담원 기본 ON 고정·설정 숨김(대표 전용 토글).
  - **안드로이드 서명 키 및 버전 (11/13 [KIRO] 교체 완료)**:
    - 정식 서명 키는 `bf6eb8fe…`로 교체 완료 (`leadmaster-release.jks`, 구 키 `7ee0d49a…` 폐기). 현재 `public/app/LeadMaster.apk`는 v35(1.8.3, 11/13)이며 11/17 녹음/트랜스코더 커밋 반영을 위해 **v36+ 빌드·배포 필요**.
  - **단일 원본 경로**: `D:\안티그래피티 작업\01_03-leadmaster-crm` (심링크: `C:\Users\JSH\Downloads\01_03-leadmaster-crm`), 앱 `D:\안드로이드 스튜디오 작업\Projects\LeadMasterApp`.
  - **※ 아래 11/01~11/13 과거 이력 중 GitHub Pages/HashRouter/구글드라이브/10년보관/구 서명키 내용은 위 2026-11-18 최신 현황이 우선한다.**

## 서비스
- 토스애즈·메타·카카오 등 광고로 모은 개인회생/파산 리드를 1차 콜로 상담하고, 기초 내용을 광고 위탁 변호사 사무실(파트너)에 전달하는 영업 CRM.
- 웹 CRM + 안드로이드 앱(구글 플레이 미등록, 삼성폰에 APK 직접 설치). 앱은 웹을 WebView로 띄우고 전화·문자·팝업 등 네이티브 기능을 붙인다.
- 2026-11-01: 같은 업종의 다른 회사(광고 + 광고 수신동의 DB로 1차 콜 후 채무 정리해서 변호사·사무장에게 전달)에 **유료 판매하기로 함**. 지금까지는 사용자 1명(본인) 전용.
- 고도화 기획서: `docs/기획서_리드마스터_SaaS_고도화_v1.md` (권장안: 멀티테넌트, 회사별 데이터 분리·사용자 권한·앱 사용자 로그인이 판매 전 필수). 13장 질문에 대한 사용자 답변을 받으면 이 파일과 기획서를 갱신한다.
- 확정(2026-11-01): **멀티테넌트**, 시작은 빠른 시일 내, 고객사 상담원 **30명**(대부분 삼성, 5년 이내 기종 ≈ Android 11~16), 변호사 사무실 전달은 **텔레그램**(회사별 봇 자동 전송 + 답장으로 회신 연결 방향). 진행 순서는 기획서 15.2: 기반 정리 → 회사 분리 → 사용자·앱 → 전달·배정 → 3~5명 시범 운영 → 30명 오픈.
- 순서 주의: 저장소 비공개 전에 새 호스팅 배포 + 새 주소 여는 앱 설치가 먼저(GitHub Pages가 멈춤).
- 확정(2026-11-01 늦게): **첫 고객사는 아직 계약 전** → 회사 생성 보류(계약 후 사용자가 회사 관리 화면에서 만들거나 정보를 줌). **호스팅 이전(Vercel)·저장소 비공개는 운영하면서 나중에** 사용자가 정함. 앱 1.4.0에서 PC 전화·문자 정상(사용자 확인).
- 확정(2026-11-01 추가): 고객사 상담원 전원 구글 계정 → **구글 로그인만**. 변호사 사무실이 만든 텔레그램 방이 이미 있음 → 그 방에 회사 봇 초대. **유료 플랜(Supabase Pro 등)은 시스템 완성 후** 전환, 개발·시범은 무료 플랜(대역폭 5GB 주의).
- **2026-11-01 운영 DB에 004·005 적용 완료**(1.8초, 자동 점검 전부 통과: 11개 테이블 건수 동일·전부 본사, HOST/서브/앱 계정 전체 보임, 모르는 계정·anon 0건). 되돌리기: `supabase/migrations/rollback_004_005.sql`(고객사 데이터 있으면 자동 중단). 적용 스크립트 `%TEMP%\lm-sqltest\prod_apply.mjs`.
- 2026-11-01 **005b 운영 적용 완료**(`supabase/migrations/005b_telegram_feedbacks_default.sql`, telegram_feedbacks.org_id 기본값 = current_org_id(), 서버 키로 회사 없이 저장 시 거부). 남은 전환기간 항목: 앱 서비스 계정 admin(앱 사용자 로그인 확인 후 비활성화).
- 2026-11-01 운영 적용: **007**(list_org_members·update_org_member·assign_cases, 팀 관리 화면 `/team`), **008**(org_telegram_bots + set_org_telegram_bot/get_org_telegram_status, 토큰은 클라이언트가 못 읽음). 둘 다 자동 점검 통과.
- **2026-11-01 Edge Function 3개 운영 배포 완료**: `telegram-webhook` v31(회사별 분리: `?org=<id>`, 모든 리드 검색에 org_id 조건, 고정 debug_key GET 제거, 우리쪽 발신자 이름 회사 설정, `--no-verify-jwt`), `telegram-admin` v1(관리자용 봇 상태·웹훅 등록, JWT 검증), `app-session` v1(앱 전용 세션 발급, JWT 검증). 배포 전 운영 v30(= 커밋 306cf74와 동일) 백업: `D:\LeadMaster_Backup\edge_functions_v30_20261101_0313`. 되돌리기 = 그 폴더에서 `supabase functions deploy telegram-webhook --no-verify-jwt --use-api --project-ref cenksfblktflfurxjmtv`.
- 배포 방법: Docker 없음 → `npx supabase@latest functions deploy <이름> --use-api --project-ref cenksfblktflfurxjmtv`, 토큰은 `.env.local` `SUPABASE_ACCESS_TOKEN`(범위 토큰 kiro-deploy: leadmaster-crm 한 프로젝트, Project Settings·Logs·Edge Function Secrets 읽기 + Edge Functions 읽기쓰기, 30일 만료 ≈ 2026-12-01). 스크립트 `%TEMP%\lm-sqltest\sb_deploy.ps1`(LM_DEPLOY=1일 때만 배포). 로그 API는 `/analytics/endpoints/logs`(logs.all 폐지).
- 2026-11-01 대표 폰(SM-S938N, Android 17, adb 기기 R3CY709T0HF)에 1.2.0 설치(1.0 → 1.2.0, `adb install -r`, 데이터 유지). 로그캣 확인: `[AppSession] handed to app: true`, 앱이 9981mark 사용자 세션 저장. adb = `D:\안드로이드 스튜디오 작업\Sdk\platform-tools\adb.exe`(스크립트에선 한글 경로 대신 `Get-ChildItem 'D:\*\Sdk\platform-tools\adb.exe'`).
- **2026-11-01 텔레그램 [전달] 기능 운영 배포 완료**(009 운영 적용·점검 통과, telegram-deliver v1, telegram-webhook v32(배포 전 v31 백업 `D:\LeadMaster_Backup\edge_functions_v31_20261101_0351`), 웹 7b7613c Pages 배포 성공). 남은 일: 본사 거래처 '법무법인 명율'에 방 선택(사용자), 실제 전달·답장 연결 확인. 내용: 009(`case_deliveries` 전달 기록·`org_telegram_chats` 봇이 있는 방 목록, 스테이징 15항목 통과), Edge Function `telegram-deliver`(deliver/test, 사용자 권한으로 리드 조회, 60초 재전송 방지, 3800자 분할), 웹훅: 방 기록 + 답장 연결(전달 메시지 답장 → 그 리드, 연결된 피드백 답장 → AI 이름이 다르지 않으면 그 리드), 웹: 리드 상세 헤더 [텔레그램 전달] 모달(기본/AI 요약문 선택, '사무장 접수' 자동 변경 선택), 설정 거래처 방 선택기(`TelegramChatPicker`, 연결 시험). 운영 적용 스크립트 `%TEMP%\lm-sqltest\prod_apply_009.mjs`. 순서: 009 → 함수 2개 배포 → 웹 push.
- 본사 현황(2026-11-01): 텔레그램 방은 «몬스터랩-출장접수채널»(-4990212361) 1개, 리드 1463건 전부 거래처 '법무법인 명율'(p_1769424097949). 거래처 3곳 모두 telegramChatId 미설정. 지금까지는 markjin이 직접 붙여넣고 사무실이 그 글에 답장(피드백 419건 중 213건이 답장).
- **2026-11-01 앱 1.3.0 대표 폰 설치 완료 + 010 운영 적용(점검 통과)**. 로그캣: 9981mark 세션으로 Realtime 연결, pending_calls·pending_sms·telegram_feedbacks 구독 성공, 고객 1463건 전부 로드. 앱 1.3.0(versionCode 4)(앱 커밋 118a699, `D:\LeadMaster_APK\LeadMaster_1.3.0.apk`, 서명 동일): `RealtimeClient.kt`(OkHttp 웹소켓, 테이블별 채널, INSERT 구독, 사용자 세션이면 target_user_id 필터, 25초 heartbeat, 토큰 갱신 전달, 구독 성공은 system "Subscribed to PostgreSQL"로 판단). PhoneMonitorService: 알림 받으면 즉시 + 보조 확인(전화 30초/알림 안 될 때 3초, 문자 30초/5초, 텔레그램 5분/1분), 일정 1분. 고객 캐시: 필요한 칸만 + 1000건씩 페이지(예전엔 1000건 넘는 고객이 팝업에 안 나옴). USE_FULL_SCREEN_INTENT 선언. 예전 폰 1대 시간당 약 5,300 요청 → 약 300.
- 010(`supabase/migrations/010_app_realtime_reminders.sql`, 스테이징 10항목 통과, 2026-11-01 운영 적용): pending_sms·telegram_feedbacks를 Realtime publication에 추가 + `upcoming_reminders(p_minutes)`(SECURITY INVOKER, 한국 시간). 운영 publication 현재: auto_dial_batches, auto_dial_items, cases, pending_calls. 앱이 30초마다 받던 일정 조회는 리드 1463건 중 일정 있는 457건(약 190KB)이었다. 적용 스크립트 `%TEMP%\lm-sqltest\prod_apply_010.mjs`.
- **앱 1.3.1(versionCode 5) 2026-11-01 대표 폰 설치 완료**(`D:\LeadMaster_APK\LeadMaster_1.3.1.apk`, 앱 커밋 9c19853, 진단 기록 읽기 `%TEMP%\lm-sqltest\popup_log.ps1` → popup_log.txt): 통화 팝업에 다른 고객이 뜨는 문제 수정. 원인(코드 확인): ① PC 전화 요청 때 저장한 고객 이름·리드ID(lastCustomerName/lastCaseId)를 통화가 끝나도 안 지워서 이후 다른 번호 통화의 통화중 버튼·메모창이 그 고객으로 뜨고 메모도 그 리드에 저장됨 ② 다이얼러만 열고 안 건 번호(ACTION_SET_OUTGOING_NUMBER)가 남아 다음 수신 전화 번호를 못 찾으면 그 번호 고객으로 뜸 ③ CallerOverlayService의 늦게 끝난 이전 조회 결과가 다음 팝업 위에 뜸(취소 안 되는 Thread) ④ FloatingButtonService가 이미 떠 있으면 이름은 그대로 두고 리드ID만 바뀜 ⑤ "최근 상담" 메모가 실제로는 가장 오래된 메모(모든 곳이 새 메모를 배열 앞에 넣는데 뒤에서부터 찾음). 진단 기록 `adb shell run-as com.leadmaster.app cat files/popup_debug.log`(번호 뒤 4자리·이름 첫 글자만). 대기전화(통화 중 다른 전화) 처리는 안 바꿈.
- **앱 1.4.0(versionCode 6) 빌드됨, 미설치·미게시**(`D:\LeadMaster_APK\LeadMaster_1.4.0.apk`, 앱 커밋 4a8c673): 공용 서비스 계정 코드 삭제(dex 검사로 이메일·비밀번호 없음 확인, 1.3.1까지는 들어 있음), 세션 없으면 서버 요청 안 함 + 상태표시줄 "로그인 필요", AutoDialWorker 로그인 없으면 시작 안 함, `PermissionGuideActivity`(필수: 로그인·전화/통화기록/문자·오버레이·발신자 정보 앱·알림 / 권장: 바로 걸기·배터리·전체화면 알림·설치 허용, 빠지면 MainActivity가 10분에 한 번 띄움, 예전 연속 대화상자 제거), `UpdateChecker`(WEB_BASE/app/version.json, 하루 1회 + 메뉴, OkHttp 다운로드 → FileProvider 설치), `AppConfig.WEB_BASE`(호스팅 이전 시 여기만 변경). 웹 `public/app/version.json`+`LeadMaster.apk` 준비됨(git 미추가, 승인 후 push).
- 웹 9341173: 회사 관리 화면 `/platform`(HOST만, 012 필요), 새 회사는 예시 거래처(MOCK_PARTNERS) 대신 빈 목록, `docs/시범운영_안내서.md`. 012(list_organizations, set_organization_status)·011(공용 계정 차단: org_members disabled + banned_until 2999-12-31 + 세션·토큰 무효화) **2026-11-01 운영 적용 완료**. 주의: banned_until='infinity'는 Supabase Auth가 500 오류를 냄 → 먼 미래 날짜 사용. 옛 비밀번호 로그인 = HTTP 400 user_banned 확인. **앱 1.4.0 대표 폰 설치 완료**(사용자 세션만으로 Realtime·고객 1463건 정상), 업데이트 파일 게시(758c825, `…/leadmaster-crm/app/version.json` versionCode 6, APK 200 OK). 새 버전 배포 = versionCode 올려 빌드 → `public/app/LeadMaster.apk`·`version.json` 교체 → push. 스크립트 `%TEMP%\lm-sqltest\prod_apply_012_011.mjs [--with-011]`.
- **2026-11-01 08:29 운영 적용(사용자 "모든 작업" 승인)**: 적용 전 백업 `D:\LeadMaster_Backup\20261101_0829_before_013_014`(public dump 1.7MB + 스키마), 013 + pg_cron 설치·`lm-auto-reclaim` 10분마다(실행 성공 확인), 014 + 본사 녹음 자동 업로드·AI 켬(보관 **7일**: 무료 플랜 파일 1GB), `recording-analyze` v1 배포(JWT 검증), 앱 1.5.0 대표 폰 설치 + `pm grant READ_MEDIA_AUDIO`(첫 동기화: 녹음 2개 확인, 리드 아님 1·짧음 1 → 업로드 0), 업데이트 파일 1.5.0 게시(9405eec, Pages·Vercel 모두 version.json 7). 연쇄 스크립트 `%TEMP%\lm-sqltest\ops_chain_ab.ps1`, 설치 `adb_install150.ps1`(LM_APK로 파일 지정).
- **2026-11-01 오전 마무리·배포 완료** (wip 브랜치 내용은 모두 main에 들어감):
  - **015 접근 기록** 운영 적용(점검 전부 통과, `prod_apply_015.mjs`; 표가 없을 때 count를 같은 문장에 쓰면 해석 오류 → 따로 확인하게 고침), pg_cron `lm-access-log-retention` 매일 03:20 KST 365일 지난 기록 삭제. 웹 3419fcf: `services/accessLog.ts`(넣기만, 1.5초 모아 보냄, 휴지통·복구·영구 삭제 여러 건은 한 줄, 같은 리드 10분 안 재열람은 한 번), 기록 위치 = 상세 열람(`CaseDetail` logCaseView), 엑셀 내보내기(`utils/xlsxExport.exportToExcel` 한 곳), 휴지통·복구·영구 삭제(`services/api.ts`), 녹음 재생(`CallRecordingsTab`). **엑셀 내보내기는 회사 관리자만**(버튼 숨김 + exportToExcel이 막음). 팀 관리 화면 "접근 기록" 패널(`components/team/AccessLogPanel.tsx`, 펼쳤을 때만 조회, 200건씩).
  - **016 AI 사용 기록·하루 상한** 운영 적용(`test_016.mjs staging|prod`, 스테이징 23·운영 21항목 통과): `ai_usage_logs`(함수만 씀), `org_ai_settings.daily_cap`(행 없으면 300, 0이면 AI 끔, 고객사 관리자는 못 바꿈), `get_ai_usage()`(관리자), `ai_usage_begin()`(service_role만, 회사별 잠금). Edge Function **`ai-proxy` v1 배포**(JWT 검증, task = case_summary 20MB·image_extract 10MB·import_ocr 15MB·receipt_text 5MB, 14MB 넘으면 Gemini Files API, 모델 env AI_MODELS 기본 3.1-flash-lite→3.5-flash-lite→3-flash-preview, 140초 안에 끝냄). 웹 2ef9be9: 브라우저 Gemini/Vision 호출 전부 `services/aiProxy.ts` callAi로(녹음 요약 generateAiSummary 형식 그대로, 이미지 명단 인식·이미지 가져오기·영수증 스캔 = Vision 대신 Gemini 글자 읽기 + 기존 parseReceiptText), 설정 → AI 설정은 키 입력 대신 안내 + 오늘 사용량, `vite.config` define·deploy.yml의 VITE_GEMINI_API_KEY 제거 → **번들에 Google 키 없음 확인**. settings 표의 geminiApiKey 값은 남아 있지만 안 씀(브라우저에 복사도 안 함). 예전 브라우저 키(…iTA)는 이제 안 쓰므로 나중에 사용자가 사용 중지해도 됨. 실제 로그인 사용자 호출은 아직 확인 못 함(사용자 확인 필요, 확인 = `ai_usage_logs`에 ok=true 줄).
  - **상세 화면 여백 정리** 웹 ef66b88: `components/case-detail/detailUi.tsx`(SectionCard·Field·Choice·FIELD_GRID = 카드 폭 기준 auto-fill 160px 칸·SPLIT_GRID), SmartInput `compact`(h-9), 정보 탭 오른쪽 칸 고정 폭(xl 340·2xl 380), 본문 폭 720px 이상이면 단계 카드 두 줄 배치(`index.css` `.lm-info-main` container query + grid-template-areas, HTML 순서 = 상담 순서 유지), 사전 고객 정보 한 줄 모음, 최초 등록일시 칸 없앰(카드 제목에 접수 시각), 정산 탭 = 배치 한 줄 + 계약·받을 수수료 나란히 + 입금 줄 여러 개. 미리보기(서버·로그인 없이 가짜 데이터): `npx vite --port 5199 --host 127.0.0.1` → `/leadmaster-crm/scripts/preview/detail-preview.html`(?tab=settlement·?dark=1·?house=자가). 측정(미리보기, 스크롤 높이): 정보 탭 2,992px → 1920폭 1,409 / 1440폭 1,707, 정산 탭 1,413 → 1920폭 스크롤 없음 / 1440폭 1,001.
  - **앱 1.5.1(versionCode 8, 커밋 919cb5a, 태그 v1.5.1)** `D:\LeadMaster_APK\LeadMaster_1.5.1.apk`(디버그 키 66b2246b 그대로), 업데이트 파일 게시(69da0bb, version.json 8). 통화가 끝나도 메모창이 열려 있거나 글이 있으면 유지(버블만 숨김, 저장·닫기 때 서비스 종료), `MemoDraftStore`(리드 ID 없으면 번호 키, 30일 정리), 다른 고객 통화가 오면 쓰던 글은 이전 고객 키로 보관, X = 저장/버리기/계속 쓰기 확인, 메모창 남은 중 새 통화면 접음. **대표 폰 설치는 못 함**(adb 연결 끊김) → 폰 앱 메뉴 업데이트 확인 또는 USB 연결 후 `adb_install150.ps1`(`$env:LM_APK`).
  - **정식 서명 키 생성**(아직 안 씀): 앱 폴더 `leadmaster-release.jks` + `keystore.properties`(git 제외 확인), 백업 `D:\LeadMaster_Backup\signing\`·`D:\안드로이드 스튜디오 작업\Config_Backup\`, 인증서 SHA-256 앞자리 7ee0d49ada13f630. `assembleRelease`만 이 키를 쓴다. 바꾸면 대표 폰은 지우고 다시 설치해야 함 → 고객사 첫 설치 전에 사용자와 시점 정하기. 비밀번호는 keystore.properties에만(출력 금지). `release_key151.ps1`은 키가 있으면 중단.
  - Vercel 새 주소도 69da0bb까지 이 PC에서 배포(`vc_deploy.ps1`, `LM_EXPECT_HEAD`).
- **013 리드 배분 시스템**(`supabase/migrations/013_lead_distribution.sql`, 스테이징 약 40항목 통과, **2026-11-01 운영 적용 완료**, 적용 스크립트 `%TEMP%\lm-sqltest\prod_apply_013.mjs [--with-cron]`): 회사별 `org_distribution_settings`(자동 배분 켜기, 방식 round_robin/balanced/weighted, 1인 하루 상한·진행 중 상한, 끝난 상태 목록, 자동 회수: N분(기본 1440)·회수 대상 상태(기본 신규접수)·reassign/unassign, 사용 중지 시 회수), `org_agent_distribution`(상담원별 받기·가중치 1~10·하루 상한), `case_assignment_logs`(사유 manual/auto/self/import/distribute/reclaim/auto_reclaim/transfer/disable, 함수가 `lm.assign_reason`으로 전달), `lead_import_batches`, cases.assigned_at·import_batch_id. 자동 배분은 INSERT 트리거(모든 유입 경로에 적용), 기본 꺼짐 → 본사 동작 그대로. 업로드 묶음은 distribution.mode='auto'일 때만 트리거 배분, 나머지는 업로드 후 `distribute_cases`. "손대지 않은 리드" = 배정 후 N분 + 상태 그대로 + 배정 이후 그 번호 통화·문자 기록 없음(communication_logs.phone_number는 숫자만, cases.phone은 ###-####-####). 자동 회수는 pg_cron 'lm-auto-reclaim' 10분마다 `run_auto_reclaim()` — **운영에 pg_cron 미설치(1.6.4 사용 가능)**. 웹: `services/distribution.ts`, `components/team/DistributionPanel.tsx`(규칙·상담원별 현황·회수·담당 변경, 013 전에는 "서버 업데이트 후" 안내만), `components/team/LeadUploadModal.tsx`(엑셀·CSV 열 고르기, 파일 안·회사 전체 중복 제외, 배분 none/auto/순번/균형/수량), 팀 화면 나눠주기(순번·균형·수량)·최근 배정 기록, `api.importCasesToBatch`(200건씩, 실패 표시, case_id 충돌 23505면 재시도 — `batchCreateCases`는 실패를 삼키므로 쓰지 않음).
- **014 통화 녹음 자동 업로드 + AI 채무 정리**(`supabase/migrations/014_call_recordings.sql`, 스테이징 34항목 통과, **2026-11-01 운영 적용 완료**, 스크립트 `%TEMP%\lm-sqltest\prod_apply_014.mjs [--enable-hq]`): `org_recording_settings`(auto_upload·auto_analyze 기본 꺼짐, min_duration_sec 40, retention_days 30, daily_analyze_cap 300, wifi_only), `call_recordings`(case_id, phone 숫자, user_id, direction, call_started_at, duration_sec, storage_path `{org}/{case}/{yyyyMMdd_HHmmss}_{user8}_{size}.m4a`, status uploaded/queued/processing/done/failed, summary, transcript jsonb, extracted jsonb(만원), model, tokens, applied_at, audio_deleted_at), 비공개 버킷 `call-recordings`(50MB, 오디오 mime만, storage.objects 정책: 경로 1칸=current_org_id, 2칸=can_access_case), RPC get_recording_config(앱용)·get_recording_usage(관리자)·mark_recording_applied. 사용자는 INSERT만(결과 칸은 null이어야), 수정은 함수(service_role)만. Edge Function `supabase/functions/recording-analyze`(미배포, JWT 검증 켬): 사용자 권한으로 녹음 확인 → 회사 하루 상한 → EdgeRuntime.waitUntil 백그라운드로 저장소에서 내려받아 Gemini(기본 `gemini-3.1-flash-lite` → 3.5-flash-lite → 3-flash-preview, env RECORDING_MODELS) responseSchema JSON(summary·transcript·debt.creditors·income·family·housing·assets·personal·credit_card·history·special_notes·next_action·customer_intent), 14MB 넘으면 Gemini Files API, 실행마다 보관 기간 지난 파일 20개 삭제. 키는 기존 GEMINI_API_KEY 비밀값(웹 키는 referrer 제한이라 서버에서 못 씀). 웹: `services/recordings.ts`, 리드 상세 탭 "통화 녹음·AI"(`components/case-detail/CallRecordingsTab.tsx`: 듣기 signed URL 1시간, AI 정리 보기, 대화록, 상담 정보에 반영 = 현재값↔AI값 체크 후 반영, 채무·재산은 추가, 메모 1건), 팀 관리 `components/team/RecordingSettingsPanel.tsx`. 앱 **1.5.0(versionCode 7, 커밋 68cc1b9, `D:\LeadMaster_APK\LeadMaster_1.5.0.apk`, 미설치·미게시)**: `RecordingSyncWorker`(통화 끝 20초 뒤 + 15분마다, MediaStore 오디오 중 통화 녹음 폴더/전화 앱 소유 파일, 파일 이름 번호·시각 → CallLog ±2분 → findCustomerByPhone(리드 아니면 안 올림) → Storage 업로드 → call_recordings INSERT → auto_analyze면 함수 호출, 설정 꺼짐이면 30분 캐시, 처음 켜면 24시간 전부터), 권한 안내 "통화 녹음 파일 읽기(음악 및 오디오)". 대표 폰 확인: 기본 전화 앱 = **T전화(com.skt.prod.dialer)**, 녹음 `Recordings/TPhoneCallRecords/{이름}_{번호}_{yyyyMMddHHmmss}.m4a`(MediaStore 792개, audio/mp4, is_recording=1, 약 1MB/분), 삼성 `Recordings/Call` 5개(9월 이후 없음). 비용 추정(3.1 Flash Lite $0.25/$1.50 per 1M): 3분 통화 1건 약 $0.003~0.005. 웹 ToastContext showToast를 useCallback으로 고정(예전엔 토스트마다 팀 화면이 서버를 다시 부름).
- **2026-11-01 핵심 화면 업그레이드**(설계·변경 내역·다음 단계: `docs/설계_핵심화면_업그레이드_v1.md`): 목록 빠른 보기(전체·오늘 할 일·내 담당·미배정)·담당자 필터·여러 건 선택(상태·배정·엑셀·휴지통)·지난 일정·쪽 크기·칸반 전체; `/new` = 빠른 등록 `pages/QuickNewCase.tsx`(번호→이름→사무실, 필수·중복 검사, Ctrl+Enter), 예전 화면 `/new/full`, `/new?leadId=`는 상세로; 상세 = 상담 화면(`CaseDetailHeader` 통화 작업대: 전화·문자 직접 발송·부재·다음 통화 예약·사무실 전달·상태·필수 확인 n/m·저장 상태, 신규 리드는 전화·문자 시 상담 시작), 정보 탭 한 줄 순서 + 진행률(`utils/intake.ts` getCheckProgress·getDebtSummary), 채무 합계·채무 바로 고치기; `useUpdateCaseMutation` 낙관적 반영 + 목록 캐시 해당 리드만 고침(mutationKey `updateCase`); 거래처 설정 `checkItems`(필수 확인 항목, `constants.CHECK_ITEMS`)·`aiClassificationGuide`·`vatMode`·`paymentTermDays`; 정산 첫 탭 **받을 돈**(`utils/settlement.ts` 단일 계산, `components/settlement/ReceivablesTab.tsx`, 받은 돈 = settings 키 `partnerCollections`, `services/settlementLedger.ts`, 월 정산서 글·엑셀). 점검 스크립트: `npx tsx scripts/settlement_check.ts`(16항목), `npx vite-node scripts/smoke_render.tsx`(화면 그리기). 글꼴 Pretendard. 화면 실제 확인은 로그인이 필요해 브라우저로는 못 함.
- recording-analyze(미배포)는 거래처 설정 연동: 요약 규칙·사무실 보고서(요약문 양식)·빠진 확인 항목·분류(분류 기준)·추천 절차 → `extracted.office_summary/missing_items/classification/case_type_suggestion`.
- **Vercel 새 계정 이전 2026-11-01 배포 완료**: 계정 `markjin9981` 팀 `markjin9981's projects`(team_mLANbcvDN3rjcCxVBgFlciGS, Hobby), 프로젝트 `leadmaster-crm`(prj_8VUqHEzPIpHdq0DlUDplc5FhQM53), 주소 **https://leadmastercrm.vercel.app**(+ leadmaster-crm-sooty.vercel.app). 환경변수 6개(VITE_*, Gemini 키는 Pages 번들과 같은 키)는 Vercel 프로젝트에 저장. Vercel GitHub 앱은 markjin9981 계정만 보여서 저장소(9981mark-hub) Git 연결 불가 → `.github/workflows/deploy-vercel.yml`(저장소 비밀값 `VERCEL_TOKEN` 있을 때만 동작, 프로젝트 전용 토큰은 사용자가 대시보드에서 만들어야 함: CLI 로그인 토큰으로는 "Cannot create tokens for this app"). 토큰 전에는 이 PC에서 배포: `%TEMP%\lm-sqltest\vc_deploy.ps1`(cwd=웹 폴더, `LM_EXPECT_HEAD`=커밋 앞자리, 깨끗한 clone → vercel pull → npm ci → `vc_prebuild.mjs`가 빌드하고 Build Output 직접 작성 → `deploy --prebuilt --prod`; 이 PC에서 `vercel build`는 spawn cmd.exe ENOENT로 실패). CLI 새 계정 로그인은 별도 폴더 `--global-config %TEMP%\lm-vercel`(기본 CLI 로그인은 마이김변 `mykim` 계정이라 건드리지 않음). 확인 `vc_verify.mjs <주소>`. 구글 로그인: 2026-11-01 사용자가 OAuth 클라이언트(프로젝트 번호 703402707746) 승인된 JavaScript 원본에 새 주소 추가 → 버튼 정상 확인. Gemini 브라우저 키(…iTA, 프로젝트 번호 403312185854 = `leadmastercrm`, 키 이름 "리드마스터 보안", Gemini+Cloud Vision 제한, 표준 키)는 새 주소 추가 불가: 구글이 Gemini를 서비스 계정 인증 키로 옮기는 중이라 콘솔이 저장을 막고 "인증 키가 필요한 API 삭제"만 제안(누르면 Gemini가 빠져 운영 AI 중단 — 누르지 말 것). 해결 후보: 브라우저 Gemini 호출을 서버(Edge Function) 경유로(권장, 기획서 P0 "AI 호출 서버 이전") 또는 AI 스튜디오 새 인증 키. 웹사이트 제한은 Referer를 속이면 통과됨(node로 확인) → 키가 공개 번들에 있는 것 자체가 위험. 옛 `mykim` 팀 `01_03-leadmaster-crm`(0103-leadmaster-crm-sigma.vercel.app, 환경변수 없음, 8/25 이후 배포 없음)은 **2026-11-01 삭제**(사용자 승인, 설정 백업 `D:\LeadMaster_Backup\vercel_old_mykim_202610312330`). mykim 팀의 다른 프로젝트(one, legal-crm, dist, document-accordion-ui)는 그대로. `vite.config.ts` base는 `VERCEL`이면 `/`.
- 앱 1.2.0(versionCode 3): `LeadMasterApplication`에서 `LeadMasterApi.init`, 웹이 `AndroidBridge.setAppSession(json)`으로 앱 전용 세션 전달(웹 `services/appBridge.ts`), 앱은 사용자 세션 우선·없으면 공용 계정. 사용자 세션일 때 pending_calls/pending_sms는 `target_user_id=나`만, 상담원은 배정 리드 번호의 통화·문자만 업로드(관리자는 전부). allowBackup=false.
- 2026-11-01 웹 1-B 1차 배포(594e246): `services/org.ts`(resolveOrg·초대 자동 수락·캐시 소유자 분리), AuthContext 로그인 = 회사 멤버십(확인 실패 시에만 allowedEmails로 대체), 상단 회사명·역할 배지, 상담원에게 정산·설정·통계 숨김+차단, Case.assignedUserId 매핑, ZOMBIE_NAMES 제거, 전화요청 정리는 본인 요청(requested_by)만, 마이페이지 이메일 추가 = 본사 admin 초대도 생성. 남은 1-B: 멤버 목록 RPC(007, DB 변경 승인 필요)→배정 UI·멤버 관리 화면, 웹훅 회사별 분리, 앱 사용자 로그인.
- 멀티테넌트 설계: `docs/설계_멀티테넌트_v1.md`, SQL `supabase/migrations/004~006`, 로컬 점검 `supabase/tests/multitenant_rls_test.mjs`(PGlite, 21항목 통과). 핵심: org_id 기본값 = `current_org_id()` → 기존 코드가 org_id 없이 INSERT해도 자기 회사로 저장. 본사 org id `00000000-0000-0000-0000-000000000001`.
- telegram-webhook 회사별 분리 버전 배포 완료(2026-11-01). 고객사 회사 생성은 여전히 사용자 확인 후.
- 확정(2026-11-01): **상담원은 관리자가 배정한 본인 리드만** 본다(`cases.assigned_user_id`, 상담원 직접 등록 시 자동 본인 배정, 넘기기 불가). 통화기록·전화요청·자동통화·피드백도 본인 것만. `2882a@naver.com` = 본사 admin. 앱 서비스 계정은 전환기간 admin. 로컬 점검 44항목 통과.
- 2026-11-01 운영 DB 백업: `D:\LeadMaster_Backup\20261101_0130_before_multitenant` (public 전체 dump, 스키마 SQL, auth.users, 정책 목록, 건수: cases 1463 / communication_logs 13886 / settings 17 / telegram_feedbacks 419). 고객 개인정보 포함, git·클라우드에 올리지 않는다. 도구: `D:\Tools\pgsql17\bin` (pg_dump 17.7), 접속 확인 스크립트는 `%TEMP%\lm-sqltest\dbping.mjs`.
- 운영 실제 상태(백업에서 확인): auth 사용자 3명(9981mark@gmail.com, beanhull@gmail.com, android-app), allowedEmails = [9981mark, beanhull]. `2882a@naver.com`은 미가입 → 004에서 본사 admin 초대로 생성. "Authenticated users can do all on …" 정책 때문에 아무 로그인 계정이나 전체 접근 가능했음 → `003b_close_any_login_access.sql` **2026-11-01 사용자가 운영 실행 완료**. 재점검: 열린 정책 0개, 모르는 구글 계정 0건, 9981mark·beanhull 전체, 앱 계정 필요한 테이블만.
- 계정: **9981mark@gmail.com = HOST(대표, owner·플랫폼 관리자)**, **beanhull@gmail.com = 대표 본인 서브계정(본사 admin 유지)**, 2882a@naver.com = 본사 admin(미가입, 초대로 생성).
- 스테이징: `leadmaster-staging` (eu-west-3). 2026-11-01 운영 구조 복원 + 003b + 가짜 데이터 + 004/005 적용, 실제 Supabase에서 35항목 통과(`%TEMP%\lm-sqltest\staging_test.mjs`, 재실행 시 organizations 있으면 중단). 테스트 고객사 '테스트고객사' 생성됨. Realtime publication은 스테이징에 복원 안 됨(웹 연결 시험 전 추가 필요). 실제 고객 데이터는 스테이징(EU)에 넣지 않는다. 접속 정보 `.env.local`의 `SUPABASE_STAGING_DB_URL`/`SUPABASE_STAGING_DB_PASSWORD`.
- 운영 DB: Postgres 17, 세션 풀러 호스트 `aws-1-ap-northeast-2.pooler.supabase.com:5432`, 사용자 `postgres.cenksfblktflfurxjmtv`. DB 비밀번호는 `.env.local`의 `SUPABASE_DB_PASSWORD`(사용자가 직접 입력, 채팅·로그에 출력 금지).

## 경로 (2026-10-31 확인)
- 웹 CRM: `D:\안티그래피티 작업\01_03-leadmaster-crm` (GitHub `9981mark-hub/leadmaster-crm`, 브랜치 `main`, 공개 저장소)
- 안드로이드 앱 원본: `D:\안드로이드 스튜디오 작업\Projects\LeadMasterApp` (git `master`, 원격 저장소 없음)
- `D:\안티그래피티 작업\LeadMasterApp` 는 파일 없는 빈 껍데기 폴더다. 작업하지 않는다.
- 2026-10-24 폴더 이동 때 `D:\안티그래피티 작업` 아래 여러 프로젝트가 빈 폴더만 남았다. CRM은 2026-10-31 GitHub에서 복원했다.
- 백업본: `D:\다운로드_전체백업\01_03-leadmaster-crm`, `D:\다운로드_전체백업\LeadMasterApp`. 2026-10-31 비교 결과 작업 폴더와 내용이 같다(CRM a187e0c, 앱 87123d5 + AndroidBridge.kt 미커밋 변경 동일). 백업본은 읽기 전용 참고로만 두고 수정하지 않는다.
- 마이김변(legal-crm, DB `xgmmv…`)과 리드마스터(DB `cenks…`)는 완전히 별개 서비스. 코드·DB·계정을 섞지 않는다.

## 인계서(2026-10-31) 검증 결과
- ExportCaseModal은 이미 구현·연결됨(`components/case-list/ExportCaseModal.tsx`, `pages/CaseList.tsx`). 2026-10-31 "상태변경일 기준" 추가(statusLogs 최신 changedAt, 없으면 등록일). 엑셀 날짜는 한국 시간 기준.
- 통화 종료 시 메모 팝업 유실: 사실. `PhoneMonitorService.hideAllOverlays()` → `FloatingButtonService.ACTION_HIDE` → `hideAllViews()`가 작성 중인 메모 창까지 제거.
- 녹음 자동 업로드: 앱에 없음. 웹에서 수동 업로드 → Apps Script → 구글 드라이브(`ANYONE_WITH_LINK` 공개 링크).
- AI 요약: `cases.ai_summary` 한 칸에 덮어씀. 특이사항 일부만 specialMemo로 누적. Gemini는 브라우저에서 직접 호출.
- 랜딩 리드: Apps Script `create_external`로 시트에 쌓임. 시트 → Supabase로 옮기는 코드는 레포에 없음(실제 경로 사용자 확인 필요).
- 수신 팝업 이전 고객 노출: PhoneNumberCache(callId·generation)로 일부 대응됨. 현재도 재현되는지 사용자 확인 필요.

## 배포
- 실제 운영: `main` push → GitHub Actions(`.github/workflows/deploy.yml`) → GitHub Pages `https://9981mark-hub.github.io/leadmaster-crm/` (vite `base: '/leadmaster-crm/'`). 앱 WebView도 이 주소를 연다.
- Vercel 새 주소 `https://leadmastercrm.vercel.app`(새 계정, 위 "Vercel 새 계정 이전" 참고)은 아직 보조 배포. 앱 WEB_BASE는 그대로 GitHub Pages. 옛 `0103-leadmaster-crm-sigma.vercel.app`은 앱이 외부 브라우저로 넘기는 도메인.
- GitHub push 계정은 `markjin9981` (`gh auth switch --user markjin9981`). `legal-crm` 계정으로는 403.
- 빌드 확인: `npx tsc --noEmit`, `npx vite build`. git 명령은 페이저 때문에 멈추므로 `$env:GIT_PAGER='cat'` 또는 `--no-pager`.

## 웹 구조 요약
- React 19 + Vite 6 + TS, HashRouter, React Query, Supabase(프로젝트 ref `cenksfblktflfurxjmtv`), Gemini.
- 핵심 파일: `services/api.ts`(로컬 캐시·동기화·CRUD), `services/supabase.ts`(DB 매핑·Realtime·pending_calls/pending_sms), `App.tsx`(라우트), `supabase/functions/telegram-webhook`(파트너 텔레그램 피드백 자동 분류·반영).
- 설정값 대부분(partners, statusStages, geminiApiKey 등)은 `settings` 테이블 key/value JSON.
- Egress(대역폭) 초과 이력 있음(2026-07). 전체 cases 재조회를 늘리는 변경은 피한다.

## 앱 ↔ 웹 연동 계약
- JS 인터페이스 `window.AndroidBridge`: isAndroidApp, makeCall, makeCallWithAccount, getPhoneAccounts, getPopupSettings, getAppTheme, setPopupTemplate, setFloatingButtonEnabled, getAvailableTemplates, setMissedCallConfig, openReceiptCamera, isReceiptCameraAvailable.
- 앱 → 웹 콜백: `window.onReceiptCameraResult(dataUrl|null)`. 정산 화면 영수증 스캔(OCR)용. 2026-10-31 웹 `ReceiptOcrSection`을 `AndroidBridge` + `onReceiptCameraResult`로 맞춤(옛 이름 `window.Android`/`onReceiptImageCaptured`도 호환). 사용자가 쓰는 기능이므로 유지.
- URL: `tel:`(다이얼러), `autocall:`(바로 발신).
- Supabase 경유: PC 클릭투콜 → `pending_calls` → 앱 폴링 발신. 문자 → `pending_sms`. 앱이 통화/문자 기록을 `communication_logs`에 업로드.

## 앱 빌드 주의
- 빌드 JDK는 17: `D:\안드로이드 스튜디오 작업\jdk17`. Android Studio 내장 jbr(Java 25)로는 Gradle 8.13이 실패한다.
- 서명: 이 PC의 `%USERPROFILE%\.android\debug.keystore`(SHA-256 `66b2246b…`)가 폰에 깔린 기존 APK와 같은 키. 사본 `D:\안드로이드 스튜디오 작업\Config_Backup\leadmaster-debug.keystore`. 다른 PC에서 빌드하면 이 사본을 복사해야 업데이트 설치가 된다.
- 배포할 때마다 `app/build.gradle.kts` versionCode를 1씩 올린다(2026-10-31 기준 2 / 1.1.0). release 서명은 `keystore.properties`가 있을 때만(선택).
- 2026-10-31 `.gitignore` 추가, build/.gradle/.idea/local.properties를 git 추적에서 뺐다(파일은 그대로).

## 동기화(Egress) 구조 (2026-10-31 변경)
- 첫 로딩·수동 새로고침·마지막 전체 동기화 후 6시간 경과 → 전체 동기화(`performBackgroundFetch`).
- 탭/앱 복귀, Realtime 재연결 → `performIncrementalFetch`: `cases.updated_at >= 마지막 조회 - 2분`만 받음. settings는 바뀐 key가 있을 때만 전체 settings 재조회.
- 증분 동기화는 `cases.updated_at` 갱신에 의존한다. 서버 쪽에서 cases를 고치는 코드(edge function, 앱)는 updated_at도 같이 써야 한다(트리거 `cases_updated_at`도 있음).
- Realtime(`app-realtime`)이 끊기면 지수 백오프로 실제 재구독(최대 5회).

## DB 보안(RLS) 현황 (2026-10-31 anon 키로 점검)
- anon으로 보이던 테이블: `pending_sms`(15건), `auto_dial_batches`(1건), `auto_dial_items`(206건, 고객명·번호). 나머지는 0건.
- 잠금 SQL: `supabase/migrations/003_lock_anon_tables.sql` (화이트리스트 로그인 사용자 + 앱 서비스 계정만 허용). **2026-11-01 운영 DB 실행 완료**, 재점검 결과 anon으로 모든 테이블 0건.
- 앱 `AutoDialWorker`는 서비스 계정 토큰을 쓰도록 바꿈(기존 anon 키 직접 사용). `PendingCallWorker`의 anon 전용 미사용 코드 삭제.

## 무료 체험 규칙 (2026-12-07 대표님 결정, DB 059)
- 체험 14일(`services/platform.ts` `TRIAL_DAYS`), `feature_permissions.trialExpiresAt` 있으면 체험·없으면 정기 구독. 만료 시 cron `lm-trial-expiry`(매시)가 회사 `suspended` + `suspendedReason='trial_expired'`(본사 제외). HOST만 `platform_extend_trial(회사, 주)`로 1주씩 연장(체험 만료 중지는 즉시 재개). 라이선스 저장은 `lm_write_org_permissions`(직접 UPDATE 금지).

## 일정(리마인더) 종류 규칙 (2026-12-07)
- 화면 묶음 `통화 · 미팅 · 입금 · 문자 · 기타`의 기준은 `utils/reminderType.ts` 하나. 일정을 보여주거나 거르는 코드는 `reminderCategory()`/`canonicalReminderType()`를 쓰고, 이름을 직접 비교하지 않는다.
- 저장은 `types.ts` `ReminderType` 표준 이름으로. 종류를 추가·변경하면 `utils/reminderType.ts`, `types.ts`, `supabase/functions/telegram-webhook`, `services/telegramFeedback.ts`를 함께 고친다 (서버 함수는 웹 파일을 import 못 함). 상세: `AI_COOPERATION_RULES.md` 3-4.

## 보안 규칙
- 키·비밀번호·토큰 값은 답변이나 로그에 그대로 쓰지 않는다(마스킹).

## 작업 진행 규칙 (2026-11-01 사용자 지정, 속도 우선)
- **묻지 않고 진행**: 스테이징 DB 작업, 내 PC 테스트, 문서·설계, 로컬 커밋.
- **진행 후 보고**: 웹 코드 수정 → `tsc`·`vite build` 통과 → GitHub push → 운영 사이트(GitHub Pages) 배포. 배포 후 무엇이 바뀌었는지와 확인할 점을 보고.
- **반드시 먼저 확인**: 운영 DB 변경(SQL 실행), 고객사 회사 생성, 앱(APK) 배포, 비용이 드는 작업, 되돌리기 어려운 작업.
- 사용자 확인을 기다리는 동안에도 확인이 필요 없는 다음 작업(웹 코드 준비 등)을 병행한다.

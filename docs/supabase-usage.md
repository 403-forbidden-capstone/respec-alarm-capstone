# Supabase 쓰임 재고표 (완결점 2-19)

목표: Supabase는 로그인 + DB만. 알람 · AI는 우리 서버에서 돌리고, Edge 사본은 지우지 않고 서버가 멈췄을 때의 비상용으로 남김.

- 기준: 본 레포 main `871c1e66` · 서버 레포 main `4481ee7` (2026-11-30)
- 지금 평소 길: 11/30 오후 확인값(함수 줄 21개 중 `server` 20 · `timetable-extract`만 `edge`, 작업 `wake-check` = `shadow`)과 11/29 21:01 전환 기록(작업 `alarm-roll` · `suggestion-generate` = `server`). 이 문서를 만들며 운영 DB는 읽지 않음
- 서버가 멈추면: `server` 줄은 `get_server_routes()` · `run_job`이 Edge로 돌림 (`edge_fallback` 기본값 true, 마이그레이션에서 false로 바꾼 줄 없음)
- 서버 길의 조건: 앱 빌드에 `EXPO_PUBLIC_API_BASE_URL`이 있어야 함 (`mobile/.env.production`, 웹 · APK). 표를 못 읽으면 전부 Edge
- 비밀값 · 버킷은 코드에서 읽는 이름 기준. 실제 프로젝트에 설정된 목록은 대시보드에서 확인

## 분류

- 남김: 목적에 남는 것 (DB · 실시간 · Supabase 기본)
- 비상용: 남김. 평소에는 서버가 하고, Edge 사본 · 비밀값 · cron을 서버가 멈춘 때를 위해 둠
- 서버로: 아직 Edge가 평소 길
- 지움 후보: 표시만. 지우지 않음

## 재고표

근거 경로 줄임: `mig/` = `supabase/migrations/`(파일 이름 앞 시각), `fn/` = `supabase/functions/`, `app/` = `mobile/src/`, `native/` = `mobile/modules/alarm-core/android/src/main/java/expo/modules/alarmcore/`.

| 종류 | 이름 | 지금 평소 길 | 앱 직접 호출 | 분류 | 근거 |
|---|---|---|---|---|---|
| 함수 | `alarm-suggest` | server | JS (웹 · 폰) | 비상용 | `app/features/alarm/realPlan.ts` · `mig/20261114100000` |
| 함수 | `alarm-commit` | server | JS | 비상용 | `app/features/alarm/realPlan.ts` |
| 함수 | `appointment-edit` | server | JS | 비상용 | `app/features/alarm/realEdit.ts` |
| 함수 | `alarm-roll` | server | JS + cron | 비상용 | `app/lib/alarmSync/index.ts` |
| 함수 | `suggestion-generate` | server (작업 줄) | 없음 (cron) | 비상용 | `mig/20261112090000` · `mig/20261114100000` |
| 함수 | `suggestion-apply` | server | JS | 비상용 | `app/features/records/real.ts` · `mig/20261129235500` |
| 함수 | `wake-check` | **edge** (작업 `shadow` = 서버는 세기만) | 없음 (cron) | 서버로 | `mig/20261015000200` · 서버 `docs/sql/wake-check_전환.sql` |
| 함수 | `place-search` | server (못 쓰면 앱이 그 자리에서 Edge) | JS | 비상용 | `app/features/alarm/realPlan.ts` · `app/lib/edge.ts` |
| 함수 | `place-reverse` | server (위와 같음) | JS | 비상용 | 위와 같음 |
| 함수 | `notify` | server | JS | 비상용 | `app/features/social/real/push.ts` · `wake.ts` |
| 함수 | `account-delete` | server | JS | 비상용 | `app/features/account/api.ts` |
| 함수 | `briefing-device` | server | JS (폰 APK만) | 비상용 | `app/lib/alarmSync/briefingDevice.ts` |
| 함수 | `alarm-events-device` | server ※ | 네이티브 (DeviceRoutes) | 비상용 | `native/DeviceUploadRules.kt` · `native/DeviceRoutes.kt` |
| 함수 | `alarm-briefing-device` | server ※ | 네이티브 (DeviceRoutes) | 비상용 | 위와 같음 |
| 함수 | `group-status-device` | server ※ | 네이티브 (DeviceRoutes) | 비상용 | 위와 같음 |
| 함수 | `alarm-briefing` | server | JS | 비상용 | `app/lib/alarmSync/briefing.ts` · `mig/20261130011500` |
| 함수 | `voice-session` | server | JS | 비상용 | `app/features/voice/real.ts` |
| 함수 | `voice-turn` | server | JS | 비상용 | `app/features/voice/real.ts` |
| 함수 | `voice-commit` | server | JS + cron | 비상용 | `app/features/voice/real.ts` |
| 함수 | `voice-live-token` | server | JS | 비상용 | `app/features/voice/api.ts` |
| 함수 | `routine-live-token` | server | JS | 비상용 | `app/features/routine/real.ts` |
| 함수 | `weekly-summary` | server | JS | 비상용 | `app/features/records/real.ts` |
| 함수 | `timetable-extract` | **edge** | JS | 서버로 | `app/features/onboarding/photoApi.ts` · 서버 구현 있음, Anthropic 키 401로 대기 |
| 함수 | `alarm-suggest-ml-test` | edge (스위치 줄 없음) | 없음 | 지움 후보 | `fn/alarm-suggest-ml-test/index.ts` (시험 전용, 앱이 안 부름) |
| cron | `wake-check` (5분) | edge (`shadow`) | — | 서버로 | `mig/20261114100000` `run_job` |
| cron | `alarm-roll` (5분) | server (서버 성공 기록이 없으면 Edge) | — | 비상용 | `mig/20261114100000` · `mig/20261129120000` |
| cron | `suggestion-generate` (18:00 KST) | server | — | 비상용 | `mig/20261114100000` |
| cron | `suggestion-generate-safety` (18:15 KST) | server가 못 했으면 Edge | — | 비상용 | `mig/20261114100000` |
| cron | `voice-auto-commit` (10분, 작업 `voice-commit`) | **확인 필요** (추가 때 `edge`, 바꾼 기록을 못 찾음) | — | 확인 뒤 | `mig/20261130011500` |
| cron | `friend-requests-expire` (5분) | DB 안 | — | 남김 | `mig/20261108180042` |
| cron | `friend-records-purge` (03:00 KST) | DB 안 | — | 남김 | `mig/20261109040000` |
| cron | `request-keys-purge` (03:30 KST) | DB 안 (서버의 중복 막는 키 청소) | — | 남김 | `mig/20261115120000` |
| cron | `server-health` (1분) | DB 안 → 서버 `/health` | — | 남김 (넘김 판정) | `mig/20261129120000` · `mig/20261130113000` |
| 비밀값 | `SUPABASE_URL` · `SUPABASE_ANON_KEY` · `SUPABASE_SERVICE_ROLE_KEY` · `SUPABASE_PUBLISHABLE_KEYS` · `SUPABASE_SECRET_KEYS` | Supabase가 넣어 줌 (함수 24개) | — | 남김 | `fn/_shared/env.ts` |
| 비밀값 (Vault) | `project_url` · `service_role_key` | `run_job`이 Edge를 부를 때 | — | 비상용 | `mig/20261015000200` |
| 비밀값 | `KAKAO_REST_API_KEY` | 서버 env (장소 · 알람 함수 6개) | — | 비상용 | `fn/place-search/index.ts` 외 5 |
| 비밀값 | `EXPO_ACCESS_TOKEN` (선택) | `wake-check`는 Edge가 평소 길, `notify` · `appointment-edit`는 서버 | — | 남김 | `fn/wake-check/index.ts` 외 2 |
| 비밀값 | `GEMINI_API_KEY` · `GEMINI_TEXT_MODEL` | 서버 env (Gemini를 쓰는 함수 8개) | — | 비상용 | `fn/_shared/ai/gemini.ts` 외 |
| 비밀값 | `AI_LIMIT_RPM` · `AI_LIMIT_TPM` · `AI_LIMIT_RPD` · `AI_LIMIT_CONCURRENCY` · `AI_PARALLEL_PREVIEW` · `AI_LOG_IO_USER_IDS` (모두 선택) | 서버 env | — | 비상용 | `fn/_shared/ai/quota.ts` · `fn/voice-turn/index.ts` |
| 비밀값 | `ANTHROPIC_API_KEY` · `ANTHROPIC_MODEL` | Edge (`timetable-extract`) | — | 서버로 | `fn/_shared/ai/anthropic.ts` |
| 비밀값 | `PREPARE_ML_URL` · `PREPARE_ML_API_TOKEN` · `PREPARE_ML_ENABLED` · `PREPARE_ML_ALLOWED_USER_IDS` · `PREPARE_ML_CODEBOOK_VERSION` | 서버: 주소 · 토큰만 env, 나머지는 표 `server_settings` | — | 비상용 | `fn/_shared/plan.ts` |
| 비밀값 | `PURE_PREP_APPLY_ENABLED` · `PURE_PREP_ALLOWED_USER_IDS` · `PURE_PREP_HISTORY_ENABLED` | 서버: `HISTORY`만 env, 나머지는 `server_settings` | — | 비상용 | `fn/_shared/plan.ts` · `.github/workflows/pure-prep-demo-pilot.yml` |
| 비밀값 | `PURE_PREP_SURVEY_V2_PILOT_ENABLED` · `_URL` · `_API_TOKEN` · `_ALLOWED_USER_IDS` · `_ALLOW_ALARM` | 서버는 같은 시험을 `server_settings`(`pure_prep_survey_*`) + `PREPARE_ML_URL`로 켬 | — | 비상용 | `fn/_shared/pure-prep-shadow.ts` · 서버 `api/app/shared/survey_pure_prep.py` |
| 비밀값 | `PURE_PREP_SHADOW_ENABLED` · `_URL` · `_API_TOKEN` · `_ALLOWED_USER_IDS` · `_ALLOW_DISMISS_PROXY` | Edge에만 있는 실험 (서버에 없음) | — | 지움 후보 (예측 담당 확인) | `fn/_shared/pure-prep-shadow.ts` |
| 비밀값 | `PURE_PREP_MODEL_LIVE_ENABLED` · `_URL` · `_API_TOKEN` · `_ALLOWED_USER_IDS` · `_ALLOW_PROXY` | Edge에만 있는 길 (서버에 없음) | — | 지움 후보 (예측 담당 확인) | `fn/_shared/pure-prep-shadow.ts` |
| 비밀값 | `PREPARE_ML_TEST_ENABLED` · `PREPARE_ML_TEST_USER_IDS` | Edge 시험 함수만 | — | 지움 후보 | `fn/alarm-suggest-ml-test/index.ts` |
| Storage | 버킷 없음 | — | 없음 | 해당 없음 | 마이그레이션 · 앱 · 함수에 쓰는 곳 없음 (`supabase/config.toml`의 `[storage]`는 로컬 설정) |
| Realtime | 비공개 채널 `group:<id>:wake` (broadcast) | DB 함수가 `realtime.send` → 앱이 받음 | JS | 남김 | `app/lib/realtime.ts` · `mig/20261015000100` 이후 |
| Realtime | 표 변경 구독 `decision_comments` · `decision_votes` · `decision_states` | DB publication `supabase_realtime` | 웹 `/decisions` (앱 화면 아님) | 남김 (팀 페이지를 안 쓰면 지움 후보) | `mobile/public/decisions/index.html` · `mig/20261013000000` · `mig/20261013000100` |

※ 네이티브 기기 길 3개는 `server_routes`를 따르는 APK(#685 이후)에서, 앱이 24시간 안에 넘긴 값이 있을 때만 서버로 감. 서버를 못 쓰면 그 자리에서 Edge. 그 전 APK는 늘 Edge.

## 합계

- 함수 24: 비상용 21 · 서버로 2 · 지움 후보 1
- cron 9: 비상용 3 · 남김 4 · 서버로 1 · 확인 뒤 1

## "로그인 + DB만"까지 남은 것

- `wake-check`: `shadow` → `server` (서버 레포 `docs/sql/wake-check_전환.sql`의 순서)
- `timetable-extract`: 서버 Anthropic 키 확인 뒤 `server`
- 네이티브 기기 길: 새 APK가 깔려야 서버로 감

## 확인 필요

- 작업 `voice-commit`의 지금 `mode`. 운영 SQL 편집기에서 읽기:

  ```sql
  select kind, name, mode, edge_fallback from public.server_routes order by kind, name;
  ```

- 비상용으로 넘어갔을 때의 예측 설정: Edge는 비밀값(env), 서버는 `server_settings` 표를 읽음 → 두 값이 다르면 같은 계정의 준비시간이 달라질 수 있음
- `PURE_PREP_SHADOW_*` · `PURE_PREP_MODEL_LIVE_*`를 아직 쓰는지. 알람 함수의 평소 길이 서버라 값이 있어도 평소에는 안 돎 (`supabase/functions/.env.example`에도 없음)
- 대시보드의 실제 비밀값 이름 · Storage 버킷 목록이 이 표와 같은지

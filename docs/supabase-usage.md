# Supabase 쓰임 재고표 (완결점 2-19)

목표: Supabase는 로그인 + DB만. 알람 · AI는 우리 서버에서 돌리고, Edge 사본은 지우지 않고 서버가 멈췄을 때의 비상용으로 남김.

- 기준: 본 레포 main `871c1e66` · 서버 레포 main `4481ee7` (2026-11-30)
- 지금 평소 길: **운영 DB를 읽은 값이 아니라 전달받은 값.** 11/30 오후 확인값(함수 줄 21개 중 `server` 20 · `timetable-extract`만 `edge`, 작업 `wake-check` = `shadow`)과 11/29 21:01 전환 기록(작업 `alarm-roll` · `suggestion-generate` = `server`)
- 계정 예외: 시연 계정 demo-me는 `alarm-suggest` · `alarm-commit` · `appointment-edit` · `alarm-roll`의 앱 호출이 표와 상관없이 **늘 Edge** (`mig/20261123040000`, `mig/20261129120000`에도 유지)
- 서버가 멈추면: `server` 줄은 `get_server_routes()` · `run_job`이 Edge로 돌림 (`edge_fallback` 기본값 true, 마이그레이션에서 false로 바꾼 줄 없음). 운영 `server_health`의 `enabled` · `probe_url`이 있어야 돌고(읽지 않음), `/health`가 답하는 동안의 오류 · 느림은 자동으로 안 넘어감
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
| 함수 | `alarm-suggest` | server (demo-me는 edge) | JS (웹 · 폰) | 비상용 | `app/features/alarm/realPlan.ts` · `mig/20261114100000` |
| 함수 | `alarm-commit` | server (demo-me는 edge) | JS | 비상용 | `app/features/alarm/realPlan.ts` |
| 함수 | `appointment-edit` | server (demo-me는 edge) | JS | 비상용 | `app/features/alarm/realEdit.ts` |
| 함수 | `alarm-roll` | server (demo-me는 edge) | JS + cron | 비상용 | `app/lib/alarmSync/index.ts` |
| 함수 | `suggestion-generate` | server (작업 줄) | 없음 (cron) | 비상용 | `mig/20261112090000` · `mig/20261114100000` |
| 함수 | `suggestion-apply` | server | JS | 비상용 | `app/features/records/real.ts` · `mig/20261129235500` |
| 함수 | `wake-check` | **edge** (작업 `shadow` = 서버는 세기만) | 없음 (cron) | 서버로 | `mig/20261015000200` · 서버 `docs/sql/wake-check_전환.sql` |
| 함수 | `place-search` | server (못 쓰면 앱이 그 자리에서 Edge) | JS | 비상용 | `app/features/alarm/realPlan.ts` · `app/lib/edge.ts` |
| 함수 | `place-reverse` | server (위와 같음) | JS | 비상용 | 위와 같음 |
| 함수 | `notify` | server | JS | 비상용 | `app/features/social/real/push.ts` · `wake.ts` |
| 함수 | `account-delete` | server | JS | 비상용 | `app/features/account/api.ts` |
| 함수 | `briefing-device` | server | JS (폰 APK만) | 비상용 | `app/lib/alarmSync/briefingDevice.ts` |
| 함수 | `alarm-events-device` | **edge** ※ (표는 server) | 네이티브 | 서버로 | `native/DeviceUploadRules.kt` · `native/DeviceRoutes.kt` |
| 함수 | `alarm-briefing-device` | **edge** ※ (표는 server) | 네이티브 | 서버로 | 위와 같음 |
| 함수 | `group-status-device` | **edge** ※ (표는 server) | 네이티브 | 서버로 | 위와 같음 |
| 함수 | `alarm-briefing` | server | JS | 비상용 | `app/lib/alarmSync/briefing.ts` · `mig/20261130011500` |
| 함수 | `voice-session` | server | JS | 비상용 | `app/features/voice/real.ts` |
| 함수 | `voice-turn` | server | JS | 비상용 | `app/features/voice/real.ts` |
| 함수 | `voice-commit` | server (cron 길은 아래 작업 줄) | JS + cron | 비상용 | `app/features/voice/real.ts` |
| 함수 | `voice-live-token` | server | JS | 비상용 | `app/features/voice/api.ts` |
| 함수 | `routine-live-token` | server | JS | 비상용 | `app/features/routine/real.ts` |
| 함수 | `weekly-summary` | server | JS | 비상용 | `app/features/records/real.ts` |
| 함수 | `timetable-extract` | **edge** | JS | 서버로 | `app/features/onboarding/photoApi.ts` · 서버 구현 있음. 시험에 쓴 Anthropic 키가 401이라 서버의 성공 길은 미확인 |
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
| 비밀값 (서버 env) | `SUPABASE_URL` · `SUPABASE_SECRET_KEY` · `SUPABASE_PUBLISHABLE_KEY` | 서버가 로그인 확인 · DB에 붙을 때 | — | 남김 | 서버 `api/app/core/config.py` |
| 비밀값 (Vault) | `project_url` · `service_role_key` | `run_job`이 Edge를 부를 때 (`wake-check`의 평소 길 포함) | — | 서버로 (전환 뒤 비상용) | `mig/20261015000200` |
| 비밀값 | `KAKAO_REST_API_KEY` | 서버 env (장소 · 알람 함수 6개) | — | 비상용 | `fn/place-search/index.ts` 외 5 |
| 비밀값 | `EXPO_ACCESS_TOKEN` (선택) | `wake-check`는 Edge가 평소 길, `notify` · `appointment-edit`는 서버 | — | 서버로 (전환 뒤 비상용) | `fn/wake-check/index.ts` 외 2 |
| 비밀값 | `GEMINI_API_KEY` · `GEMINI_TEXT_MODEL` | 서버 env (Gemini를 쓰는 함수 8개, 서버에는 선택 `GEMINI_FALLBACK_MODEL`도) | — | 비상용 | `fn/_shared/ai/gemini.ts` 외 |
| 비밀값 | `AI_LIMIT_RPM` · `AI_LIMIT_TPM` · `AI_LIMIT_RPD` · `AI_LIMIT_CONCURRENCY` · `AI_PARALLEL_PREVIEW` · `AI_LOG_IO_USER_IDS` (모두 선택) | 서버 env | — | 비상용 | `fn/_shared/ai/quota.ts` · `fn/voice-turn/index.ts` |
| 비밀값 | `ANTHROPIC_API_KEY` · `ANTHROPIC_MODEL` | Edge (`timetable-extract`) | — | 서버로 | `fn/_shared/ai/anthropic.ts` |
| 비밀값 | `PREPARE_ML_URL` · `PREPARE_ML_API_TOKEN` · `PREPARE_ML_ENABLED` · `PREPARE_ML_ALLOWED_USER_IDS` · `PREPARE_ML_CODEBOOK_VERSION` | 서버: 주소 · 토큰만 env, 나머지는 표 `server_settings` | — | 비상용 | `fn/_shared/plan.ts` |
| 비밀값 | `PURE_PREP_APPLY_ENABLED` · `PURE_PREP_ALLOWED_USER_IDS` · `PURE_PREP_HISTORY_ENABLED` | 서버: `HISTORY`만 env, 나머지는 `server_settings` / demo-me의 앱 호출은 이 비밀값 | — | 비상용 | `fn/_shared/plan.ts` · `.github/workflows/pure-prep-demo-pilot.yml` |
| 비밀값 | `PURE_PREP_SURVEY_V2_PILOT_ENABLED` · `_URL` · `_API_TOKEN` · `_ALLOWED_USER_IDS` · `_ALLOW_ALARM` | 서버의 비슷한 시험은 조건이 다름: `pure_prep_apply_*` 허용을 먼저 통과 + `pure_prep_survey_*` · `prepare_ml_codebook_version`(표) + `PREPARE_ML_URL` · `_API_TOKEN`. Edge는 허용 계정 정확히 1개 + `MODEL_LIVE` 꺼짐이고 `APPLY` 값은 안 봄 | — | 비상용 | `fn/_shared/pure-prep-shadow.ts` · 서버 `api/app/shared/survey_pure_prep.py` |
| 비밀값 | `PURE_PREP_SHADOW_ENABLED` · `_URL` · `_API_TOKEN` · `_ALLOWED_USER_IDS` · `_ALLOW_DISMISS_PROXY` | Edge에만 있음 (서버에 없음). demo-me의 앱 호출에서는 조건이 맞으면 돎 | — | 확인 뒤 (지움 후보) | `fn/_shared/pure-prep-shadow.ts` |
| 비밀값 | `PURE_PREP_MODEL_LIVE_ENABLED` · `_URL` · `_API_TOKEN` · `_ALLOWED_USER_IDS` · `_ALLOW_PROXY` | Edge에만 있음 (서버에 없음). demo-me의 앱 호출에서는 조건이 맞으면 돎 | — | 확인 뒤 (지움 후보) | `fn/_shared/pure-prep-shadow.ts` |
| 비밀값 | `PREPARE_ML_TEST_ENABLED` · `PREPARE_ML_TEST_USER_IDS` | Edge 시험 함수만 | — | 지움 후보 | `fn/alarm-suggest-ml-test/index.ts` |
| Storage | 버킷 없음 | — | 없음 | 해당 없음 | 마이그레이션 · 앱 · 함수에 쓰는 곳 없음 (`supabase/config.toml`의 `[storage]`는 로컬 설정) |
| Realtime | 비공개 채널 `group:<id>:wake` (broadcast) | DB 함수가 `realtime.send` → 앱이 받음 | JS | 남김 | `app/lib/realtime.ts` · `mig/20261015000100` 이후 |
| Realtime | 표 변경 구독 `decision_comments` · `decision_votes` · `decision_states` | DB publication `supabase_realtime` | 웹 `/decisions` (앱 화면 아님) | 남김 (팀 페이지를 안 쓰면 지움 후보) | `mobile/public/decisions/index.html` · `mig/20261013000000` · `mig/20261013000100` |

※ 네이티브가 `server_routes`를 따르는 것은 #685(11/30) 이후에 만든 APK부터. 마지막 릴리즈 `v0.1.0`(11/27)에는 그 코드가 없어 늘 Edge. 새 APK에서는 앱이 24시간 안에 넘긴 값이 있을 때만 서버, 서버를 못 쓰면 그 자리에서 Edge.

## 합계

- 함수 24: 비상용 18 · 서버로 5 · 지움 후보 1
- cron 9: 비상용 3 · 남김 4 · 서버로 1 · 확인 뒤 1

## "로그인 + DB만"까지 남은 것

- `wake-check`: `shadow` → `server`. 서버 문서 `docs/wake-check_전환_준비.md`의 판단은 "지금 바로는 넘기지 않음". 11/30 오후 기록의 남은 순서: 서버의 정시 실행 고침 → 배포 → 24시간 대조 → 전환 승인. 서버 Expo 토큰은 같은 기록에서 불필요로 확인(서버 문서에는 미확인으로 남아 있음)
- 작업 `voice-commit`: 아래 확인 결과가 `edge`면 `server`로
- `timetable-extract`: 서버 Anthropic 키로 성공하는지 확인한 뒤 `server`
- 네이티브 기기 함수 3개: #685가 든 APK를 새로 릴리즈 · 설치
- demo-me 예외: 시연이 끝나면 없앨지 결정 (없애는 것은 마이그레이션)

## 확인 필요

- 작업 `voice-commit`의 지금 `mode`와 자동 넘김 상태. 운영 SQL 편집기에서 읽기:

  ```sql
  select kind, name, mode, edge_fallback from public.server_routes order by kind, name;
  select target, enabled, probe_url is not null as has_probe_url, state from public.server_health order by target;
  ```

- 예측 설정의 원천: Edge는 비밀값(env), 서버는 `server_settings` 표. demo-me는 평소에도 앱 호출은 Edge, 예약 `alarm-roll`은 서버라 두 값이 다르면 결과가 갈림. 비상용으로 넘어갈 때도 같음
- `PURE_PREP_SHADOW_*` · `PURE_PREP_MODEL_LIVE_*`를 demo-me에서 아직 쓰는지 (`supabase/functions/.env.example`에는 없음)
- 대시보드의 실제 비밀값 이름 · Storage 버킷 목록이 이 표와 같은지

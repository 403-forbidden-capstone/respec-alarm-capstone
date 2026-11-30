-- 서버 자동 넘김(E4, 20261129120000_server_auto_failover.sql) 운영 조작 — 마이그레이션 아님, Supabase 대시보드 → SQL Editor에서 필요한 블록만 실행
-- 자동 넘김: 1분마다 DB가 서버 /health를 GET(api) · 스케줄러 하트비트를 봄(scheduler). 5번 중 3번 실패 → down, 5번 연속 성공 → up
--   api down       get_server_routes()가 Edge 사본이 있는 함수(edge_fallback = true)를 edge로 → 앱은 1분 안에 Edge
--   scheduler down run_job이 server 짧은 주기 작업(wake-check · alarm-roll · voice-commit)을 바로 Edge로
-- 이 파일의 어떤 블록도 server_routes의 mode(전환 · 되돌리기)를 안 바꿈 — 그것은 supabase/README.md "서버 전환 스위치"


-- ① 지금 상태 · 최근 넘김 기록 (읽기만)
select target, enabled, state, recent, last_detail, last_ok_at, changed_at, probe_url from public.server_health order by target;
select at, target, from_state, to_state, recent, detail from public.server_health_events order by at desc limit 20;
select jobname, schedule, command, active from cron.job where jobname = 'server-health';


-- ② 자동 넘김 끄기 (= 이 기능 이전 동작: 표 값 그대로). 상태 · 기록은 남음
-- update public.server_health set enabled = false;
-- update public.server_health set enabled = false where target = 'api';        -- 앱 함수 넘김만 끄기
-- 다시 켜기 — 끌 때 down이었으면 켜자마자 넘김이 다시 먹으므로, 지금 서버가 살아 있으면 관찰을 처음부터 시작 (남은 확인 요청 번호도 지움 — 옛 응답을 읽지 않게)
-- update public.server_health set enabled = true, state = 'up', recent = '', probe_id = null, probe_at = null;


-- ③ 확인 주소 넣기 · 바꾸기 — 운영 값이 들어가는 곳은 여기 하나 (마이그레이션 기본값 없음, 20261130113000)
--   새 운영 프로젝트를 세우거나 서버 주소가 바뀌면 실행: 앱 빌드의 EXPO_PUBLIC_API_BASE_URL과 같은 서버의 /health. 비우면 api는 관찰 안 함(= api 넘김 꺼짐)
--   로컬 · 시험 DB에는 운영 주소를 넣지 않음 (남아 있으면 비우기: set probe_url = null)
-- 주소를 다시 넣을 때도 관찰을 처음부터 (주소를 비우기 전 down이었으면 넣자마자 넘김이 다시 먹음)
-- update public.server_health set probe_url = 'https://api.respecalarm.com/health', state = 'up', recent = '', probe_id = null, probe_at = null where target = 'api';

-- ③-2 확인 주소 비우기 — 로컬 · 시험 DB만. 운영에서는 위 줄과 같이 실행하지 않음(api 넘김이 꺼짐)
-- update public.server_health set probe_url = null, state = 'up', recent = '', probe_id = null, probe_at = null where target = 'api';


-- ④ 서버에만 있는 함수 넣기 (Edge 사본 없음 — 넘기지 않음, mode는 server만 됨)
-- insert into public.server_routes (kind, name, mode, edge_fallback) values ('function', '<함수 이름>', 'server', false);


-- ⑤ 확인 cron까지 완전히 멈추기 (서버에 1분마다 GET도 안 보냄). 다시: cron.schedule 한 줄
-- update public.server_health set enabled = false;
-- select cron.unschedule('server-health');
-- select cron.schedule('server-health', '* * * * *', $cmd$select private.check_server_health()$cmd$);

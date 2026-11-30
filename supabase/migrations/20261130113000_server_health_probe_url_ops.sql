-- =====================================================================
-- 서버 확인 주소(server_health.probe_url)는 운영 설정으로만 — 로컬 · 시험 DB가 운영 서버를 부르지 않게
--   20261129120000이 api 줄에 운영 주소(/health)를 기본값으로 넣어, 새로 만든 DB(로컬 supabase start · 시험 DB)도
--   1분마다 운영 서버를 GET하고 그 결과로 get_server_routes()를 바꿈.
--   main에 들어간 마이그레이션은 고치지 않으므로 여기서 비움. 비우면 api는 관찰 안 함(= api 자동 넘김 꺼짐).
--   서버를 쓰는 DB(운영)는 그대로 둠 — 구분: 서버 스케줄러가 남긴 기록(server_heartbeat.alive_at)이 한 번이라도 있음.
--   새 DB에는 줄만 있고 기록이 없음(20261114100000). 값을 넣는 곳은 ops/server-failover.sql ③ 하나.
-- =====================================================================

update public.server_health
   set probe_url = null, state = 'up', recent = '', probe_id = null, probe_at = null
 where target = 'api'
   and not exists (select 1 from public.server_heartbeat where alive_at is not null);

comment on column public.server_health.probe_url is 'api만. 서버 /health 주소 — 운영 값은 ops/server-failover.sql ③으로만 넣음(마이그레이션 기본값 없음). 비우면 api는 관찰 안 함';

-- 서버 전환 스위치(M1) 원복 — pg_cron 명령을 M1 이전 모양으로 되돌림 (운영 조작 · 마이그레이션 아님)
-- 언제: M1 적용 뒤 30분 안에 net._http_response에 wake-check · alarm-roll 200이 안 보일 때 등 (서버_완결점 10절)
-- 어디서: Supabase 대시보드 → SQL Editor에 통째로 붙여 실행. 여러 번 실행해도 같은 결과
-- 효과: wake-check · alarm-roll · suggestion-generate가 private.invoke_edge_function(이름)을 바로 부름 = M1 이전과 똑같음. 제안 안전망 cron(18:15 KST)은 지움
-- 안 지우는 것: 표 server_routes · server_route_users · server_heartbeat, 함수 get_server_routes · private.run_job (추가만 한 것이라 둬도 해롭지 않음)
-- voice-auto-commit · friend-requests-expire · friend-records-purge는 M1이 안 건드렸으므로 여기서도 안 건드림
--   (voice-auto-commit은 20261130011500부터 run_job('voice-commit') — 아래 '전부 edge' 한 줄을 하면 Edge를 부름)
-- 먼저: 서버 스케줄러가 돌고 있으면(server_routes 작업 줄이 shadow · server) 이 SQL 전에 아래 한 줄로 전부 edge로 — 안 하면 pg_cron이 Edge를 부르는 동안 서버도 같은 일을 함
--   update public.server_routes set mode = 'edge' where mode <> 'edge' and edge_fallback;   -- edge_fallback = false(서버에만 있는 함수)는 edge로 못 돌림 (20261129120000)
-- 끝에 cron.job 목록을 보여 줌: 같은 jobname이 username 다르게 두 줄이면 교체가 아니라 추가된 것 (pg_cron은 jobname + username 쌍으로 찾음) → 알림
-- 다시 적용: server-switch-reapply.sql

select cron.schedule('wake-check', '*/5 * * * *', $cmd$select private.invoke_edge_function('wake-check')$cmd$);
select cron.schedule('alarm-roll', '*/5 * * * *', $cmd$select private.invoke_edge_function('alarm-roll')$cmd$);
select cron.schedule('suggestion-generate', '0 9 * * *', $cmd$select private.invoke_edge_function('suggestion-generate')$cmd$);

do $$
begin
  if exists (select 1 from cron.job where jobname = 'suggestion-generate-safety') then
    perform cron.unschedule('suggestion-generate-safety');
  end if;
end;
$$;

select jobid, jobname, username, schedule, command, active from cron.job order by jobname;

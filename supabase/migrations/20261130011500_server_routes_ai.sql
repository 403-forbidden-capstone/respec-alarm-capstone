-- =====================================================================
-- 서버 전환 스위치에 AI 함수 (서버 이전 E5)
--   함수 10줄 + 작업 1줄(voice-commit = [완료] 없이 지난 대화의 자동 정리)
--   전부 edge로 시작해서 적용만으로는 동작이 안 바뀜. Edge 사본은 그대로 (edge_fallback 기본값 true — 서버가 멈추면 자동으로 Edge)
--   alarm-briefing-device · group-status-device는 폰 네이티브가 기기 키와 함께 저장한 Edge 주소로만 불러서,
--   이 줄을 바꿔도 앱 · 네이티브를 고치기 전에는 닿지 않음
-- =====================================================================

insert into public.server_routes (kind, name) values
  ('function', 'alarm-briefing'),
  ('function', 'alarm-briefing-device'),
  ('function', 'group-status-device'),
  ('function', 'routine-live-token'),
  ('function', 'timetable-extract'),
  ('function', 'voice-commit'),
  ('function', 'voice-live-token'),
  ('function', 'voice-session'),
  ('function', 'voice-turn'),
  ('function', 'weekly-summary'),
  ('job', 'voice-commit')
on conflict (kind, name) do nothing;

insert into public.server_heartbeat (job_name) values ('voice-commit')
on conflict (job_name) do nothing;

-- 10분 자동 정리 예약도 스위치를 따름 — 작업 줄이 edge면 지금과 같이 Edge voice-commit을 부름.
-- server면 서버 스케줄러가 하고, 서버 성공 기록이 12분 넘게 없거나 스케줄러가 멈췄으면 Edge가 이어받음
-- (같은 이름으로 예약하면 갈아끼움. pg_cron이 없는 검사용 DB에서는 건너뜀)
do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('voice-auto-commit', '*/10 * * * *', $cmd$select private.run_job('voice-commit')$cmd$);
  end if;
end;
$$;

-- =====================================================================
-- 서버 전환 스위치에 남은 함수 다섯 줄 (완결점 2-19) — AI가 아닌 Edge 함수를 서버(FastAPI)에 옮긴 것
--   account-delete · alarm-events-device · briefing-device · notify · suggestion-apply
--   전부 edge로 시작해서 적용만으로는 동작이 안 바뀜. Edge 사본은 그대로 (edge_fallback 기본값 true — 서버가 멈추면 자동으로 Edge)
--   alarm-events-device는 폰 네이티브가 기기 키와 함께 저장한 Edge 주소로만 불러서, 이 줄을 바꿔도 앱 · 네이티브를 고치기 전에는 닿지 않음
-- =====================================================================

insert into public.server_routes (kind, name) values
  ('function', 'account-delete'),
  ('function', 'alarm-events-device'),
  ('function', 'briefing-device'),
  ('function', 'notify'),
  ('function', 'suggestion-apply')
on conflict (kind, name) do nothing;

-- =====================================================================
-- 서버 자동 넘김 (완결점 E4 · R3 일부, 11/29) — 서버가 멈추면 사람 손 없이 Edge로, 살아나면 다시 서버로
--   지금(M1 · M2): 스위치 표 server_routes가 server면 서버가 멈춰도 앱 함수는 계속 서버로 감 → 사람이 표를 edge로 바꿔야 했음.
--                  예약 작업은 run_job이 서버 성공 기록(12분)을 보고 이어받지만 최악 약 17분
--   이 파일:
--   ① 표 server_health          1분마다 DB가 직접 확인한 "서버가 살아 있나" — 대상 둘
--        api        앱 함수 길. DB가 서버 주소(probe_url, 기본 https://api.respecalarm.com/health)를 pg_net으로 GET
--                   (nginx → api 컨테이너까지 앱과 같은 길. 하트비트는 scheduler 컨테이너가 쓰는 것이라 api 생존을 대신하지 못함)
--        scheduler  예약 작업. 스케줄러가 1분마다 쓰는 server_heartbeat.alive_at이 90초 안인지
--      상태 up → down: 최근 5번 관찰 중 실패 3번 / down → up: 5번 연속 성공 (끊김 판정과 복귀 판정을 다르게 — 깜빡임 막기)
--   ② 표 server_health_events   up ↔ down이 바뀐 기록 (운영 페이지 /ops가 읽을 것)
--   ③ server_routes.edge_fallback  Edge 사본이 있는 줄만 넘김. 서버에만 있는 함수(앞으로 AI 함수)는 false → 서버가 멈춰도 그대로 server
--   ④ get_server_routes()        api가 down이면 edge_fallback 줄을 edge로 돌려줌 (demo-me 예외 · canary는 그대로)
--   ⑤ private.run_job()          scheduler가 down이면 5분 작업(poll)은 서버 성공 기록과 상관없이 바로 Edge (최악 약 17분 → 약 10분)
--                                edge_fallback = false인 작업은 서버가 멈춰도 Edge를 안 부름 (부를 함수가 없음)
--   ⑥ pg_cron server-health      1분마다 private.check_server_health()
-- 끄기(= 이 파일 이전과 같은 동작): update public.server_health set enabled = false; — 상태를 안 보고 표 값 그대로 (supabase/ops/server-failover.sql)
-- DB가 멈춘 경우(11/21): 이 확인도 DB 안의 pg_cron이 돌리므로 DB가 멈춘 동안은 관찰 자체가 없음 → 거짓 넘김이 쌓이지 않음.
--   그동안 앱은 RPC를 못 읽어 원래 규칙대로 전부 edge(Edge도 DB를 못 써서 결과는 같음), 살아난 뒤 한두 번 늦은 관찰은 "5번 중 3번"에 못 미침
-- 표 값 바꾸기(전환 · 되돌리기)는 그대로 운영 조작 — 이 파일은 server_routes의 mode를 안 바꿈. 넘김은 RPC · run_job이 읽을 때만 일어남
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. server_routes.edge_fallback — Edge 사본이 있어 넘겨도 되는 줄
-- ---------------------------------------------------------------------
-- true(기본)  Edge에 같은 함수가 있음 → 서버가 멈추면 Edge로 넘김 (지금 줄 9개 전부)
-- false       서버에만 있음(앞으로 AI 함수 — 11/29 지형 결정, Edge에 안 남김) → 넘기지 않음. 이때 mode는 server만 가능
--             (edge · canary · shadow는 Edge가 일하는 모드라 사본 없이는 깨짐 — 제약으로 막음)

alter table public.server_routes
  add column edge_fallback boolean not null default true;

alter table public.server_routes
  add constraint server_routes_fallback_needs_server check (edge_fallback or mode = 'server');

comment on column public.server_routes.edge_fallback is 'true = Edge에 같은 함수가 있어 서버가 멈추면 자동으로 Edge로 넘김 / false = 서버에만 있음(넘기지 않음, mode는 server만). 서버에만 두는 새 함수는 false로 insert';


-- ---------------------------------------------------------------------
-- 2. server_health — 서버가 살아 있나 (대상마다 한 줄, 1분마다 check_server_health가 고침)
-- ---------------------------------------------------------------------
-- recent  최근 관찰 10개, 오른쪽이 최신. o = 성공 · f = 실패 · u = 모름(확인 응답이 아직 없음 — pg_net 쪽 문제일 수 있어 실패로 안 셈)
-- 판정    up → down: 최근 5개 중 f가 3개 이상 / down → up: 최근 5개가 전부 o
--         3/5 = 배포 중 재시작(api start_period 20초) · 한 번 끊김으로는 안 넘기고, 죽었다 살았다 하는 컨테이너도 잡음 (연속 3번만 보면 f f o f f o …를 못 잡음)
--         5연속 = 살아난 뒤 5분은 지켜보고 돌아감. 돌아가는 게 늦어도 그동안 Edge가 일하므로 손해가 없음
-- enabled = false  관찰을 멈추고, RPC · run_job도 상태를 안 봄(표 값 그대로 = 이 파일 이전 동작). 상태 · 기록은 지우지 않음
-- probe_url  api만. 앱 빌드의 EXPO_PUBLIC_API_BASE_URL과 같은 서버의 /health (토큰 · DB를 안 부르는 가벼운 주소). 비우면 api는 관찰 안 함

create table public.server_health (
  target           text primary key,
  enabled          boolean     not null default true,
  probe_url        text,
  state            text        not null default 'up',
  recent           text        not null default '',
  last_observed_at timestamptz,
  last_ok_at       timestamptz,
  last_detail      text,
  changed_at       timestamptz,
  probe_id         bigint,
  probe_at         timestamptz,
  updated_at       timestamptz not null default now(),
  constraint server_health_target check (target in ('api', 'scheduler')),
  constraint server_health_state check (state in ('up', 'down')),
  constraint server_health_recent check (recent ~ '^[ofu]{0,10}$'),
  -- 주소는 api 줄에만, http(s) · 쿼리 · 조각 없이 (서버 nginx는 쿼리스트링이 붙으면 400)
  constraint server_health_probe_url check (
    probe_url is null or (target = 'api' and probe_url ~ '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$'))
);

create trigger set_updated_at before update on public.server_health
  for each row execute function public.set_updated_at();

comment on table public.server_health is '서버 자동 넘김 — 1분마다 DB가 직접 확인한 서버 상태(대상 api · scheduler). api가 down이면 get_server_routes()가 Edge 사본이 있는 함수를 edge로, scheduler가 down이면 run_job이 5분 작업을 바로 Edge로. service_role만 읽고 씀';
comment on column public.server_health.target is 'api = 앱 함수 길(probe_url을 GET) / scheduler = 예약 작업(server_heartbeat.alive_at이 90초 안인지)';
comment on column public.server_health.enabled is 'false면 관찰을 멈추고 RPC · run_job이 상태를 안 봄(= 자동 넘김 끔, 표 값 그대로)';
comment on column public.server_health.recent is '최근 관찰 10개(오른쪽이 최신): o 성공 · f 실패 · u 모름. up→down은 최근 5개 중 f 3개 이상, down→up은 최근 5개 전부 o';
comment on column public.server_health.last_detail is '마지막 관찰 내용 — http 상태 번호 · timeout · error · no-response · heartbeat 몇 초 전 (주소 · 본문은 안 남김)';
comment on column public.server_health.probe_id is '보내 놓은 확인 요청 번호(pg_net). 다음 회차가 net._http_response에서 결과를 읽음';

insert into public.server_health (target, probe_url) values
  ('api', 'https://api.respecalarm.com/health'),
  ('scheduler', null);

alter table public.server_health enable row level security;

revoke all on public.server_health from anon, authenticated;
grant select, insert, update, delete on public.server_health to service_role;


-- ---------------------------------------------------------------------
-- 3. server_health_events — 넘김 · 복귀 기록
-- ---------------------------------------------------------------------
-- 상태가 바뀔 때만 한 줄 (1분마다 쌓이지 않음). 90일 지난 줄은 check_server_health가 지움

create table public.server_health_events (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  target     text        not null,
  from_state text        not null,
  to_state   text        not null,
  recent     text        not null,
  detail     text,
  constraint server_health_events_target check (target in ('api', 'scheduler')),
  constraint server_health_events_states check (from_state in ('up', 'down') and to_state in ('up', 'down') and from_state <> to_state)
);

create index server_health_events_at_idx on public.server_health_events (at desc);

comment on table public.server_health_events is '서버 자동 넘김 기록 — 대상(api · scheduler)이 up ↔ down으로 바뀐 순간마다 한 줄. api down = 앱 함수가 Edge로 넘어감, up = 서버로 돌아옴. 운영 페이지(/ops)가 읽음. service_role만';
comment on column public.server_health_events.recent is '바뀐 순간의 최근 관찰(server_health.recent와 같은 모양)';

alter table public.server_health_events enable row level security;

revoke all on public.server_health_events from anon, authenticated;
grant select, insert, update, delete on public.server_health_events to service_role;


-- ---------------------------------------------------------------------
-- 4. private.server_down(target) — 지금 넘겨야 하나 (RPC · run_job이 부름)
-- ---------------------------------------------------------------------
-- enabled이고 state = down일 때만 true. 줄이 없거나 표를 못 읽으면 false(= 표 값 그대로, 이 파일 이전 동작)
-- api는 주소(probe_url)가 비어 있으면 관찰을 안 하므로 down으로 안 봄 (down인 채로 주소를 지워도 Edge에 갇히지 않게)

create function private.server_down(p_target text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_down boolean;
begin
  select h.enabled and h.state = 'down' and (h.target <> 'api' or h.probe_url is not null) into v_down
  from public.server_health h where h.target = p_target;
  return coalesce(v_down, false);
exception when others then
  return false;
end;
$$;

revoke execute on function private.server_down(text) from public, anon, authenticated;
grant execute on function private.server_down(text) to service_role;


-- ---------------------------------------------------------------------
-- 5. private.check_server_health() — 1분마다 관찰 · 판정 · 기록 (pg_cron server-health)
-- ---------------------------------------------------------------------
-- api        ① 지난 회차에 보낸 확인의 결과를 net._http_response에서 읽음 (2xx = o, 그 밖의 상태 · 시간 초과 · 오류 = f, 결과 줄 없음 = u)
--            ② 다음 확인을 보냄: net.http_get(probe_url, 5초). pg_net은 트랜잭션이 끝난 뒤 보내므로 결과는 다음 회차에 읽음
--            → 관찰은 "1분 전에 보낸 확인"의 결과. 서버가 멈춘 뒤 down까지 약 3 ~ 4분
-- scheduler  server_heartbeat의 가장 늦은 alive_at이 90초 안이면 o, 아니면(기록 없음 포함) f. 스케줄러는 60초마다 씀 → 한 번 늦어도 o
-- 꺼진 대상(enabled = false)은 건너뜀. 대상 하나의 오류가 다른 대상을 막지 않음 (경고만)

create function private.check_server_health()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  h        record;
  v_obs    text;
  v_detail text;
  v_status integer;
  v_tout   boolean;
  v_alive  timestamptz;
  v_probe  bigint;
  v_recent text;
  v_last5  text;
  v_fails  integer;
  v_state  text;
begin
  for h in select * from public.server_health order by target for update loop
    continue when not h.enabled;
    begin
      v_obs := null;
      v_detail := null;
      v_probe := null;

      if h.target = 'api' then
        if h.probe_id is not null then
          select r.status_code, r.timed_out into v_status, v_tout from net._http_response r where r.id = h.probe_id;
          if not found then
            v_obs := 'u';
            v_detail := 'no-response';
          elsif v_status between 200 and 299 then
            v_obs := 'o';
            v_detail := 'http ' || v_status;
          else
            v_obs := 'f';
            v_detail := case when coalesce(v_tout, false) then 'timeout'
                             when v_status is not null then 'http ' || v_status
                             else 'error' end;
          end if;
        end if;
        if h.probe_url is not null then
          v_probe := net.http_get(url := h.probe_url, timeout_milliseconds := 5000);
        end if;
      else
        select max(b.alive_at) into v_alive from public.server_heartbeat b;
        v_obs := case when v_alive > now() - interval '90 seconds' then 'o' else 'f' end;
        v_detail := case when v_alive is null then 'no-heartbeat'
                         else 'heartbeat ' || greatest(0, floor(extract(epoch from now() - v_alive)))::int || 's ago' end;
      end if;

      v_recent := h.recent;
      v_state := h.state;
      if v_obs is not null then
        v_recent := right(h.recent || v_obs, 10);
        v_last5 := right(v_recent, 5);
        v_fails := length(v_last5) - length(replace(v_last5, 'f', ''));
        if h.state = 'up' and v_fails >= 3 then
          v_state := 'down';
        elsif h.state = 'down' and v_last5 = 'ooooo' then
          v_state := 'up';
        end if;
      end if;

      update public.server_health s set
        recent           = v_recent,
        state            = v_state,
        last_observed_at = case when v_obs is null then s.last_observed_at else now() end,
        last_ok_at       = case when v_obs = 'o' then now() else s.last_ok_at end,
        last_detail      = coalesce(v_detail, s.last_detail),
        changed_at       = case when v_state <> h.state then now() else s.changed_at end,
        probe_id         = v_probe,
        probe_at         = case when v_probe is null then null else now() end
      where s.target = h.target;

      if v_state <> h.state then
        insert into public.server_health_events (target, from_state, to_state, recent, detail)
        values (h.target, h.state, v_state, v_recent, v_detail);
      end if;
    exception when others then
      raise warning 'check_server_health %: 확인하지 못함: %', h.target, sqlerrm;
    end;
  end loop;

  delete from public.server_health_events e where e.at < now() - interval '90 days';
end;
$$;

revoke execute on function private.check_server_health() from public, anon, authenticated;
grant execute on function private.check_server_health() to service_role;


-- ---------------------------------------------------------------------
-- 6. get_server_routes() — api가 down이면 Edge 사본이 있는 함수를 edge로
-- ---------------------------------------------------------------------
-- 순서: demo-me 예외(20261123040000, 그대로) → 표가 edge면 edge → api down이고 사본이 있으면 edge → server · canary(기존 규칙)
-- 돌려주는 모양(name, mode)은 그대로 — 옛 APK · 지금 앱 코드가 그대로 읽음. CREATE OR REPLACE라 실행 권한(authenticated · service_role)도 그대로

create or replace function public.get_server_routes()
returns table (name text, mode text)
language sql
stable
security definer
set search_path = ''
as $$
  with s as (select private.server_down('api') as api_down)
  select r.name,
         case
           when (select auth.uid()) = 'f60d371e-63a5-4fb9-9d92-0743392325ec'::uuid
             and r.name in ('alarm-suggest', 'alarm-commit', 'appointment-edit', 'alarm-roll') then 'edge'
           when r.mode = 'edge' then 'edge'
           when r.edge_fallback and s.api_down then 'edge'
           when r.mode = 'server' then 'server'
           when r.mode = 'canary' and exists (
                  select 1 from public.server_route_users u
                  where u.kind = r.kind and u.name = r.name and u.user_id = (select auth.uid())) then 'server'
           else 'edge'
         end
  from public.server_routes r cross join s
  where r.kind = 'function'
  order by r.name;
$$;


-- ---------------------------------------------------------------------
-- 7. private.run_job(name, role) — scheduler down이면 바로 이어받기 · 사본 없는 작업은 안 부름
-- ---------------------------------------------------------------------
-- 20261114100000의 동작에 두 가지만 더함 (나머지 · 돌려주는 값은 그대로)
--   server + poll   서버 성공 기록이 12분 안이어도 scheduler가 down이면 Edge를 부름
--                   (스케줄러가 멈춘 뒤 down 판정 약 4분 + 다음 5분 회차 → 이어받기 최악 약 10분. 전에는 12분 창 + 5분 = 약 17분)
--   server + 사본 없음(edge_fallback = false)  어떤 role이든 Edge를 부르지 않음
-- primary · safety(하루 한 번 제안)는 그대로 — 18:15 안전망이 이미 "오늘 성공 없으면 Edge"라 15분 당길 이득보다 두 번 도는 비용이 큼
-- Edge와 서버가 같은 회차를 둘 다 해도 기록 · 푸시는 한 번만 (20261114100000 5절과 같음)

create or replace function private.run_job(p_name text, p_role text default 'poll')
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mode     text;
  v_fallback boolean;
  v_last     timestamptz;
begin
  if p_role not in ('poll', 'primary', 'safety') then
    raise exception 'run_job role이 아님: %', p_role;
  end if;

  -- 표를 못 읽으면 edge로 동작 (읽기 실패가 배치를 멈추지 않게)
  begin
    select r.mode, r.edge_fallback into v_mode, v_fallback from public.server_routes r where r.kind = 'job' and r.name = p_name;
    if v_mode = 'server' then
      select h.last_success_at into v_last from public.server_heartbeat h where h.job_name = p_name;
    end if;
  exception when others then
    raise warning 'run_job %: 스위치 표를 못 읽어 edge로 동작함: %', p_name, sqlerrm;
    v_mode := 'edge';
    v_fallback := true;
    v_last := null;
  end;
  v_mode := coalesce(v_mode, 'edge');

  if v_mode <> 'server' then
    if p_role = 'safety' then
      return null;
    end if;
    return private.invoke_edge_function(p_name);
  end if;

  -- server: 서버가 하는 작업. Edge 사본이 없으면 서버가 멈춰도 부를 곳이 없음
  if v_fallback is false then
    return null;
  end if;

  if p_role = 'primary' then
    return null;
  elsif p_role = 'safety' then
    if v_last is not null
       and (v_last at time zone 'Asia/Seoul')::date = (now() at time zone 'Asia/Seoul')::date then
      return null;
    end if;
  else
    if v_last is not null and v_last > now() - interval '12 minutes' and not private.server_down('scheduler') then
      return null;
    end if;
  end if;

  return private.invoke_edge_function(p_name);
end;
$$;


-- ---------------------------------------------------------------------
-- 8. pg_cron server-health — 1분마다
-- ---------------------------------------------------------------------
-- 확장이 있는 곳에서만 (PGlite 같은 검사용 DB는 건너뜀 — supabase/tests가 직접 불러 확인)

do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('server-health', '* * * * *', $cmd$select private.check_server_health()$cmd$);
  end if;
end;
$$;

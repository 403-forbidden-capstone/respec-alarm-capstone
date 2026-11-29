-- =====================================================================
-- 일정 고치기 · 지우기를 DB 함수 하나로 (완결점 2-11) — 한 트랜잭션
--   appointment-edit은 뒤 회차 지우기 → 참여 조건 → 알람 → 약속 행 → 재시도 기록 → 같은 날 다른 일정의 기상을 PostgREST로 따로 써서
--   중간에 실패하면 반쯤 바뀐 채 남았음 (다시 보내면 이어서 맞춰지는 순서와, 공동 약속의 되돌리기 코드로만 버팀)
--   → 서버(Edge · FastAPI)가 쓸 것을 모두 계산한 뒤 이 함수 한 번으로 씀. 어디서 실패해도 전부 취소됨
-- 범위: appointment-edit의 네 동작(UPDATE · DELETE · RESTORE · LEAVE). Edge(edit-run.ts)와 서버(edit_run.py)가 같은 함수를 부름
-- 권한: service_role만 부름. 부른 사람의 RLS 정책(appointments_update · appointments_delete_creator 등)이 막던 것은 함수가 다시 확인함
--   알람 시각 계산 · 입력 검사는 서버가 먼저 하고, 함수는 받은 값을 쓰기만 함
-- 이 마이그레이션은 추가만 함 (기존 표 · 함수는 안 고침). 행 하나를 넣고 고치는 도우미는 20261115120000의 것을 씀
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. 내부 도우미 — 받은 JSON의 칸 이름이 허용한 것뿐인지
-- ---------------------------------------------------------------------

create function private.edit_check_keys(p_value jsonb, p_allowed text[], p_what text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_bad text;
begin
  select k into v_bad from jsonb_object_keys(p_value) as k where k <> all (p_allowed) limit 1;
  if v_bad is not null then
    raise exception 'appointment_edit_apply: %에 쓸 수 없는 칸: %', p_what, v_bad using errcode = '22023';
  end if;
end;
$$;

revoke execute on function private.edit_check_keys(jsonb, text[], text) from public, anon, authenticated, service_role;


-- ---------------------------------------------------------------------
-- 2. public.appointment_edit_apply — 고치기 · 지우기 한 번
-- ---------------------------------------------------------------------
-- 인자
--   p_user_id        부른 사람 (서버가 토큰에서 확인한 값)
--   p_action         'UPDATE' | 'DELETE' | 'RESTORE' | 'LEAVE'
--   p_appointment_id 대상 약속. 맨 먼저 이 행을 잠그고(for update) 권한을 확인함
--   p_expect         null 또는 {appointment_at, dest_name} — 읽은 뒤 그사이 안 바뀌었어야 하는 값 (공동 약속 고치기, #619)
--   p_delete_ids     지울 약속 — 대상 자신, 또는 내 개인 약속의 같은 묶음 회차만. 이미 없는 id는 지나감
--   p_participants   차례대로 적용 [{user_id, participant_id, fields: {…} | null, alarm_updates: [{alarm_id, patch: {…}}], alarm_inserts: [{alarm_id, …}], alarm_removes: [alarm_id]}]
--                    내 참여(내가 만들었거나 참여 중인 그룹의 약속), 또는 대상 공동 약속에 참여 중인 그룹원의 참여만. 모르는 칸은 거절
--   p_clear_rule     true면 대상 묶음의 내 모든 회차에서 반복 규칙을 비움 (개인 약속만)
--   p_patch          대상 약속 행에 쓸 값 (null = 안 고침)
--   p_clear_attempts null | {"all": true} | {"after": "YYYY-MM-DD"} — 대상 묶음의 roll_attempts 정리
--   LEAVE는 대상 약속의 내 참여를 지움 (알람은 CASCADE). p_delete_ids · p_patch · p_clear_rule · p_clear_attempts · 남의 항목은 못 씀
-- 결과 jsonb
--   {status: 'OK', alarms: [[알람 행…], …]}  p_participants의 항목마다 그 항목이 고친 것 ‖ 만든 것(넣은 순서). 행 = plan.ts ALARM_COLUMNS
--   {status: 'GONE', alarms: []}            지우기 · 빠지기인데 대상 약속이 그사이 없어짐 — 아무것도 안 씀
-- 오류 (어느 것이든 이 호출의 쓰기는 전부 취소됨)
--   P0002                  대상 · 참여 조건 · 알람이 없거나 부른 사람 것이 아님 → 서버가 NOT_FOUND
--   P0001 EDIT_CONFLICT    p_expect와 지금 값이 다름 → CONFLICT
--   P0001 EDIT_FORBIDDEN   지난 공동 약속은 지울 수 없음 → FORBIDDEN
--   42501                  남의 행을 쓰려 함 · 지난 날로 옮김 · 빠지기에 못 쓰는 인자 → FORBIDDEN
--   그 밖의 DB 오류(제약 위반 등)는 그대로

create function public.appointment_edit_apply(
  p_user_id        uuid,
  p_action         text,
  p_appointment_id uuid,
  p_expect         jsonb,
  p_delete_ids     uuid[],
  p_participants   jsonb,
  p_clear_rule     boolean,
  p_patch          jsonb,
  p_clear_attempts jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_cols constant text := 'alarm_id, participant_id, user_id, alarm_type, scheduled_at, intensity, voice_tone, sound_key, vibration, is_enabled, snooze_limit, time_source, intensity_source, recurrence_rule, original_scheduled_at, original_time_source';
  c_alarm constant text[] := array['alarm_type', 'scheduled_at', 'intensity', 'voice_tone', 'sound_key', 'vibration', 'is_enabled', 'time_source', 'intensity_source', 'last_calculated_at'];
  c_participant constant text[] := array['est_travel_minutes', 'travel_source', 'prepare_minutes', 'outing_prep_minutes', 'outing_prep_source', 'outing_prep_model', 'wake_detached'];
  c_appointment constant text[] := array['title', 'appointment_at', 'dest_name', 'dest_lat', 'dest_lng', 'importance', 'recurrence_rule', 'exception_kind'];
  c_entry       constant text[] := array['user_id', 'participant_id', 'fields', 'alarm_updates', 'alarm_inserts', 'alarm_removes'];
  v_target      public.appointments%rowtype;
  v_day_start   timestamptz;
  v_item        jsonb;
  v_write       jsonb;
  v_uid         uuid;
  v_pid         uuid;
  v_appt        uuid;
  v_alarm_id    uuid;
  v_removes     uuid[];
  v_row         jsonb;
  v_rows        jsonb;
  v_alarms      jsonb := '[]'::jsonb;
begin
  if p_action is null or p_action not in ('UPDATE', 'DELETE', 'RESTORE', 'LEAVE') then
    raise exception 'appointment_edit_apply: action이 아님: %', p_action using errcode = '22023';
  end if;

  -- 1. 대상 약속을 잠금 — 같은 약속을 동시에 고치는 호출은 여기서 줄을 섬
  select * into v_target from public.appointments a where a.appointment_id = p_appointment_id for update;
  if not found then
    if p_action in ('DELETE', 'LEAVE') then
      return jsonb_build_object('status', 'GONE', 'alarms', '[]'::jsonb);
    end if;
    raise exception 'appointment_edit_apply: 약속을 못 찾음' using errcode = 'P0002';
  end if;

  -- 2. 권한 — 개인 약속은 만든 사람, 공동 약속은 참여 중인 그룹원 (고치기 · 지우기 · 되돌리기는 안 지난 약속만, 하루 경계 = 부른 사람 시간대 오늘 0시)
  if p_action = 'LEAVE' then
    if v_target.group_id is null then
      raise exception 'appointment_edit_apply: 공동 약속이 아님' using errcode = '22023';
    end if;
    -- 빠지기는 내 참여를 지우는 것뿐 — 약속을 지우거나 고치는 인자, 남의 항목은 못 씀
    if coalesce(array_length(p_delete_ids, 1), 0) > 0 or p_patch is not null or coalesce(p_clear_rule, false) or p_clear_attempts is not null
       or exists (select 1 from jsonb_array_elements(coalesce(p_participants, '[]'::jsonb)) e
                  where (e ->> 'user_id')::uuid is distinct from p_user_id) then
      raise exception 'appointment_edit_apply: 빠지기에서 쓸 수 없는 인자' using errcode = '42501';
    end if;
    -- 약속이 보이는 사람만: 참여 중인 그룹원, 또는 만든 사람 (그룹을 나갔어도 남은 내 참여는 지울 수 있음)
    if v_target.creator_id is distinct from p_user_id
       and not exists (select 1 from public.group_members gm
                       where gm.group_id = v_target.group_id and gm.user_id = p_user_id and gm.invite_status = 'JOINED') then
      raise exception 'appointment_edit_apply: 약속을 못 찾음' using errcode = 'P0002';
    end if;
  elsif v_target.group_id is null then
    if v_target.creator_id is distinct from p_user_id then
      raise exception 'appointment_edit_apply: 약속을 못 찾음' using errcode = 'P0002';
    end if;
  else
    if not exists (select 1 from public.group_members gm
                   where gm.group_id = v_target.group_id and gm.user_id = p_user_id and gm.invite_status = 'JOINED') then
      raise exception 'appointment_edit_apply: 약속을 못 찾음' using errcode = 'P0002';
    end if;
    v_day_start := private.day_start(p_user_id);
    if v_target.appointment_at < v_day_start then
      if p_action = 'DELETE' then
        raise exception 'EDIT_FORBIDDEN' using errcode = 'P0001';
      end if;
      raise exception 'appointment_edit_apply: 지난 약속' using errcode = 'P0002';
    end if;
    if p_patch ? 'appointment_at' and (p_patch ->> 'appointment_at')::timestamptz < v_day_start then
      raise exception 'appointment_edit_apply: 지난 날로 옮길 수 없음' using errcode = '42501';
    end if;
    if coalesce(p_clear_rule, false) then
      raise exception 'appointment_edit_apply: 공동 약속은 반복 규칙을 묶어 못 비움' using errcode = '22023';
    end if;
  end if;

  -- 3. 읽은 뒤 그사이 바뀌었는지
  --    동시 수정 보호(완결점 2-12)를 넣을 때는 서버가 p_expect에 버전 값(version 또는 updated_at)을 더하고 여기서 비교 — 모르는 칸은 거절해서, 함수가 아직 안 보는 값을 보냈다고 믿지 않게 함
  if p_expect is not null then
    perform private.edit_check_keys(p_expect, array['appointment_at', 'dest_name'], 'p_expect');
    if (p_expect ? 'appointment_at' and (p_expect ->> 'appointment_at')::timestamptz is distinct from v_target.appointment_at)
       or (p_expect ? 'dest_name' and (p_expect ->> 'dest_name') is distinct from v_target.dest_name::text) then
      raise exception 'EDIT_CONFLICT' using errcode = 'P0001';
    end if;
  end if;

  -- 4. 약속 지우기 (참여 조건 · 알람은 CASCADE)
  if coalesce(array_length(p_delete_ids, 1), 0) > 0 then
    if exists (select 1 from public.appointments a
               where a.appointment_id = any (p_delete_ids)
                 and a.appointment_id <> p_appointment_id
                 and not (v_target.group_id is null and a.group_id is null
                          and a.creator_id = p_user_id and a.series_id = v_target.series_id)) then
      raise exception 'appointment_edit_apply: 지울 수 없는 약속' using errcode = '42501';
    end if;
    delete from public.appointments a where a.appointment_id = any (p_delete_ids);
  end if;

  -- 5. 공동 약속에서 빠지기 — 내 참여만
  if p_action = 'LEAVE' then
    delete from public.appointment_participants ap where ap.appointment_id = p_appointment_id and ap.user_id = p_user_id;
  end if;

  -- 6. 참여 조건 · 알람 — 항목 순서대로, 항목 안에서는 참여 칸 → 알람 고치기 → 만들기 → 지우기
  for v_item in select * from jsonb_array_elements(coalesce(p_participants, '[]'::jsonb)) loop
    perform private.edit_check_keys(v_item, c_entry, '항목');
    if jsonb_typeof(v_item -> 'fields') not in ('object', 'null') then
      raise exception 'appointment_edit_apply: 항목의 fields 모양이 아님' using errcode = '22023';
    end if;
    v_uid := (v_item ->> 'user_id')::uuid;
    v_pid := (v_item ->> 'participant_id')::uuid;
    select ap.appointment_id into v_appt from public.appointment_participants ap
    where ap.participant_id = v_pid and ap.user_id = v_uid for update;
    if not found then
      raise exception 'appointment_edit_apply: 참여 조건을 못 찾음' using errcode = 'P0002';
    end if;
    if v_uid is distinct from p_user_id then
      if not (v_target.group_id is not null and v_appt = p_appointment_id
              and exists (select 1 from public.group_members gm
                          where gm.group_id = v_target.group_id and gm.user_id = v_uid and gm.invite_status = 'JOINED')) then
        raise exception 'appointment_edit_apply: 남의 참여 조건' using errcode = '42501';
      end if;
    elsif not exists (select 1 from public.appointments a
                      where a.appointment_id = v_appt
                        and (a.creator_id = p_user_id
                             or exists (select 1 from public.group_members gm
                                        where gm.group_id = a.group_id and gm.user_id = p_user_id and gm.invite_status = 'JOINED'))) then
      -- 내 참여 행이라도 볼 수 없는 약속(나간 그룹의 남은 참여)은 못 씀 — RLS appointment_participants_update_own과 같음
      raise exception 'appointment_edit_apply: 볼 수 없는 약속의 참여 조건' using errcode = '42501';
    end if;

    if jsonb_typeof(v_item -> 'fields') = 'object' then
      perform private.edit_check_keys(v_item -> 'fields', c_participant, '참여 조건');
      perform private.commit_update_row('appointment_participants', 'participant_id', v_pid, v_uid, v_item -> 'fields');
    end if;

    v_rows := '[]'::jsonb;
    for v_write in select * from jsonb_array_elements(coalesce(v_item -> 'alarm_updates', '[]'::jsonb)) loop
      perform private.edit_check_keys(v_write, array['alarm_id', 'patch'], '알람 고치기');
      v_alarm_id := (v_write ->> 'alarm_id')::uuid;
      perform private.edit_check_keys(v_write -> 'patch', c_alarm, '알람');
      if not exists (select 1 from public.alarms al where al.alarm_id = v_alarm_id and al.participant_id = v_pid and al.user_id = v_uid) then
        raise exception 'appointment_edit_apply: 알람을 못 찾음: %', v_alarm_id using errcode = 'P0002';
      end if;
      v_row := private.commit_update_row('alarms', 'alarm_id', v_alarm_id, v_uid, v_write -> 'patch', c_cols);
      if v_row is null then
        raise exception 'appointment_edit_apply: 알람을 못 찾음: %', v_alarm_id using errcode = 'P0002';
      end if;
      v_rows := v_rows || jsonb_build_array(v_row);
    end loop;

    for v_write in select * from jsonb_array_elements(coalesce(v_item -> 'alarm_inserts', '[]'::jsonb)) loop
      perform private.edit_check_keys(v_write, c_alarm || array['alarm_id'], '알람');
      v_row := private.commit_insert_row('alarms', v_write || jsonb_build_object('user_id', v_uid, 'participant_id', v_pid), c_cols);
      v_rows := v_rows || jsonb_build_array(v_row);
    end loop;

    select coalesce(array_agg(r.value::uuid), '{}'::uuid[]) into v_removes
    from jsonb_array_elements_text(coalesce(v_item -> 'alarm_removes', '[]'::jsonb)) as r(value);
    if array_length(v_removes, 1) > 0 then
      delete from public.alarms al where al.alarm_id = any (v_removes) and al.participant_id = v_pid and al.user_id = v_uid;
    end if;

    v_alarms := v_alarms || jsonb_build_array(v_rows);
  end loop;

  -- 7. 반복 끔 — 앞 회차가 기준이 되어 alarm-roll이 다시 만들지 않도록 내 묶음 모든 행의 규칙을 비움
  if coalesce(p_clear_rule, false) then
    update public.appointments a set recurrence_rule = null
    where a.creator_id = p_user_id and a.series_id = v_target.series_id and a.recurrence_rule is not null;
  end if;

  -- 8. 대상 약속 행
  if p_patch is not null then
    perform private.edit_check_keys(p_patch, c_appointment, '약속');
    update public.appointments a
       set title           = case when p_patch ? 'title' then s.title else a.title end,
           appointment_at  = case when p_patch ? 'appointment_at' then s.appointment_at else a.appointment_at end,
           dest_name       = case when p_patch ? 'dest_name' then s.dest_name else a.dest_name end,
           dest_lat        = case when p_patch ? 'dest_lat' then s.dest_lat else a.dest_lat end,
           dest_lng        = case when p_patch ? 'dest_lng' then s.dest_lng else a.dest_lng end,
           importance      = case when p_patch ? 'importance' then s.importance else a.importance end,
           recurrence_rule = case when p_patch ? 'recurrence_rule' then s.recurrence_rule else a.recurrence_rule end,
           exception_kind  = case when p_patch ? 'exception_kind' then s.exception_kind else a.exception_kind end
      from jsonb_populate_record(null::public.appointments, p_patch) s
     where a.appointment_id = p_appointment_id;
    if not found then
      raise exception 'appointment_edit_apply: 약속을 못 찾음' using errcode = 'P0002';
    end if;
  end if;

  -- 9. 반복 회차 재시도 기록 (service 전용 표)
  if p_clear_attempts is not null then
    perform private.edit_check_keys(p_clear_attempts, array['all', 'after'], 'p_clear_attempts');
    delete from public.roll_attempts r
    where r.user_id = p_user_id and r.series_id = v_target.series_id
      and (coalesce((p_clear_attempts ->> 'all')::boolean, false)
           or r.occurrence_on > (p_clear_attempts ->> 'after')::date);
  end if;

  return jsonb_build_object('status', 'OK', 'alarms', v_alarms);
end;
$$;

comment on function public.appointment_edit_apply(uuid, text, uuid, jsonb, uuid[], jsonb, boolean, jsonb, jsonb) is
  '일정 고치기 · 지우기 · 되돌리기 · 빠지기의 쓰기 한 번(약속 지우기 · 참여 조건 · 알람 · 반복 규칙 · 약속 행 · 재시도 기록)을 한 트랜잭션으로. 서버(service_role)만 부름 — 알람 계산 · 입력 검사는 서버가 먼저, 권한 · 그사이 바뀜은 함수가 다시 확인';

revoke all on function public.appointment_edit_apply(uuid, text, uuid, jsonb, uuid[], jsonb, boolean, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.appointment_edit_apply(uuid, text, uuid, jsonb, uuid[], jsonb, boolean, jsonb, jsonb) to service_role;

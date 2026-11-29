-- 서버 AI 프롬프트 판 (서버 완결점 L4, #477) — server_settings에 ai_prompt_active 키를 더함
--   서버(EC2) AI가 지점마다 쓸 프롬프트 판: {"T1": {"name": "T1.v1.8", "commit": "<40자리>", "sha256": "<64자리>"}} 꼴 JSON 객체(4000자 이하).
--   비우면 서버 이미지에 든 판. 지점 · 이름 · 지문의 검사는 서버가 함 (여기서는 객체인지만). 바꾸는 SQL은 서버 레포 dev/prompt_pin.py가 만듦
--   처음 값이 비어 있어 적용만으로는 동작이 안 바뀜. Edge AI 프롬프트와는 상관없음
-- 표의 CHECK 두 개가 아는 키만 받아서 다시 만듦 — 기존 7개 키의 규칙은 20261125170000_fix_pure_prep_allowlist_regex.sql 그대로
-- 원복: 같은 두 제약을 7개 키로 다시 만들기 전에 delete from public.server_settings where key = 'ai_prompt_active';
alter table public.server_settings
  drop constraint server_settings_known_key;
alter table public.server_settings
  add constraint server_settings_known_key check (
    key in (
      'prepare_ml_enabled',
      'prepare_ml_allowed_user_ids',
      'prepare_ml_codebook_version',
      'pure_prep_apply_enabled',
      'pure_prep_allowed_user_ids',
      'pure_prep_survey_enabled',
      'pure_prep_survey_allowed_user_ids',
      'ai_prompt_active'
    )
  );
alter table public.server_settings
  drop constraint server_settings_value_by_key;
alter table public.server_settings
  add constraint server_settings_value_by_key check (
    case key
      when 'prepare_ml_enabled' then value in ('0','1')
      when 'prepare_ml_allowed_user_ids' then
        value = '' or value ~* '^\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\s*,\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*\s*$'
      when 'prepare_ml_codebook_version' then
        value !~ '^\s|\s$' and char_length(value) <= 80
      when 'pure_prep_apply_enabled' then value in ('0','1')
      when 'pure_prep_survey_enabled' then value in ('0','1')
      when 'pure_prep_allowed_user_ids' then
        value = '' or value ~* '^\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\s*,\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*\s*$'
      when 'pure_prep_survey_allowed_user_ids' then
        value = '' or value ~* '^\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\s*,\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*\s*$'
      when 'ai_prompt_active' then
        case
          when value = '' then true
          when char_length(value) > 4000 then false
          else jsonb_typeof(value::jsonb) = 'object'
        end
      else false
    end
  );

insert into public.server_settings (key, value) values ('ai_prompt_active', '')
on conflict (key) do nothing;

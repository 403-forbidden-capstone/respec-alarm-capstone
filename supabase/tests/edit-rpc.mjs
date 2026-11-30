// 일정 고치기 · 지우기 DB 함수(public.appointment_edit_apply · 마이그레이션 20261129230000, 완결점 2-11) — 한 트랜잭션 + 권한 · 그사이 바뀜
//   사람은 이 파일 전용 계정. db-check 맨 끝에서 돎
export default async function testEditRpc({ q, as, su, svc, check, expectErr }) {
  const [U1, U2, U3] = [1, 2, 3].map((n) => `e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e${n}`);
  const USERS = [U1, U2, U3];
  const id = (n) => `ed170000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const COLS = ['alarm_id', 'participant_id', 'user_id', 'alarm_type', 'scheduled_at', 'intensity', 'voice_tone', 'sound_key', 'vibration', 'is_enabled', 'snooze_limit', 'time_source', 'intensity_source', 'recurrence_rule', 'original_scheduled_at', 'original_time_source'];
  const FUTURE = '2030-03-04T01:00:00+00:00';
  const NEXT = '2030-03-11T01:00:00+00:00';
  const LAST = '2030-03-18T01:00:00+00:00';
  const PAST = '2020-03-02T01:00:00+00:00';
  for (const [i, uid] of USERS.entries()) {
    await as(null, 'supabase_auth_admin');
    await q(`insert into auth.users (id, email) values ($1, $2)`, [uid, `edit-rpc-${i + 1}@example.com`]);
    await su();
  }

  const j = (v) => (v == null ? null : JSON.stringify(v));
  const FN = 'public.appointment_edit_apply($1::uuid, $2, $3::uuid, $4::jsonb, $5::uuid[], $6::jsonb, $7, $8::jsonb, $9::jsonb)';
  // 서버가 부르는 것처럼 service_role로
  const apply = async (a) => {
    await svc();
    try {
      const [r] = await q(`select ${FN} as r`, [
        a.user ?? U1, a.action ?? 'UPDATE', a.target ?? id(1), j(a.expect), a.deletes ?? [], j(a.participants ?? []), a.clearRule ?? false, j(a.patch), j(a.attempts),
      ]);
      return r.r;
    } finally { await su(); }
  };
  const errorOf = async (a) => {
    try { await apply(a); return 'OK'; } catch (e) { return `${e.code} ${e.message}`; }
  };

  const clean = async () => {
    await su();
    await q(`delete from public.appointments where creator_id = any ($1) or group_id in (select group_id from public.groups where owner_id = any ($1))`, [USERS]);
    await q(`delete from public.groups where owner_id = any ($1)`, [USERS]);
    await q(`delete from public.roll_attempts where user_id = any ($1)`, [USERS]);
  };
  // 약속 · 참여 · 알람 · 재시도 기록의 지금 모습 (updated_at까지 — 어느 하나라도 써졌으면 달라짐)
  const snapshot = async () => {
    await su();
    const [r] = await q(`select jsonb_build_object(
      'ap', (select coalesce(jsonb_agg(to_jsonb(a) order by a.appointment_id), '[]') from public.appointments a where a.appointment_id::text like 'ed17%'),
      'pt', (select coalesce(jsonb_agg(to_jsonb(p) order by p.participant_id), '[]') from public.appointment_participants p where p.user_id = any ($1)),
      'al', (select coalesce(jsonb_agg(to_jsonb(x) order by x.alarm_id), '[]') from public.alarms x where x.user_id = any ($1)),
      'rt', (select coalesce(jsonb_agg(to_jsonb(t) order by t.series_id, t.occurrence_on), '[]') from public.roll_attempts t where t.user_id = any ($1))) as s`, [USERS]);
    return JSON.stringify(r.s);
  };

  const appointment = (n, at, { owner = U1, series = n, group = null, rule = null } = {}) =>
    q(`insert into public.appointments (appointment_id, creator_id, group_id, series_id, title, appointment_at, dest_name, recurrence_rule) values ($1, $2, $3, $4, '수업', $5, '학교', $6)`, [id(n), owner, group, id(series), at, rule]);
  const participant = (n, ap, user = U1) =>
    q(`insert into public.appointment_participants (participant_id, appointment_id, user_id, est_travel_minutes, prepare_minutes) values ($1, $2, $3, 20, 60)`, [id(n), id(ap), user]);
  const alarm = (n, pt, type, at, user = U1) =>
    q(`insert into public.alarms (alarm_id, participant_id, user_id, alarm_type, scheduled_at, sound_key) values ($1, $2, $3, $4, $5, 'old')`, [id(n), id(pt), user, type, at]);
  // 내 반복 묶음 3회차(1 · 2 · 3) + 남(U2)의 약속 90 + 재시도 기록
  const seedSeries = async () => {
    await clean();
    await su();
    for (const [n, at] of [[1, FUTURE], [2, NEXT], [3, LAST]]) {
      await appointment(n, at, { series: 1, rule: 'FREQ=WEEKLY;BYDAY=MO' });
      await participant(n * 10, n);
      await alarm(n * 100, n * 10, 'WAKE', at);
      await alarm(n * 100 + 1, n * 10, 'PREPARE', at);
    }
    await appointment(90, FUTURE, { owner: U2 });
    await participant(900, 90, U2);
    await alarm(9000, 900, 'WAKE', FUTURE, U2);
    await q(`insert into public.roll_attempts (user_id, series_id, occurrence_on, next_try_at) values ($1, $2, '2030-03-01', now()), ($1, $2, '2030-03-25', now())`, [U1, id(1)]);
  };
  // 공동 약속 50 (만든 사람 U1, U1 · U2 참여, U3은 그룹 밖)
  const seedGroup = async (at = FUTURE) => {
    await clean(); // 앞 항목이 예외로 끝나 정리를 못 했어도 이어지게
    await su();
    const [{ group_id }] = await q(`insert into public.groups (group_name, owner_id) values ('수정 시험', $1) returning group_id`, [U1]);
    await q(`insert into public.group_members (group_id, user_id, invite_status, joined_at) values ($1, $2, 'JOINED', now())`, [group_id, U2]);
    await appointment(50, at, { group: group_id });
    for (const [pt, al, user] of [[500, 5000, U1], [501, 5001, U2]]) {
      await participant(pt, 50, user);
      await alarm(al, pt, 'WAKE', at, user);
    }
    return group_id;
  };

  const patchOf = (extra = {}) => ({ alarm_type: 'WAKE', scheduled_at: '2030-03-03T23:00:00+00:00', intensity: 'STRONG', voice_tone: 'DIRECT', sound_key: 'new', vibration: null, is_enabled: true, time_source: 'AUTO', intensity_source: 'AUTO', last_calculated_at: '2030-03-01T00:00:00+00:00', ...extra });
  const insertOf = (n, type, extra = {}) => ({ alarm_id: id(n), ...patchOf({ alarm_type: type, ...extra }) });
  const entry = (user, pt, over = {}) => ({ user_id: user, participant_id: id(pt), fields: null, alarm_updates: [], alarm_inserts: [], alarm_removes: [], ...over });
  const fields = { est_travel_minutes: 45, travel_source: 'API', prepare_minutes: 50, outing_prep_minutes: null, outing_prep_source: null, outing_prep_model: null, wake_detached: false };

  await check('수정 함수: 앱 역할(authenticated · anon)은 못 부르고 service_role만 부름', async () => {
    const sig = 'public.appointment_edit_apply(uuid, text, uuid, jsonb, uuid[], jsonb, boolean, jsonb, jsonb)';
    const [r] = await q(`select has_function_privilege('authenticated', $1, 'execute') as a, has_function_privilege('anon', $1, 'execute') as n, has_function_privilege('service_role', $1, 'execute') as s`, [sig]);
    const call = await expectErr(async () => { await as(U1); await q(`select ${FN}`, [U1, 'DELETE', id(1), null, [], '[]', false, null, null]); }, /permission denied/);
    return r.a === false && r.n === false && r.s === true && call === true ? true : { r, call };
  });

  // 이후 모두 고치기 모양: 뒤 회차 지우기 + 참여 칸 + 알람 고치기 · 만들기 · 지우기 + 규칙 비우기 + 약속 행 + 재시도 기록
  const fullUpdate = (over = {}) => ({
    deletes: [id(2), id(3)],
    participants: [
      entry(U1, 10, { fields, alarm_updates: [{ alarm_id: id(100), patch: patchOf() }], alarm_inserts: [insertOf(102, 'DEPARTURE')], alarm_removes: [id(101)] }),
      entry(U1, 10, { alarm_updates: [{ alarm_id: id(102), patch: patchOf({ alarm_type: 'DEPARTURE', sound_key: 'again' }) }] }),
    ],
    clearRule: true,
    patch: { title: '고친 수업', appointment_at: '2030-03-04T02:00:00+00:00', dest_name: '도서관', dest_lat: 37.5, dest_lng: 127.0, importance: 'HIGH', recurrence_rule: null, exception_kind: null },
    attempts: { after: '2030-03-04' },
    ...over,
  });

  await check('수정 함수: 고치기 한 번 — 뒤 회차 · 참여 칸 · 알람 고치기 · 만들기 · 지우기 · 규칙 · 약속 행 · 재시도 기록이 같이 바뀌고, 항목마다 고친 것 ‖ 만든 것을 서버가 읽는 칸 그대로 돌려줌', async () => {
    await seedSeries();
    const r = await apply(fullUpdate());
    await su();
    const [ap] = await q(`select title, dest_name, importance, recurrence_rule, exception_kind, appointment_at = '2030-03-04T02:00:00Z' as moved from public.appointments where appointment_id = $1`, [id(1)]);
    const [left] = await q(`select count(*)::int as n from public.appointments where creator_id = $1`, [U1]);
    const [pt] = await q(`select est_travel_minutes, prepare_minutes from public.appointment_participants where participant_id = $1`, [id(10)]);
    const als = await q(`select alarm_id, sound_key from public.alarms where user_id = $1 order by alarm_id`, [U1]);
    const attempts = (await q(`select occurrence_on::text as d from public.roll_attempts where user_id = $1`, [U1])).map((x) => x.d);
    await clean();
    const keys = (row) => JSON.stringify(Object.keys(row).sort());
    return r.status === 'OK' && r.alarms.length === 2
      && JSON.stringify(r.alarms.map((list) => list.map((a) => a.alarm_id))) === JSON.stringify([[id(100), id(102)], [id(102)]])
      && keys(r.alarms[0][0]) === JSON.stringify([...COLS].sort()) && r.alarms[0][1].snooze_limit === 3 && r.alarms[0][1].user_id === U1 && r.alarms[1][0].sound_key === 'again'
      && ap.title === '고친 수업' && ap.dest_name === '도서관' && ap.importance === 'HIGH' && ap.recurrence_rule === null && ap.exception_kind === null && ap.moved && left.n === 1
      && pt.est_travel_minutes === 45 && pt.prepare_minutes === 50
      && JSON.stringify(als.map((a) => [a.alarm_id, a.sound_key])) === JSON.stringify([[id(100), 'new'], [id(102), 'again']])
      && JSON.stringify(attempts) === JSON.stringify(['2030-03-01'])
      ? true : { r, ap, left, pt, als, attempts };
  });

  await check('수정 함수 원자성: 어느 단계에서 실패해도(알람 만들기 유일 제약 · 없는 알람 · 약속 행 제약 · 재시도 기록 날짜) 뒤 회차 지우기부터 앞선 쓰기가 전부 취소됨', async () => {
    await seedSeries();
    const before = await snapshot();
    const base = fullUpdate();
    const cases = {
      unique: fullUpdate({ participants: [...base.participants, entry(U1, 10, { alarm_inserts: [insertOf(103, 'WAKE')] })] }),
      missingAlarm: fullUpdate({ participants: [...base.participants, entry(U1, 10, { alarm_updates: [{ alarm_id: id(999), patch: patchOf() }] })] }),
      badRow: fullUpdate({ patch: { ...base.patch, importance: 'WRONG' } }),
      badAttempts: fullUpdate({ attempts: { after: 'not-a-date' } }),
    };
    const out = {};
    for (const [name, args] of Object.entries(cases)) out[name] = { error: await errorOf(args), same: (await snapshot()) === before };
    await clean();
    const codes = { unique: '23505', missingAlarm: 'P0002', badRow: '22P02', badAttempts: '22007' };
    return Object.entries(codes).every(([name, code]) => out[name].error.startsWith(code) && out[name].same) ? true : out;
  });

  await check('수정 함수 권한: 남의 개인 약속은 P0002, 남의 참여 · 알람 · 남의 약속 지우기는 거절, 다른 참여 조건의 알람은 P0002 — 어느 것도 아무것도 안 바꿈', async () => {
    await seedSeries();
    const before = await snapshot();
    const out = {
      otherTarget: await errorOf({ target: id(90), patch: { title: 'x' } }),
      otherDelete: await errorOf({ deletes: [id(90)], action: 'DELETE' }),
      otherParticipant: await errorOf({ participants: [entry(U2, 900, { alarm_removes: [id(9000)] })] }),
      stolenParticipant: await errorOf({ participants: [entry(U1, 900)] }),
      otherAlarm: await errorOf({ participants: [entry(U1, 10, { alarm_updates: [{ alarm_id: id(200), patch: patchOf() }] })] }),
      otherSeriesDelete: await errorOf({ target: id(90), user: U2, action: 'DELETE', deletes: [id(2)] }),
    };
    // 지우기 목록에 다른 참여 조건의 알람을 넣으면 안 지움 (본인 참여의 것만)
    await apply({ participants: [entry(U1, 10, { alarm_removes: [id(200), id(9000)] })] });
    const same = (await snapshot()) === before;
    await clean();
    return out.otherTarget.startsWith('P0002') && out.otherDelete.startsWith('42501')
      && out.otherParticipant.startsWith('42501') && out.stolenParticipant.startsWith('P0002') && out.otherAlarm.startsWith('P0002') && out.otherSeriesDelete.startsWith('42501') && same
      ? true : { out, same };
  });

  await check('수정 함수: 허용하지 않은 칸(만든 사람 · 알람 원래 시각 · 출발 기록 · 모르는 expect 칸)은 22023, 아무것도 안 바뀜', async () => {
    await seedSeries();
    const before = await snapshot();
    const out = [
      await errorOf({ patch: { creator_id: U2 } }),
      await errorOf({ participants: [entry(U1, 10, { fields: { departed_at: FUTURE } })] }),
      await errorOf({ participants: [entry(U1, 10, { alarm_updates: [{ alarm_id: id(100), patch: { original_scheduled_at: FUTURE } }] })] }),
      await errorOf({ participants: [entry(U1, 10, { alarm_inserts: [{ ...insertOf(104, 'ARRIVE'), user_id: U2 }] })] }),
      await errorOf({ expect: { version: 1 }, patch: { title: 'x' } }),
      await errorOf({ participants: [entry(U1, 10, { alarm_updates: [{ alarm_id: id(100), patch: patchOf(), expect: { sound_key: 'old' } }] })] }),
      await errorOf({ action: 'NOPE' }),
    ];
    const same = (await snapshot()) === before;
    await clean();
    return out.every((e) => e.startsWith('22023')) && same ? true : { out, same };
  });

  await check('수정 함수: p_expect가 지금 값과 다르면 EDIT_CONFLICT(P0001)이고 아무것도 안 바뀜, 같으면(시간대 글자가 달라도) 씀', async () => {
    await seedSeries();
    const before = await snapshot();
    const wrongAt = await errorOf({ expect: { appointment_at: NEXT, dest_name: '학교' }, patch: { title: 'x' } });
    const wrongName = await errorOf({ expect: { appointment_at: FUTURE, dest_name: '다른 곳' }, patch: { title: 'x' } });
    const same = (await snapshot()) === before;
    const ok = await errorOf({ expect: { appointment_at: '2030-03-04T10:00:00+09:00', dest_name: '학교' }, patch: { title: '맞음' } });
    await su();
    const [ap] = await q(`select title from public.appointments where appointment_id = $1`, [id(1)]);
    await clean();
    return wrongAt === 'P0001 EDIT_CONFLICT' && wrongName === 'P0001 EDIT_CONFLICT' && same && ok === 'OK' && ap.title === '맞음' ? true : { wrongAt, wrongName, same, ok, ap };
  });

  // 서버가 읽는 것처럼 — 약속 행의 판(updated_at) 글자
  const versionOf = async (n) => {
    await su();
    const [r] = await q(`select to_jsonb(a) ->> 'updated_at' as v from public.appointments a where a.appointment_id = $1`, [id(n)]);
    return r.v;
  };

  await check('수정 함수 2-12: 두 기기가 같은 판(updated_at)을 보내면 먼저 것만 써지고 뒤 것은 EDIT_CONFLICT — 아무것도 안 바뀜, 새 판이면 씀', async () => {
    await seedSeries();
    const seen = await versionOf(1);
    const first = await errorOf({ expect: { updated_at: seen }, patch: { title: '첫 기기' } });
    const before = await snapshot();
    const second = await errorOf({ expect: { updated_at: seen }, patch: { title: '둘째 기기' }, participants: [entry(U1, 10, { alarm_removes: [id(100)] })] });
    const same = (await snapshot()) === before;
    const fresh = await versionOf(1);
    const retry = await errorOf({ expect: { updated_at: fresh }, patch: { title: '둘째 기기' } });
    await clean();
    return first === 'OK' && second === 'P0001 EDIT_CONFLICT' && same && fresh !== seen && retry === 'OK' ? true : { first, second, same, seen, fresh, retry };
  });

  await check('수정 함수 2-12: 알람 expect — 켜짐 · 시각이 읽은 값과 같으면 쓰고, 그사이 꺼졌거나 옮겨졌거나 없어졌으면 EDIT_CONFLICT(아무것도 안 바뀜). expect 없이 없는 알람은 P0002', async () => {
    await seedSeries();
    const write = (alarm, expect) => ({ patch: { title: 'x' }, participants: [entry(U1, 10, { alarm_updates: [{ alarm_id: id(alarm), patch: patchOf(), ...(expect ? { expect } : {}) }] })] });
    const before = await snapshot();
    const out = {
      off: await errorOf(write(100, { is_enabled: false, scheduled_at: FUTURE })),
      moved: await errorOf(write(100, { is_enabled: true, scheduled_at: NEXT })),
      gone: await errorOf(write(999, { is_enabled: true, scheduled_at: FUTURE })),
      goneNoExpect: await errorOf(write(999)),
    };
    const same = (await snapshot()) === before;
    const ok = await errorOf(write(100, { is_enabled: true, scheduled_at: '2030-03-04T10:00:00+09:00' }));
    await clean();
    return out.off === 'P0001 EDIT_CONFLICT' && out.moved === 'P0001 EDIT_CONFLICT' && out.gone === 'P0001 EDIT_CONFLICT' && out.goneNoExpect.startsWith('P0002') && same && ok === 'OK' ? true : { out, same, ok };
  });

  await check('수정 함수 2-12: 공동 약속의 다른 참여자가 빠졌거나(참여 행 없음) 그룹을 나갔으면 EDIT_CONFLICT — 내 것까지 아무것도 안 바뀜. 남의 다른 약속 참여는 여전히 42501', async () => {
    await seedGroup();
    await appointment(91, FUTURE, { owner: U2 });
    await participant(910, 91, U2);
    const mine = entry(U1, 500, { alarm_updates: [{ alarm_id: id(5000), patch: patchOf() }] });
    const args = { target: id(50), patch: { title: 'x' }, participants: [mine, entry(U2, 501, { fields })] };
    await su();
    await q(`delete from public.appointment_participants where participant_id = $1`, [id(501)]);
    const before = await snapshot();
    const left = await errorOf(args);
    const elsewhere = await errorOf({ ...args, participants: [mine, entry(U2, 910, { fields })] });
    const same = (await snapshot()) === before;
    await clean();
    return left === 'P0001 EDIT_CONFLICT' && elsewhere.startsWith('42501') && same ? true : { left, elsewhere, same };
  });

  await check('수정 함수: 이번만 지우기(알람 지우기 + CANCELED 표시) · 이후 모두 지우기(회차 · 규칙 · 재시도 기록 전부)', async () => {
    await seedSeries();
    await apply({ action: 'DELETE', participants: [entry(U1, 10, { alarm_removes: [id(100), id(101)] })], patch: { exception_kind: 'CANCELED' } });
    await su();
    const [one] = await q(`select exception_kind, (select count(*)::int from public.alarms where participant_id = $2) as n from public.appointments where appointment_id = $1`, [id(1), id(10)]);
    await apply({ action: 'DELETE', target: id(2), deletes: [id(2), id(3)], clearRule: true, attempts: { all: true } });
    await su();
    const rows = await q(`select appointment_id, recurrence_rule from public.appointments where creator_id = $1`, [U1]);
    const [rest] = await q(`select (select count(*)::int from public.roll_attempts where user_id = $1) as rt, (select count(*)::int from public.alarms where user_id = $1) as al`, [U1]);
    await clean();
    return one.exception_kind === 'CANCELED' && one.n === 0 && rows.length === 1 && rows[0].appointment_id === id(1) && rows[0].recurrence_rule === null && rest.rt === 0 && rest.al === 0 ? true : { one, rows, rest };
  });

  await check('수정 함수: 없는 약속 — 지우기 · 빠지기는 GONE(아무것도 안 씀), 고치기 · 되돌리기는 P0002', async () => {
    await seedSeries();
    const before = await snapshot();
    const gone = await apply({ action: 'DELETE', target: id(777), deletes: [id(1)] });
    const left = await apply({ action: 'LEAVE', target: id(777) });
    const upd = await errorOf({ target: id(777), patch: { title: 'x' } });
    const res = await errorOf({ action: 'RESTORE', target: id(777), patch: { exception_kind: 'EDITED' } });
    const same = (await snapshot()) === before;
    await clean();
    return gone.status === 'GONE' && gone.alarms.length === 0 && left.status === 'GONE' && upd.startsWith('P0002') && res.startsWith('P0002') && same ? true : { gone, left, upd, res, same };
  });

  await check('수정 함수 공동 약속: 참여 중인 그룹원(만든 사람 아님)이 고치면 다른 참여자의 참여 · 알람까지 한 번에, 마지막 사람에서 실패하면 전부 취소', async () => {
    await seedGroup();
    const before = await snapshot();
    const mine = entry(U2, 501, { fields, alarm_updates: [{ alarm_id: id(5001), patch: patchOf() }] });
    const other = entry(U1, 500, { fields, alarm_updates: [{ alarm_id: id(5000), patch: patchOf() }] });
    const args = { user: U2, target: id(50), expect: { appointment_at: FUTURE, dest_name: '학교' }, participants: [mine, other], patch: { title: '같이 고침', appointment_at: '2030-03-04T00:30:00+00:00' } };
    const bad = await errorOf({ ...args, participants: [mine, { ...other, alarm_updates: [{ alarm_id: id(999), patch: patchOf() }] }] });
    const same = (await snapshot()) === before;
    const r = await apply(args);
    await su();
    const als = await q(`select sound_key from public.alarms where alarm_id in ($1, $2)`, [id(5000), id(5001)]);
    const [ap] = await q(`select title, creator_id from public.appointments where appointment_id = $1`, [id(50)]);
    await clean();
    return bad.startsWith('P0002') && same && r.status === 'OK' && als.every((a) => a.sound_key === 'new') && ap.title === '같이 고침' && ap.creator_id === U1 ? true : { bad, same, r, als, ap };
  });

  await check('수정 함수 공동 약속 권한: 그룹 밖 사람은 P0002 · 나간 참여자의 행이 있으면 EDIT_CONFLICT(2-12) · 지난 날로 옮기기(42501) · 반복 규칙 비우기(22023) — 아무것도 안 바뀜', async () => {
    const group = await seedGroup();
    const before = await snapshot();
    const outsider = await errorOf({ user: U3, target: id(50), patch: { title: 'x' } });
    const outsiderDelete = await errorOf({ user: U3, action: 'DELETE', target: id(50), deletes: [id(50)] });
    const toPast = await errorOf({ target: id(50), patch: { appointment_at: PAST } });
    const rule = await errorOf({ target: id(50), clearRule: true });
    const same = (await snapshot()) === before;
    await su();
    await q(`update public.group_members set invite_status = 'LEFT' where group_id = $1 and user_id = $2`, [group, U2]); // 나가면 앞으로 약속의 참여는 트리거가 지움
    await participant(502, 50, U2); // 남아 있는 참여 행이 있더라도 못 씀
    const leftBefore = await snapshot();
    const leftMember = await errorOf({ target: id(50), participants: [entry(U2, 502, { fields })] });
    const leftSelf = await errorOf({ user: U2, target: id(50), patch: { title: 'x' } });
    const leftSame = (await snapshot()) === leftBefore;
    await clean();
    return outsider.startsWith('P0002') && outsiderDelete.startsWith('P0002') && toPast.startsWith('42501') && rule.startsWith('22023') && same && leftMember === 'P0001 EDIT_CONFLICT' && leftSelf.startsWith('P0002') && leftSame
      ? true : { outsider, outsiderDelete, toPast, rule, same, leftMember, leftSelf, leftSame };
  });

  await check('수정 함수 공동 약속: 지난 약속은 고치기 P0002 · 지우기 EDIT_FORBIDDEN, 빠지기는 내 참여 · 알람만 지움, 안 지난 약속은 참여 중인 그룹원이 지움', async () => {
    await seedGroup(PAST);
    const before = await snapshot();
    const upd = await errorOf({ target: id(50), patch: { title: 'x' } });
    const del = await errorOf({ action: 'DELETE', target: id(50), deletes: [id(50)] });
    const same = (await snapshot()) === before;
    await clean();
    await seedGroup();
    const left = await apply({ user: U2, action: 'LEAVE', target: id(50) });
    await su();
    const [c] = await q(`select (select count(*)::int from public.appointment_participants where appointment_id = $1) as pt, (select count(*)::int from public.alarms where user_id = $2) as mine, (select count(*)::int from public.alarms where user_id = $3) as other`, [id(50), U2, U1]);
    const personal = await (async () => { await appointment(51, FUTURE); return errorOf({ action: 'LEAVE', target: id(51) }); })();
    await apply({ user: U2, action: 'DELETE', target: id(50), deletes: [id(50)] });
    await su();
    const [gone] = await q(`select count(*)::int as n from public.appointments where appointment_id = $1`, [id(50)]);
    await clean();
    return upd.startsWith('P0002') && del === 'P0001 EDIT_FORBIDDEN' && same && left.status === 'OK' && c.pt === 1 && c.mine === 0 && c.other === 1 && personal.startsWith('22023') && gone.n === 0
      ? true : { upd, del, same, left, c, personal, gone };
  });

  await check('수정 함수 빠지기: 밖의 사람은 P0002, 약속을 지우거나 고치는 인자 · 남의 항목은 42501 — 아무것도 안 바뀜. 그룹을 나간 만든 사람은 남은 내 참여를 지움', async () => {
    await seedGroup();
    const before = await snapshot();
    const outsider = await errorOf({ user: U3, action: 'LEAVE', target: id(50) });
    const withDelete = await errorOf({ user: U2, action: 'LEAVE', target: id(50), deletes: [id(50)] });
    const withPatch = await errorOf({ user: U2, action: 'LEAVE', target: id(50), patch: { title: 'x' } });
    const withRule = await errorOf({ user: U2, action: 'LEAVE', target: id(50), clearRule: true });
    const withAttempts = await errorOf({ user: U2, action: 'LEAVE', target: id(50), attempts: { all: true } });
    const withOthers = await errorOf({ user: U2, action: 'LEAVE', target: id(50), participants: [entry(U1, 500, { alarm_removes: [id(5000)] })] });
    const same = (await snapshot()) === before;
    await clean();
    const pastGroup = await seedGroup(PAST);
    await su();
    await q(`update public.group_members set invite_status = 'LEFT' where group_id = $1 and user_id = $2`, [pastGroup, U1]); // 만든 사람이 나감 — 지난 약속은 만든 사람 칸 · 참여가 남음
    const creator = await apply({ action: 'LEAVE', target: id(50) });
    await su();
    const [c] = await q(`select count(*)::int as n from public.appointment_participants where appointment_id = $1 and user_id = $2`, [id(50), U1]);
    await clean();
    return outsider.startsWith('P0002') && [withDelete, withPatch, withRule, withAttempts, withOthers].every((e) => e.startsWith('42501')) && same && creator.status === 'OK' && c.n === 0
      ? true : { outsider, withDelete, withPatch, withRule, withAttempts, withOthers, same, creator, c };
  });

  await check('수정 함수: 지난 공동 약속 되돌리기는 P0002, 나간 그룹 약속의 내 참여는 못 씀(42501) — 아무것도 안 바뀜', async () => {
    await seedGroup(PAST);
    const before = await snapshot();
    const restore = await errorOf({ action: 'RESTORE', target: id(50), patch: { exception_kind: 'EDITED' } });
    const restoreSame = (await snapshot()) === before;
    await clean();
    const group = await seedGroup(PAST);
    await appointment(52, FUTURE, { owner: U2 }); // 내(U2) 개인 약속 — 이것을 고치면서 나간 그룹의 참여를 같이 쓰려 함
    await su();
    await q(`update public.group_members set invite_status = 'LEFT' where group_id = $1 and user_id = $2`, [group, U2]); // 지난 약속의 참여는 남음
    const leftBefore = await snapshot();
    const stale = await errorOf({ user: U2, target: id(52), participants: [entry(U2, 501, { fields })] });
    const leftSame = (await snapshot()) === leftBefore;
    await clean();
    return restore.startsWith('P0002') && restoreSame && stale.startsWith('42501') && leftSame ? true : { restore, restoreSame, stale, leftSame };
  });

  await check('수정 함수: 항목 · 알람 고치기 · p_clear_attempts의 모르는 칸과 객체가 아닌 fields는 22023 — 아무것도 안 바뀜', async () => {
    await seedSeries();
    const before = await snapshot();
    const base = entry(U1, 10, {});
    const results = {
      entry: await errorOf({ participants: [{ ...base, alarm_remove: [id(100)] }] }),
      fields: await errorOf({ participants: [{ ...base, fields: [] }] }),
      update: await errorOf({ participants: [{ ...base, alarm_updates: [{ alarm_id: id(100), patch: patchOf(), expected: {} }] }] }),
      attempts: await errorOf({ action: 'DELETE', attempts: { al: true } }),
    };
    const same = (await snapshot()) === before;
    await clean();
    return Object.values(results).every((e) => e.startsWith('22023')) && same ? true : { ...results, same };
  });

  await check('수정 함수: 친구가 제안해 바뀐 알람(original_scheduled_at)은 새 시각을 쓰면 원래 시각 두 칸이 비워짐(guard_alarm_original) · 시각이 같으면 그대로', async () => {
    await seedSeries();
    await su();
    await q(`select set_config('app.alarm_apply', 'on', false)`);
    await q(`update public.alarms set scheduled_at = scheduled_at - interval '5 minutes', original_scheduled_at = scheduled_at, original_time_source = 'AUTO' where alarm_id = any ($1)`, [[id(100), id(101)]]);
    await q(`select set_config('app.alarm_apply', '', false)`);
    const [same] = await q(`select scheduled_at from public.alarms where alarm_id = $1`, [id(101)]);
    const r = await apply({ participants: [entry(U1, 10, { alarm_updates: [
      { alarm_id: id(100), patch: patchOf() },
      { alarm_id: id(101), patch: patchOf({ alarm_type: 'PREPARE', scheduled_at: new Date(same.scheduled_at).toISOString() }) },
    ] })] });
    await clean();
    const [moved, kept] = r.alarms[0];
    return moved.original_scheduled_at === null && moved.original_time_source === null && kept.original_scheduled_at !== null && kept.original_time_source === 'AUTO' ? true : r.alarms;
  });
}

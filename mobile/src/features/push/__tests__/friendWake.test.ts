import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { RingPackage } from '@capstone/alarm-core';

import { findFriendWakePackage, friendWakeNotice, isFriendWakePush, overrideForFriendWake, resetFriendWake, ringFriendWake } from '../friendWake';

// 친구 깨우기 = 받는 사람 폰에서 기상 알람 울림. 바깥(알람 코어 · Supabase · 로그인 · 모드 · 알림)만 가짜
const mockRingNow = jest.fn<(pkg: RingPackage) => Promise<void>>();
const mockGetRinging = jest.fn<() => Promise<unknown>>();
const mockPending = jest.fn<() => Promise<{ eventType: string; alarmId: string; alarmType: string; at: number }[]>>();
const mockUser = jest.fn<() => Promise<string | null>>();
const mockIsMock = jest.fn<() => boolean>();
const mockSchedule = jest.fn<(request: { content: { title: string; body: string; data: Record<string, unknown> }; trigger: unknown }) => Promise<string>>();
const mockPermission = jest.fn<() => Promise<{ granted: boolean }>>();
type Reply = { data: unknown; error: unknown };
const queues: Record<string, Reply[]> = {}; // supabase 읽기 응답 — 표마다, 부른 차례대로
const queries: { table: string; calls: [string, unknown[]][] }[] = [];

jest.mock('@capstone/alarm-core', () => ({ ringNow: (pkg: RingPackage) => mockRingNow(pkg), getRinging: () => mockGetRinging(), getPendingEvents: () => mockPending() }));
jest.mock('@/lib/user', () => ({ currentUserId: () => mockUser() }));
jest.mock('@/lib/mode', () => ({ isMock: () => mockIsMock() }));
jest.mock('@/features/location/native', () => ({
  nativeNotifications: () => ({ getPermissionsAsync: () => mockPermission(), scheduleNotificationAsync: (r: never) => mockSchedule(r) }),
  errorText: (e: unknown) => String(e),
}));
jest.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const q = { table, calls: [] as [string, unknown[]][] };
      queries.push(q);
      const builder: Record<string, unknown> = {};
      const reply = () => (queues[table]?.shift() ?? { data: [], error: null }) as Reply;
      for (const name of ['select', 'eq', 'gte', 'lte', 'order', 'limit', 'in']) {
        builder[name] = (...args: unknown[]) => {
          q.calls.push([name, args]);
          return builder;
        };
      }
      builder.maybeSingle = () => {
        const r = reply();
        return Promise.resolve({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error });
      };
      builder.then = (resolve: (v: unknown) => unknown) => resolve(reply());
      return builder;
    },
  },
}));

const QUICK = { waitMs: 30, stepMs: 5 }; // 울림 확인 대기(시험용 짧게)
const ME = 'user-me';
const WAKE = '11111111-1111-4111-8111-111111111111';
const DEPART = '22222222-2222-4222-8222-222222222222';
const PART = '33333333-3333-4333-8333-333333333333';
const NOW = Date.parse('2026-11-30T22:30:00Z'); // 한국 12/1 07:30
const iso = (minutesFromNow: number) => new Date(NOW + minutesFromNow * 60_000).toISOString();

const ping = (over: Record<string, unknown> = {}) => ({ kind: 'WAKE_PING', silent: true, recipientUserId: ME, path: '/wake', groupId: 'g1', senderName: '수연', ...over });

const wakeRow = (over: Record<string, unknown> = {}) => ({
  alarm_id: WAKE,
  alarm_type: 'WAKE',
  scheduled_at: iso(-30),
  intensity: 'NORMAL',
  voice_tone: 'NEUTRAL',
  sound_key: 'theme_default',
  vibration: null,
  snooze_limit: 3,
  is_enabled: true,
  participant_id: PART,
  routine_id: null,
  appointment_participants: { est_travel_minutes: 40, departed_at: null, arrived_at: null, appointments: { title: '팀 회의', appointment_at: iso(120), dest_name: '학교', group_id: 'g1' } },
  routines: null,
  ...over,
});
const departRows = (minutes: number) => [{ alarm_id: DEPART, scheduled_at: iso(minutes) }];

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  for (const k of Object.keys(queues)) delete queues[k];
  queries.length = 0;
  mockPending.mockResolvedValue([]);
  resetFriendWake();
  mockUser.mockResolvedValue(ME);
  mockIsMock.mockReturnValue(false);
  mockRingNow.mockResolvedValue(undefined);
  // 울리기 전엔 null, ringNow를 부른 뒤엔 그 알람이 울리는 중 (실제 폰은 1초쯤 뒤 울림 시작)
  mockGetRinging.mockImplementation(async () => (mockRingNow.mock.calls.length > 0 ? { id: mockRingNow.mock.calls[mockRingNow.mock.calls.length - 1][0].alarmId } : null));
  mockPermission.mockResolvedValue({ granted: true });
  mockSchedule.mockResolvedValue('id');
});

const clearQueues = () => {
  for (const k of Object.keys(queues)) delete queues[k];
};
const push = (table: string, data: unknown, error: unknown = null) => (queues[table] ??= []).push({ data, error });

// 코드가 읽는 순서대로 응답을 채움 — 알람 목록 · 울림/확정 기록 · (고른 알람의) 출발 알람 · 그날 하루 기록
const feed = (wake: unknown[], depart: unknown = [], events: unknown[] = [], record: unknown = null) => {
  clearQueues(); // 앞 호출에서 안 읽힌 응답이 남아 다음 호출에 섞이지 않게
  push('alarms', wake);
  push('alarm_events', events);
  push('alarms', depart);
  push('daily_records', record);
};
const event = (alarm_id: string, event_type: string) => ({ alarm_id, event_type });

describe('isFriendWakePush — 조용한 깨우기 푸시만', () => {
  it('silent인 WAKE_PING만 true, 보이는 깨우기(옛 서버) · 다른 종류는 false', () => {
    expect(isFriendWakePush(ping())).toBe(true);
    expect(isFriendWakePush(ping({ silent: 'true' }))).toBe(true);
    expect(isFriendWakePush(ping({ silent: undefined }))).toBe(false);
    expect(isFriendWakePush(ping({ kind: 'WAKE_MISSED' }))).toBe(false);
    expect(isFriendWakePush(null)).toBe(false);
  });
});

describe('overrideForFriendWake — 한 줄 · 강도 덮어쓰기', () => {
  const base: RingPackage = { alarmId: WAKE, type: 'WAKE', atMillis: NOW - 1_800_000, title: '팀 회의', subtitle: '오전 9:30 · 학교', intensity: 'SOFT', snoozeLimit: 3, voiceText: '좋은 아침이에요', soundKey: 'theme_calm', vibration: 'NONE', voiceTone: 'CALM', departAt: NOW + 1_500_000 };
  const minutes = (m: number) => NOW + m * 60_000;

  it('alarmId · 시각 · 제목 · 음성 문장은 그대로, notice만 "○○님이 깨워요" (이름 없으면 친구)', () => {
    const out = overrideForFriendWake(base, { senderName: '수연', departMs: minutes(120), nowMs: NOW });
    expect(out).toMatchObject({ alarmId: WAKE, type: 'WAKE', atMillis: NOW, title: '팀 회의', voiceText: '좋은 아침이에요', notice: '수연님이 깨워요' });
    expect(friendWakeNotice(undefined)).toBe('친구님이 깨워요');
    expect(friendWakeNotice('  ')).toBe('친구님이 깨워요');
  });

  it('출발까지 남은 분 → 약 · 중 · 강, 네 축이 모두 같은 단계 (알람 자체가 약일 때)', () => {
    const pick = (m: number) => {
      const p = overrideForFriendWake(base, { departMs: minutes(m), nowMs: NOW });
      return [p.intensity, p.voiceTone, p.soundKey, p.vibration];
    };
    expect(pick(90)).toEqual(['SOFT', 'CALM', 'theme_calm', 'NONE']);
    expect(pick(45)).toEqual(['NORMAL', 'NEUTRAL', 'theme_default', 'SHORT_REPEAT']);
    expect(pick(25)).toEqual(['STRONG', 'DIRECT', 'theme_urgent', 'STRONG_CONTINUOUS']);
    expect(pick(-10)).toEqual(['STRONG', 'DIRECT', 'theme_urgent', 'STRONG_CONTINUOUS']); // 출발이 지났어도 강
  });

  it('알람 자체 강도가 더 세면 그대로 (친구 알람이 원래 알람보다 약해지지 않음)', () => {
    const strong = { ...base, intensity: 'STRONG' as const };
    expect(overrideForFriendWake(strong, { departMs: minutes(180), nowMs: NOW }).intensity).toBe('STRONG');
    const normal = { ...base, intensity: 'NORMAL' as const };
    const out = overrideForFriendWake(normal, { departMs: minutes(180), nowMs: NOW });
    expect(out.intensity).toBe('NORMAL');
    expect(out.soundKey).toBe('theme_calm'); // 축은 따로 — 소리 키는 원래 단계(약) 그대로
  });
});

describe('overrideForFriendWake — 축마다 max(시간 단계, 그 축 원래 단계)', () => {
  const NOW2 = NOW;
  const mixed: RingPackage = { alarmId: WAKE, type: 'WAKE', atMillis: NOW - 1_800_000, title: 't', intensity: 'NORMAL', snoozeLimit: 3, soundKey: 'theme_urgent', vibration: 'NONE', voiceTone: 'DIRECT' };

  it('시간 단계가 약해도 원래 강했던 축(소리 · 말소리)은 그대로, 약한 축(진동)만 시간 단계로 올림', () => {
    const out = overrideForFriendWake(mixed, { departMs: NOW2 + 45 * 60_000, nowMs: NOW2 }); // 시간 단계 중
    expect([out.intensity, out.soundKey, out.voiceTone, out.vibration]).toEqual(['NORMAL', 'theme_urgent', 'DIRECT', 'SHORT_REPEAT']);
  });

  it('시간 단계가 더 센 축은 시간 단계 (강)', () => {
    const out = overrideForFriendWake({ ...mixed, intensity: 'SOFT', soundKey: 'theme_calm', voiceTone: 'CALM' }, { departMs: NOW2 + 10 * 60_000, nowMs: NOW2 });
    expect([out.intensity, out.soundKey, out.voiceTone, out.vibration]).toEqual(['STRONG', 'theme_urgent', 'DIRECT', 'STRONG_CONTINUOUS']);
  });

  it('진동이 비었거나 모르는 소리 키면 전체 강도를 따름', () => {
    const out = overrideForFriendWake({ ...mixed, intensity: 'STRONG', soundKey: 'my_custom', vibration: undefined, voiceTone: undefined }, { departMs: null, nowMs: NOW2 });
    expect([out.intensity, out.soundKey, out.voiceTone, out.vibration]).toEqual(['STRONG', 'theme_urgent', 'DIRECT', 'STRONG_CONTINUOUS']);
  });
});

describe('findFriendWakePackage — 판정한 알람 찾기', () => {
  it('내 기상 알람 중 (지금 − 18시간) ~ 지금 사이를 읽고, 같은 약속의 출발 알람 시각을 따로 읽음', async () => {
    feed([wakeRow()], departRows(25));
    const found = await findFriendWakePackage(ME, NOW, 'g1');
    expect(found?.base).toMatchObject({ alarmId: WAKE, type: 'WAKE', title: '팀 회의', intensity: 'NORMAL', departAt: NOW + 25 * 60_000 });
    expect(found?.base).not.toHaveProperty('groupKey');
    expect(found?.departMs).toBe(NOW + 25 * 60_000);
    expect(found?.confirmed).toBe(false);
    const first = queries[0].calls;
    expect(queries[0].table).toBe('alarms');
    expect(first).toEqual(expect.arrayContaining([['eq', ['user_id', ME]], ['eq', ['alarm_type', 'WAKE']], ['lte', ['scheduled_at', new Date(NOW).toISOString()]]]));
    expect(first.find(([n]) => n === 'gte')?.[1]).toEqual(['scheduled_at', new Date(NOW - 18 * 3_600_000).toISOString()]);
    expect(first.some(([n, args]) => n === 'eq' && args[0] === 'is_enabled')).toBe(false); // 꺼졌어도 울린 알람은 후보
    expect(queries.map((q) => q.table)).toEqual(['alarms', 'alarm_events', 'alarms', 'daily_records']);
    expect(queries[2].calls).toEqual(expect.arrayContaining([['eq', ['participant_id', PART]], ['eq', ['alarm_type', 'DEPARTURE']]]));
  });

  const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'; // 오늘 아침 (가장 최근에 지남)
  const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; // 어제 밤 (더 이른)
  const row = (id: string, minutes: number, group: string | null, over: Record<string, unknown> = {}) =>
    wakeRow({ alarm_id: id, scheduled_at: iso(minutes), appointment_participants: { est_travel_minutes: 40, departed_at: null, arrived_at: null, appointments: { title: id, appointment_at: iso(120), dest_name: null, group_id: group } }, ...over });

  it('푸시의 그룹 약속에 딸린 알람이 우선 (더 이르게 지났어도)', async () => {
    feed([row(A, -30, 'other'), row(B, -600, 'g1')]);
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.base.alarmId).toBe(B);
  });

  it('그룹 알람이 없으면 가장 최근에 지난 알람, groupId가 없는 푸시도 같음', async () => {
    feed([row(B, -600, 'other'), row(A, -30, null)]);
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.base.alarmId).toBe(A);
    feed([row(B, -600, 'g1'), row(A, -30, 'other')]);
    expect((await findFriendWakePackage(ME, NOW, undefined))?.base.alarmId).toBe(A);
  });

  it('꺼진 알람은 울린 기록(TRIGGERED)이 있을 때만 후보 — 폰에 아직 안 올라간 울림 기록도 셈', async () => {
    feed([row(A, -30, 'g1', { is_enabled: false }), row(B, -600, 'g1')]);
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.base.alarmId).toBe(B);
    feed([row(A, -30, 'g1', { is_enabled: false }), row(B, -600, 'g1')], [], [event(A, 'TRIGGERED')]);
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.base.alarmId).toBe(A);
    mockPending.mockResolvedValue([{ eventType: 'TRIGGERED', alarmId: A, alarmType: 'WAKE', at: NOW - 1000 }]);
    feed([row(A, -30, 'g1', { is_enabled: false }), row(B, -600, 'g1')]);
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.base.alarmId).toBe(A);
    mockPending.mockResolvedValue([]);
    feed([row(A, -30, 'g1', { is_enabled: false })]);
    expect(await findFriendWakePackage(ME, NOW, 'g1')).toBeNull(); // 꺼져 있고 울린 적 없음
  });

  it('고른 알람에 WAKE_CONFIRMED 기록 · 그날 daily_records.wake_confirmed_at이 있으면 confirmed', async () => {
    feed([wakeRow()], [], [event(WAKE, 'WAKE_CONFIRMED')]);
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.confirmed).toBe(true);
    feed([row(A, -30, 'g1'), row(B, -600, 'g1')], [], [event(B, 'WAKE_CONFIRMED')]); // 다른 알람의 확정은 무관
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.confirmed).toBe(false);
    feed([wakeRow()], [], [], { wake_confirmed_at: iso(-10) });
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.confirmed).toBe(true);
    const last = queries[queries.length - 1];
    expect(last.table).toBe('daily_records');
    expect(last.calls).toEqual(expect.arrayContaining([['eq', ['user_id', ME]], ['eq', ['record_date', '2026-12-01']]])); // 알람이 울린 날(한국)
  });

  it('폰에 아직 안 올라간 확정 기록도 confirmed', async () => {
    mockPending.mockResolvedValue([{ eventType: 'WAKE_CONFIRMED', alarmId: WAKE, alarmType: 'WAKE', at: NOW - 1000 }]);
    feed([wakeRow()]);
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.confirmed).toBe(true);
  });

  it('기록 읽기가 실패하면 확정 아님으로 보고 울림 (놓치는 것보다 한 번 더 울리는 쪽)', async () => {
    clearQueues();
    push('alarms', [wakeRow()]);
    push('alarm_events', null, new Error('x'));
    push('alarms', []);
    push('daily_records', null, new Error('y'));
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.confirmed).toBe(false);
  });

  it('출발 알람이 없으면 약속 시각 − 이동분, 이동분도 없으면 약속 시각', async () => {
    feed([wakeRow()], []);
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.departMs).toBe(NOW + 80 * 60_000); // 120 − 40
    feed([wakeRow({ appointment_participants: { est_travel_minutes: null, departed_at: null, arrived_at: null, appointments: { title: 'x', appointment_at: iso(120), dest_name: null, group_id: 'g1' } } })], []);
    expect((await findFriendWakePackage(ME, NOW, 'g1'))?.departMs).toBe(NOW + 120 * 60_000);
  });

  it('기상 알람이 없으면 null, 일정 없는 알람이면 출발 시각 null, 읽기 실패는 던짐', async () => {
    feed([]);
    expect(await findFriendWakePackage(ME, NOW, 'g1')).toBeNull();
    feed([wakeRow({ participant_id: null, appointment_participants: null })]);
    const standalone = await findFriendWakePackage(ME, NOW);
    expect(standalone?.departMs).toBeNull();
    expect(standalone?.base.alarmId).toBe(WAKE);
    clearQueues();
    push('alarms', null, new Error('db down'));
    await expect(findFriendWakePackage(ME, NOW, 'g1')).rejects.toThrow('db down');
  });
});

describe('ringFriendWake — 울림 · 알림 대신 분기', () => {
  it('내 계정으로 온 조용한 깨우기면 그 기상 알람 id로 덮어서 울림 (notice · 강도)', async () => {
    feed([wakeRow()], departRows(25)); // 출발까지 25분 → 강
    await ringFriendWake(ping(), NOW, QUICK);
    expect(mockRingNow).toHaveBeenCalledTimes(1);
    expect(mockRingNow.mock.calls[0][0]).toMatchObject({ alarmId: WAKE, type: 'WAKE', atMillis: NOW, notice: '수연님이 깨워요', intensity: 'STRONG', voiceTone: 'DIRECT', soundKey: 'theme_urgent', vibration: 'STRONG_CONTINUOUS' });
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it('출발까지 90분이면 약, 단 알람 자체가 보통이면 보통 (max)', async () => {
    feed([wakeRow({ intensity: 'SOFT', voice_tone: 'CALM', sound_key: 'theme_calm' })], departRows(90));
    await ringFriendWake(ping(), NOW, QUICK);
    expect(mockRingNow.mock.calls[0][0]).toMatchObject({ intensity: 'SOFT' });
    resetFriendWake();
    mockRingNow.mockClear();
    feed([wakeRow({ intensity: 'NORMAL' })], departRows(90));
    await ringFriendWake(ping(), NOW, QUICK);
    expect(mockRingNow.mock.calls[0][0]).toMatchObject({ intensity: 'NORMAL', soundKey: 'theme_default' });
  });

  it('보낸 사람 이름이 없으면 "친구님이 깨워요"', async () => {
    feed([wakeRow()], departRows(25));
    await ringFriendWake(ping({ senderName: undefined }), NOW, QUICK);
    expect(mockRingNow.mock.calls[0][0].notice).toBe('친구님이 깨워요');
  });

  it('가짜 데이터 모드 · 받는 사람이 다른 계정 · 로그인 안 됨 · 보이는 깨우기 · 다른 종류면 아무것도 안 함', async () => {
    mockIsMock.mockReturnValueOnce(true);
    await ringFriendWake(ping(), NOW, QUICK);
    await ringFriendWake(ping({ recipientUserId: 'other' }), NOW, QUICK);
    mockUser.mockResolvedValueOnce(null);
    await ringFriendWake(ping(), NOW, QUICK);
    await ringFriendWake(ping({ silent: undefined }), NOW, QUICK);
    await ringFriendWake(ping({ kind: 'WAKE_MISSED' }), NOW, QUICK);
    expect(mockRingNow).not.toHaveBeenCalled();
    expect(mockSchedule).not.toHaveBeenCalled();
    expect(queries).toHaveLength(0);
  });

  it('이미 기상 확정된 알람이면(기록 · 폰에 남은 기록 · 그날 하루 기록) 울리지도 알림도 안 띄움', async () => {
    feed([wakeRow()], departRows(25), [event(WAKE, 'WAKE_CONFIRMED')]);
    await ringFriendWake(ping(), NOW, QUICK);
    resetFriendWake();
    feed([wakeRow()], departRows(25), [], { wake_confirmed_at: iso(-5) });
    await ringFriendWake(ping(), NOW, QUICK);
    resetFriendWake();
    mockPending.mockResolvedValue([{ eventType: 'WAKE_CONFIRMED', alarmId: WAKE, alarmType: 'WAKE', at: NOW - 1000 }]);
    feed([wakeRow()], departRows(25));
    await ringFriendWake(ping(), NOW, QUICK);
    expect(mockRingNow).not.toHaveBeenCalled();
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it('푸시의 groupId 약속에 딸린 알람으로 울림', async () => {
    const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const other = wakeRow({ alarm_id: OTHER, scheduled_at: iso(-10), appointment_participants: { est_travel_minutes: 40, departed_at: null, arrived_at: null, appointments: { title: 'x', appointment_at: iso(120), dest_name: null, group_id: 'gX' } } });
    feed([other, wakeRow({ scheduled_at: iso(-300) })], departRows(25));
    await ringFriendWake(ping({ groupId: 'g1' }), NOW, QUICK);
    expect(mockRingNow.mock.calls[0][0].alarmId).toBe(WAKE);
  });

  it('ringNow가 성공해도 곧 울림이 시작되지 않으면(백그라운드 서비스 시작 막힘) 로컬 알림으로 대신', async () => {
    feed([wakeRow()], departRows(25));
    mockGetRinging.mockResolvedValue(null); // 끝까지 안 울림
    await ringFriendWake(ping(), NOW, QUICK);
    expect(mockRingNow).toHaveBeenCalledTimes(1);
    expect(mockSchedule).toHaveBeenCalledTimes(1);
    expect(mockSchedule.mock.calls[0][0].content).toMatchObject({ title: '깨우기', body: '수연님이 깨워요' });
  });

  it('다른 알람이 울리고 있어도 이 알람이 아니면 울림 시작으로 안 봄', async () => {
    feed([wakeRow()], departRows(25));
    mockGetRinging.mockImplementation(async () => (mockRingNow.mock.calls.length > 0 ? { id: 'someone-else' } : null));
    await ringFriendWake(ping(), NOW, QUICK);
    expect(mockSchedule).toHaveBeenCalledTimes(1);
  });

  it('이미 울리는 중이면 울리지 않고 같은 문구의 알림 (friend_v1 · 누르면 /wake용 data)', async () => {
    mockGetRinging.mockResolvedValue({ id: 'x' });
    await ringFriendWake(ping(), NOW, QUICK);
    expect(mockRingNow).not.toHaveBeenCalled();
    expect(queries).toHaveLength(0);
    expect(mockSchedule).toHaveBeenCalledTimes(1);
    const request = mockSchedule.mock.calls[0][0];
    expect(request.content).toMatchObject({ title: '깨우기', body: '수연님이 깨워요', data: { kind: 'WAKE_PING', path: '/wake', recipientUserId: ME, groupId: 'g1' } });
    expect(request.trigger).toEqual({ channelId: 'friend_v1' });
  });

  it('기상 알람을 못 찾음 · 읽기 실패 · ringNow 실패면 알림으로 대신, 던지지 않음', async () => {
    feed([]);
    await ringFriendWake(ping(), NOW, QUICK);
    expect(mockRingNow).not.toHaveBeenCalled();
    expect(mockSchedule).toHaveBeenCalledTimes(1);

    resetFriendWake();
    clearQueues();
    push('alarms', null, new Error('db down'));
    await expect(ringFriendWake(ping(), NOW, QUICK)).resolves.toBeUndefined();
    expect(mockSchedule).toHaveBeenCalledTimes(2);

    resetFriendWake();
    feed([wakeRow()], departRows(25));
    mockRingNow.mockRejectedValueOnce(new Error('native missing'));
    await expect(ringFriendWake(ping(), NOW, QUICK)).resolves.toBeUndefined();
    expect(mockRingNow).toHaveBeenCalledTimes(1);
    expect(mockSchedule).toHaveBeenCalledTimes(3);
  });

  it('알림 권한이 없으면 알림도 조용히 건너뜀', async () => {
    mockPermission.mockResolvedValue({ granted: false });
    feed([]);
    await ringFriendWake(ping(), NOW, QUICK);
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it('같은 푸시가 두 곳(백그라운드 작업 · 앞에 있을 때 리스너)에 와도 한 번만 울림, 5분 뒤 새 깨우기는 다시 울림', async () => {
    feed([wakeRow()], departRows(25));
    await ringFriendWake(ping(), NOW, QUICK);
    await ringFriendWake(ping(), NOW + 2_000, QUICK);
    expect(mockRingNow).toHaveBeenCalledTimes(1);
    expect(mockSchedule).not.toHaveBeenCalled(); // 중복은 알림도 안 띄움
    feed([wakeRow()], departRows(25));
    mockGetRinging.mockResolvedValueOnce(null); // 앞 울림은 이미 끝남
    await ringFriendWake(ping(), NOW + 5 * 60_000, QUICK);
    expect(mockRingNow).toHaveBeenCalledTimes(2);
  });
});

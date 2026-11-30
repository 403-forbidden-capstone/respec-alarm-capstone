import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { RingPackage } from '@capstone/alarm-core';

import { findFriendWakePackage, friendWakeNotice, isFriendWakePush, overrideForFriendWake, resetFriendWake, ringFriendWake } from '../friendWake';

// 친구 깨우기 = 받는 사람 폰에서 기상 알람 울림. 바깥(알람 코어 · Supabase · 로그인 · 모드 · 알림)만 가짜
const mockRingNow = jest.fn<(pkg: RingPackage) => Promise<void>>();
const mockGetRinging = jest.fn<() => Promise<unknown>>();
const mockUser = jest.fn<() => Promise<string | null>>();
const mockIsMock = jest.fn<() => boolean>();
const mockSchedule = jest.fn<(request: { content: { title: string; body: string; data: Record<string, unknown> }; trigger: unknown }) => Promise<string>>();
const mockPermission = jest.fn<() => Promise<{ granted: boolean }>>();
const queue: { data: unknown; error: unknown }[] = []; // supabase 읽기 응답 — 부른 차례대로
const queries: { table: string; calls: [string, unknown[]][] }[] = [];

jest.mock('@capstone/alarm-core', () => ({ ringNow: (pkg: RingPackage) => mockRingNow(pkg), getRinging: () => mockGetRinging() }));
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
      for (const name of ['select', 'eq', 'gte', 'lte', 'order', 'limit']) {
        builder[name] = (...args: unknown[]) => {
          q.calls.push([name, args]);
          return builder;
        };
      }
      builder.then = (resolve: (v: unknown) => unknown) => resolve(queue.shift() ?? { data: [], error: null });
      return builder;
    },
  },
}));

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
  appointment_participants: { est_travel_minutes: 40, departed_at: null, arrived_at: null, appointments: { title: '팀 회의', appointment_at: iso(120), dest_name: '학교' } },
  routines: null,
  ...over,
});
const departRows = (minutes: number) => [{ alarm_id: DEPART, scheduled_at: iso(minutes) }];

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  queue.length = 0;
  queries.length = 0;
  resetFriendWake();
  mockUser.mockResolvedValue(ME);
  mockIsMock.mockReturnValue(false);
  mockGetRinging.mockResolvedValue(null);
  mockRingNow.mockResolvedValue(undefined);
  mockPermission.mockResolvedValue({ granted: true });
  mockSchedule.mockResolvedValue('id');
});

// 기상 알람 응답 + (참여 id가 있는 알람이면) 출발 알람 응답 — 코드가 읽는 순서대로
const feed = (wake: { participant_id?: unknown }[], depart: unknown = []) => {
  queue.push({ data: wake, error: null });
  if (wake[0]?.participant_id) queue.push({ data: depart, error: null });
};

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
    expect(overrideForFriendWake(normal, { departMs: minutes(180), nowMs: NOW }).soundKey).toBe('theme_default');
  });
});

describe('findFriendWakePackage — 오늘 첫 기상 알람 찾기', () => {
  it('내 켜진 기상 알람 · 새벽 4시 하루 안 · 지금까지를 시각 순 첫 줄로 읽고, 같은 약속의 출발 알람 시각을 따로 읽음', async () => {
    feed([wakeRow()], departRows(25));
    const found = await findFriendWakePackage(ME, NOW);
    expect(found?.base).toMatchObject({ alarmId: WAKE, type: 'WAKE', title: '팀 회의', intensity: 'NORMAL', departAt: NOW + 25 * 60_000 });
    expect(found?.base).not.toHaveProperty('groupKey');
    expect(found?.departMs).toBe(NOW + 25 * 60_000);
    const first = queries[0].calls;
    expect(queries[0].table).toBe('alarms');
    expect(first).toEqual(expect.arrayContaining([['eq', ['user_id', ME]], ['eq', ['alarm_type', 'WAKE']], ['eq', ['is_enabled', true]], ['lte', ['scheduled_at', new Date(NOW).toISOString()]], ['limit', [1]]]));
    expect(first.find(([n]) => n === 'gte')?.[1]).toEqual(['scheduled_at', '2026-11-30T19:00:00.000Z']); // 한국 12/1 04:00
    expect(queries[1].calls).toEqual(expect.arrayContaining([['eq', ['participant_id', PART]], ['eq', ['alarm_type', 'DEPARTURE']]]));
  });

  it('출발 알람이 없으면 약속 시각 − 이동분, 이동분도 없으면 약속 시각', async () => {
    feed([wakeRow()], []);
    expect((await findFriendWakePackage(ME, NOW))?.departMs).toBe(NOW + 80 * 60_000); // 120 − 40
    feed([wakeRow({ appointment_participants: { est_travel_minutes: null, departed_at: null, arrived_at: null, appointments: { title: 'x', appointment_at: iso(120), dest_name: null } } })], []);
    expect((await findFriendWakePackage(ME, NOW))?.departMs).toBe(NOW + 120 * 60_000);
  });

  it('기상 알람이 없으면 null, 일정 없는 알람이면 출발 시각 null, 읽기 실패는 던짐', async () => {
    feed([]);
    expect(await findFriendWakePackage(ME, NOW)).toBeNull();
    feed([wakeRow({ participant_id: null, appointment_participants: null })]);
    const standalone = await findFriendWakePackage(ME, NOW);
    expect(standalone?.departMs).toBeNull();
    expect(standalone?.base.alarmId).toBe(WAKE);
    queue.push({ data: null, error: new Error('db down') });
    await expect(findFriendWakePackage(ME, NOW)).rejects.toThrow('db down');
  });
});

describe('ringFriendWake — 울림 · 알림 대신 분기', () => {
  it('내 계정으로 온 조용한 깨우기면 그 기상 알람 id로 덮어서 울림 (notice · 강도)', async () => {
    feed([wakeRow()], departRows(25)); // 출발까지 25분 → 강
    await ringFriendWake(ping(), NOW);
    expect(mockRingNow).toHaveBeenCalledTimes(1);
    expect(mockRingNow.mock.calls[0][0]).toMatchObject({ alarmId: WAKE, type: 'WAKE', atMillis: NOW, notice: '수연님이 깨워요', intensity: 'STRONG', voiceTone: 'DIRECT', soundKey: 'theme_urgent', vibration: 'STRONG_CONTINUOUS' });
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it('출발까지 90분이면 약, 단 알람 자체가 보통이면 보통 (max)', async () => {
    feed([wakeRow({ intensity: 'SOFT', voice_tone: 'CALM', sound_key: 'theme_calm' })], departRows(90));
    await ringFriendWake(ping(), NOW);
    expect(mockRingNow.mock.calls[0][0]).toMatchObject({ intensity: 'SOFT' });
    resetFriendWake();
    mockRingNow.mockClear();
    feed([wakeRow({ intensity: 'NORMAL' })], departRows(90));
    await ringFriendWake(ping(), NOW);
    expect(mockRingNow.mock.calls[0][0]).toMatchObject({ intensity: 'NORMAL', soundKey: 'theme_default' });
  });

  it('보낸 사람 이름이 없으면 "친구님이 깨워요"', async () => {
    feed([wakeRow()], departRows(25));
    await ringFriendWake(ping({ senderName: undefined }), NOW);
    expect(mockRingNow.mock.calls[0][0].notice).toBe('친구님이 깨워요');
  });

  it('가짜 데이터 모드 · 받는 사람이 다른 계정 · 로그인 안 됨 · 보이는 깨우기 · 다른 종류면 아무것도 안 함', async () => {
    mockIsMock.mockReturnValueOnce(true);
    await ringFriendWake(ping(), NOW);
    await ringFriendWake(ping({ recipientUserId: 'other' }), NOW);
    mockUser.mockResolvedValueOnce(null);
    await ringFriendWake(ping(), NOW);
    await ringFriendWake(ping({ silent: undefined }), NOW);
    await ringFriendWake(ping({ kind: 'WAKE_MISSED' }), NOW);
    expect(mockRingNow).not.toHaveBeenCalled();
    expect(mockSchedule).not.toHaveBeenCalled();
    expect(queries).toHaveLength(0);
  });

  it('이미 울리는 중이면 울리지 않고 같은 문구의 알림 (friend_v1 · 누르면 /wake용 data)', async () => {
    mockGetRinging.mockResolvedValue({ id: 'x' });
    await ringFriendWake(ping(), NOW);
    expect(mockRingNow).not.toHaveBeenCalled();
    expect(queries).toHaveLength(0);
    expect(mockSchedule).toHaveBeenCalledTimes(1);
    const request = mockSchedule.mock.calls[0][0];
    expect(request.content).toMatchObject({ title: '깨우기', body: '수연님이 깨워요', data: { kind: 'WAKE_PING', path: '/wake', recipientUserId: ME, groupId: 'g1' } });
    expect(request.trigger).toEqual({ channelId: 'friend_v1' });
  });

  it('기상 알람을 못 찾음 · 읽기 실패 · ringNow 실패면 알림으로 대신, 던지지 않음', async () => {
    feed([]);
    await ringFriendWake(ping(), NOW);
    expect(mockRingNow).not.toHaveBeenCalled();
    expect(mockSchedule).toHaveBeenCalledTimes(1);

    resetFriendWake();
    queue.push({ data: null, error: new Error('db down') });
    await expect(ringFriendWake(ping(), NOW)).resolves.toBeUndefined();
    expect(mockSchedule).toHaveBeenCalledTimes(2);

    resetFriendWake();
    feed([wakeRow()], departRows(25));
    mockRingNow.mockRejectedValueOnce(new Error('native missing'));
    await expect(ringFriendWake(ping(), NOW)).resolves.toBeUndefined();
    expect(mockRingNow).toHaveBeenCalledTimes(1);
    expect(mockSchedule).toHaveBeenCalledTimes(3);
  });

  it('알림 권한이 없으면 알림도 조용히 건너뜀', async () => {
    mockPermission.mockResolvedValue({ granted: false });
    feed([]);
    await ringFriendWake(ping(), NOW);
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it('같은 푸시가 두 곳(백그라운드 작업 · 앞에 있을 때 리스너)에 와도 한 번만 울림, 5분 뒤 새 깨우기는 다시 울림', async () => {
    feed([wakeRow()], departRows(25));
    await ringFriendWake(ping(), NOW);
    await ringFriendWake(ping(), NOW + 2_000);
    expect(mockRingNow).toHaveBeenCalledTimes(1);
    expect(mockSchedule).not.toHaveBeenCalled(); // 중복은 알림도 안 띄움
    feed([wakeRow()], departRows(25));
    await ringFriendWake(ping(), NOW + 5 * 60_000);
    expect(mockRingNow).toHaveBeenCalledTimes(2);
  });
});

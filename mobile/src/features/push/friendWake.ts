// 친구 깨우기(WAKE_PING) = 받는 사람 폰에서 진짜 기상 알람이 울림
//   서버(supabase _shared/notify.ts)는 보이는 알림 대신 조용한 데이터 푸시 { kind:'WAKE_PING', silent:true, recipientUserId, path:'/wake', groupId?, senderName? }를 보냄.
//   받은 폰(backgroundTask.ts handlePushTask · 앞에 있을 땐 usePushLinks 받음 리스너)이 ringFriendWake로
//     ① 서버가 판정한 알람을 찾음 — 내 기상 알람 중 시각이 (지금 − 18시간) ~ 지금이고 켜져 있거나 이미 울린 것(TRIGGERED 기록이 있으면 꺼져 있어도),
//        푸시 groupId 약속에 딸린 알람이 우선, 없으면 가장 최근에 지난 알람 (supabase group_wake_rows · plan_wake_ping 판정과 맞춤). reconcile과 같은 빌더로 꾸러미를 만듦
//     ② 그 알람이 이미 기상 확정됐으면(alarm_events WAKE_CONFIRMED · 폰에 안 올라간 기록 · 그날 daily_records.wake_confirmed_at) 늦게 온 푸시라 아무것도 안 함
//     ③ 알람 한 줄(notice)을 "○○님이 깨워요"로, 강도 네 축을 축마다 max(출발까지 남은 시간 단계, 그 축 원래 단계)로 덮어(_shared/calc/friend-wake.ts) ringNow
//        ringNow는 알람 코어가 정확한 알람(약 1초 뒤)으로 걸어 울림 — 백그라운드에서 소리 서비스 시작이 막히지 않게. 1초쯤 뒤에도 안 울리면 로컬 알림으로 대신
//   alarmId는 그 기상 알람 id 그대로라 알람 목소리 · 브리핑 · 미루기 · 해제 기록 · 10분 기상 판정이 모두 그대로 따라옴
//   못 울리면(기상 알람 없음 · 이미 울리는 중 · 네이티브 없음 · 울리기 실패 · 울림이 시작되지 않음) 예전과 같은 문구의 로컬 알림("깨우기" / "○○님이 깨워요", 채널 friend_v1)으로 대신함 — 누르면 /wake
//   던지지 않음. 같은 푸시를 두 곳(백그라운드 작업 · 앞에 있을 때 리스너)이 받아도 한 번만 울림(같은 값의 푸시는 짧은 시간 무시)
import { getPendingEvents, getRinging, ringNow, type RingPackage } from '@capstone/alarm-core';
import { friendWakeDepartMs, friendWakeTimeLevel } from '@shared/calc/friend-wake.ts';
import { LEVEL_FIELDS, levelOfIntensity } from '@shared/calc/intensity.ts';
import type { Level } from '@shared/calc/types.ts';

import { errorText, nativeNotifications } from '@/features/location/native';
import { buildServerPackages, type SyncRow } from '@/lib/alarmSync/reconcile';
import { dbTimeMs } from '@/lib/dbTime';
import { dayKey } from '@/lib/format';
import { isMock } from '@/lib/mode';
import { FRIEND_CHANNEL_ID } from '@/lib/push/channels';
import { isPushData, isSilentPush } from '@/lib/push/kinds';
import { supabase } from '@/lib/supabase';
import { currentUserId } from '@/lib/user';

const FRIEND = '친구';
const DUPLICATE_MS = 30_000; // 같은 푸시가 두 곳에 오는 경우를 거르는 시간
const recent = new Map<string, number>();

// 시험용
export function resetFriendWake() {
  recent.clear();
}

// 조용한 깨우기 푸시인지 — 보이는 깨우기(옛 서버)는 OS가 알림으로 띄우므로 여기서 안 다룸
export function isFriendWakePush(data: unknown): data is Record<string, unknown> & { kind: 'WAKE_PING' } {
  return isPushData(data) && data.kind === 'WAKE_PING' && isSilentPush(data);
}

const textOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
export const friendWakeNotice = (senderName: unknown): string => `${textOf(senderName) ?? FRIEND}님이 깨워요`;

// 한 축의 원래 단계 — 그 축 값이 LEVEL_FIELDS의 몇 번째인지. 비었거나 모르는 값이면 전체 강도를 따른 것으로 봄
const levelOfAxis = (axis: 'soundKey' | 'voiceTone' | 'vibration', value: string | null | undefined, fallback: Level): Level => {
  const index = LEVEL_FIELDS.findIndex((fields) => fields[axis] === value);
  return index < 0 ? fallback : (index as Level);
};

// 기상 알람 꾸러미를 친구 깨우기 모양으로 덮음 — alarmId · 약속 글자 · 미루기 한도는 그대로, 알람 화면의 큰 시각(atMillis)은 울린 지금 시각, 한 줄(notice)과 강도 네 축이 바뀜. 순수 함수
//   departMs = 출발 시각(ms, 모르면 null) — 강도 규칙은 _shared/calc/friend-wake.ts의 시간 단계.
//   네 축(intensity · sound · voice · vibration) 각각 max(시간 단계, 그 축 원래 단계) — 소리만 강하게 골라 둔 알람이 친구 깨우기에서 약해지지 않게
export function overrideForFriendWake(base: RingPackage, args: { senderName?: unknown; departMs: number | null; nowMs: number }): RingPackage {
  const time = friendWakeTimeLevel(args.departMs, args.nowMs);
  const own: Level = levelOfIntensity(base.intensity) ?? 0;
  const pick = (axisLevel: Level) => LEVEL_FIELDS[Math.max(time, axisLevel) as Level];
  return {
    ...base,
    atMillis: args.nowMs,
    notice: friendWakeNotice(args.senderName),
    intensity: pick(own).intensity,
    soundKey: pick(levelOfAxis('soundKey', base.soundKey, own)).soundKey,
    voiceTone: pick(levelOfAxis('voiceTone', base.voiceTone, own)).voiceTone,
    vibration: pick(levelOfAxis('vibration', base.vibration, own)).vibration,
  };
}

// lib/alarmSync fetchServerRows와 같은 칸 (+ 약속의 group_id — 푸시의 그룹 약속에 딸린 알람을 우선 고르는 데)
const WAKE_SELECT =
  'alarm_id, alarm_type, scheduled_at, intensity, voice_tone, sound_key, vibration, snooze_limit, is_enabled, participant_id, routine_id, appointment_participants(est_travel_minutes, departed_at, arrived_at, appointments(title, appointment_at, dest_name, group_id)), routines(title)';

type AlarmRow = {
  alarm_id: string;
  alarm_type: SyncRow['alarm_type'];
  scheduled_at: string;
  intensity: SyncRow['intensity'];
  voice_tone: string | null;
  sound_key: string | null;
  vibration: string | null;
  snooze_limit: number;
  is_enabled: boolean;
  participant_id: string | null;
  routine_id: string | null;
  appointment_participants: { est_travel_minutes: number | null; departed_at: string | null; arrived_at: string | null; appointments: { title: string; appointment_at: string; dest_name: string | null; group_id: string | null } | null } | null;
  routines: { title: string } | null;
};

const toSyncRow = (row: AlarmRow): SyncRow => ({
  alarm_id: row.alarm_id,
  alarm_type: row.alarm_type,
  scheduled_at: row.scheduled_at,
  intensity: row.intensity,
  voice_tone: row.voice_tone,
  sound_key: row.sound_key,
  vibration: row.vibration,
  snooze_limit: row.snooze_limit,
  is_enabled: row.is_enabled,
  participant_id: row.participant_id,
  routine_id: row.routine_id,
  appointment: row.appointment_participants?.appointments ?? null,
  travel_minutes: row.appointment_participants?.est_travel_minutes ?? null,
  routine_title: row.routines?.title ?? null,
  departed_at: row.appointment_participants?.departed_at ?? null,
  arrived_at: row.appointment_participants?.arrived_at ?? null,
});

const HOUR_MS = 3_600_000;
const WINDOW_MS = 18 * HOUR_MS; // 서버 group_wake_rows가 울림 · 확정 기록을 알람 시각 + 18시간까지 묶는 것과 같음

// 폰에 아직 안 올라간 알람 코어 기록 — 못 읽으면 없는 것으로. eventType은 글자로 비교(확정 기록이 폰에 쌓이는 날이 와도 같이 봄)
async function pendingEventsOf(): Promise<{ alarm_id: string; event_type: string }[]> {
  try {
    return (await getPendingEvents()).map((e) => ({ alarm_id: e.alarmId, event_type: String(e.eventType) }));
  } catch {
    return [];
  }
}

// 판정한 알람(위 설명) + 같은 약속의 출발 알람 시각 → 덮기 전 꾸러미 · 출발 시각 · 이미 기상 확정됐는지. 후보가 없으면 null
//   groupId = 푸시 data의 그룹 — 그 그룹 약속(참여 행 → 약속.group_id)에 딸린 알람이 우선. 알람 읽기 실패는 던짐(ringFriendWake가 알림으로 대신함),
//   단 울림 · 확정 기록을 못 읽은 것은 던지지 않음(확정 아님으로 보고 울림 — 못 읽어서 친구가 깨우는 것을 놓치는 것보다 한 번 더 울리는 쪽)
export async function findFriendWakePackage(me: string, nowMs: number, groupId?: string | null): Promise<{ base: RingPackage; departMs: number | null; confirmed: boolean } | null> {
  const { data, error } = await supabase
    .from('alarms')
    .select(WAKE_SELECT)
    .eq('user_id', me)
    .eq('alarm_type', 'WAKE')
    .gte('scheduled_at', new Date(nowMs - WINDOW_MS).toISOString())
    .lte('scheduled_at', new Date(nowMs).toISOString())
    .order('scheduled_at', { ascending: false })
    .limit(30);
  if (error) throw error;
  const alarms = (data as unknown as AlarmRow[] | null) ?? [];
  if (alarms.length === 0) return null;

  // 울림 · 확정 기록 — 꺼진 알람도 울린 적이 있으면 후보, 고른 알람에 확정이 있으면 늦게 온 푸시
  const logged = await supabase
    .from('alarm_events')
    .select('alarm_id, event_type')
    .eq('user_id', me)
    .in('alarm_id', alarms.map((a) => a.alarm_id))
    .in('event_type', ['TRIGGERED', 'WAKE_CONFIRMED']);
  if (logged.error && __DEV__) console.warn('[push] 깨우기: 울림 · 확정 기록을 못 읽음', errorText(logged.error));
  const events = [...((logged.data as { alarm_id: string; event_type: string }[] | null) ?? []), ...(await pendingEventsOf())];
  const has = (alarmId: string, type: string) => events.some((e) => e.alarm_id === alarmId && e.event_type === type);

  const candidates = alarms
    .filter((a) => a.is_enabled || has(a.alarm_id, 'TRIGGERED'))
    .sort((a, b) => dbTimeMs(b.scheduled_at) - dbTimeMs(a.scheduled_at)); // 가장 최근에 지난 순
  const wake = (groupId ? candidates.find((a) => a.appointment_participants?.appointments?.group_id === groupId) : undefined) ?? candidates[0];
  if (!wake) return null;

  let confirmed = has(wake.alarm_id, 'WAKE_CONFIRMED');

  // 같은 약속의 켜진 출발 알람 시각 (일정 없는 알람 · 루틴이면 없음)
  const rows: SyncRow[] = [{ ...toSyncRow(wake), is_enabled: true }]; // 꺼졌어도 울린 알람이면 꾸러미 빌더가 건너뛰지 않게 켠 것으로
  let departAlarmMs: number | null = null;
  if (wake.participant_id) {
    const depart = await supabase.from('alarms').select('alarm_id, scheduled_at').eq('participant_id', wake.participant_id).eq('alarm_type', 'DEPARTURE').eq('is_enabled', true).limit(1);
    if (depart.error) throw depart.error;
    const row = (depart.data as { alarm_id: string; scheduled_at: string }[] | null)?.[0];
    if (row) {
      departAlarmMs = dbTimeMs(row.scheduled_at);
      // 꾸러미 빌더가 출발 시각(departAt) · 기상 음성 문장에 쓰는 줄
      rows.push({ ...toSyncRow(wake), is_enabled: true, alarm_id: row.alarm_id, alarm_type: 'DEPARTURE', scheduled_at: row.scheduled_at });
    }
  }

  if (!confirmed) {
    // 그날 하루 기록 — 날짜 = 알람이 울린 날 (realWake wakeDay: 확인이 알람 시각 [−6시간, +18시간) 안이면 알람의 한국 날짜. 후보는 지금 − 18시간 안이라 늘 이 경우)
    const record = await supabase
      .from('daily_records')
      .select('wake_confirmed_at')
      .eq('user_id', me)
      .eq('record_date', dayKey(new Date(dbTimeMs(wake.scheduled_at))))
      .maybeSingle();
    if (record.error) {
      if (__DEV__) console.warn('[push] 깨우기: 그날 기록을 못 읽음', errorText(record.error));
    } else {
      confirmed = !!(record.data as { wake_confirmed_at: string | null } | null)?.wake_confirmed_at;
    }
  }

  const base = buildServerPackages(rows).find((p) => p.alarmId === wake.alarm_id);
  if (!base) return null;
  const { groupKey: _groupKey, ...phone } = base; // 맞추기 계산용 키는 폰에 안 넘김
  const appointment = wake.appointment_participants?.appointments;
  const departMs = friendWakeDepartMs({
    departAlarmMs: departAlarmMs !== null && Number.isFinite(departAlarmMs) ? departAlarmMs : null,
    appointmentMs: appointment ? dbTimeMs(appointment.appointment_at) : null,
    travelMinutes: wake.appointment_participants?.est_travel_minutes ?? null,
  });
  return { base: phone, departMs, confirmed };
}

// 예전과 같은 문구("깨우기" / "○○님이 깨워요")의 로컬 알림 — 알람을 못 울릴 때 대신. 눌렀을 때 pushHref가 알아보게 data에 kind · 받는 사람 · path를 실음.
//   data.kind = WAKE_PING라 기상 확정 때 clearWakePingNotices가 같이 거둠. 권한이 없으면 묻지 않고 건너뜀 (던지지 않음)
export async function showWakePingNotice(data: Record<string, unknown>): Promise<void> {
  try {
    const notifications = nativeNotifications();
    if (!(await notifications.getPermissionsAsync()).granted) return;
    await notifications.scheduleNotificationAsync({
      content: {
        title: '깨우기',
        body: friendWakeNotice(data.senderName),
        data: { kind: 'WAKE_PING', path: '/wake', recipientUserId: data.recipientUserId, ...(data.groupId ? { groupId: data.groupId } : {}) },
      },
      trigger: { channelId: FRIEND_CHANNEL_ID }, // 바로 띄움
    });
  } catch (e) {
    if (__DEV__) console.warn('[push] 깨우기 알림을 못 띄움', errorText(e));
  }
}

function isDuplicate(data: Record<string, unknown>, nowMs: number): boolean {
  const key = [data.recipientUserId, data.senderName, data.groupId].map((v) => (typeof v === 'string' ? v : '')).join('|');
  for (const [k, at] of recent) if (nowMs - at > DUPLICATE_MS) recent.delete(k);
  if (recent.has(key)) return true;
  recent.set(key, nowMs);
  return false;
}

type RingCheck = { waitMs: number; stepMs: number };
// ringNow 뒤 이 알람이 실제로 울리기 시작했는지 — 알람 코어가 정확한 알람(약 1초 뒤)으로 걸어 울리므로 stepMs마다 waitMs까지 기다려 봄.
//   소리 서비스 시작이 막히면 getRinging이 끝까지 비어 있음 → false (알림으로 대신)
const RING_CHECK: RingCheck = { waitMs: 4_000, stepMs: 400 };
async function startedRinging(alarmId: string, check: RingCheck): Promise<boolean> {
  const until = Date.now() + check.waitMs;
  do {
    await new Promise((resolve) => setTimeout(resolve, check.stepMs));
    try {
      if ((await getRinging())?.id === alarmId) return true;
    } catch {
      // 못 읽으면 다음 확인
    }
  } while (Date.now() < until);
  return false;
}

// 조용한 깨우기 푸시 한 건 처리 — 던지지 않음. check = 울림 시작 확인 대기 (시험에서 줄임)
export async function ringFriendWake(data: unknown, nowMs: number = Date.now(), check: RingCheck = RING_CHECK): Promise<void> {
  try {
    if (!isFriendWakePush(data) || isMock()) return;
    const me = await currentUserId();
    if (!me || data.recipientUserId !== me) return; // 다른 계정(같은 폰) · 로그인 안 됨
    if (isDuplicate(data, nowMs)) return;

    // 이미 울리는 중이면 겹쳐 울리지 않고 알림으로
    let ringing = null;
    try {
      ringing = await getRinging();
    } catch {
      // 못 읽으면 울리는 중이 아니라고 봄
    }
    if (ringing) return await showWakePingNotice(data);

    let found: Awaited<ReturnType<typeof findFriendWakePackage>> = null;
    try {
      found = await findFriendWakePackage(me, nowMs, textOf(data.groupId));
    } catch (e) {
      if (__DEV__) console.warn('[push] 깨우기: 기상 알람을 못 읽음', errorText(e));
    }
    if (!found) return await showWakePingNotice(data);
    if (found.confirmed) return; // 이미 일어난 뒤 늦게 도착한 푸시 — 울리지도 알림도 안 띄움
    try {
      await ringNow(overrideForFriendWake(found.base, { senderName: data.senderName, departMs: found.departMs, nowMs }));
    } catch (e) {
      if (__DEV__) console.warn('[push] 깨우기: 알람을 못 울림', errorText(e));
      return await showWakePingNotice(data);
    }
    if (!(await startedRinging(found.base.alarmId, check))) {
      if (__DEV__) console.warn('[push] 깨우기: 알람이 울리기 시작하지 않음');
      await showWakePingNotice(data);
    }
  } catch (e) {
    if (__DEV__) console.warn('[push] 깨우기 처리 실패', errorText(e));
  }
}

// 친구 깨우기(WAKE_PING) = 받는 사람 폰에서 진짜 기상 알람이 울림
//   서버(supabase _shared/notify.ts)는 보이는 알림 대신 조용한 데이터 푸시 { kind:'WAKE_PING', silent:true, recipientUserId, path:'/wake', groupId?, senderName? }를 보냄.
//   받은 폰(backgroundTask.ts handlePushTask · 앞에 있을 땐 usePushLinks 받음 리스너)이 ringFriendWake로
//     ① 그 사람의 오늘(새벽 4시 기준 하루) 기상 알람 중 이미 시각이 지난 첫 알람을 서버에서 찾아 reconcile과 같은 빌더로 꾸러미를 만들고
//     ② 알람 한 줄(notice)을 "○○님이 깨워요"로, 강도를 출발까지 남은 시간으로 덮어(_shared/calc/friend-wake.ts) ringNow
//   alarmId는 그 기상 알람 id 그대로라 알람 목소리 · 브리핑 · 미루기 · 해제 기록 · 10분 기상 판정이 모두 그대로 따라옴
//   못 울리면(기상 알람 없음 · 이미 울리는 중 · 네이티브 없음 · 울리기 실패) 예전과 같은 문구의 로컬 알림("깨우기" / "○○님이 깨워요", 채널 friend_v1)으로 대신함 — 누르면 /wake
//   던지지 않음. 같은 푸시를 두 곳(백그라운드 작업 · 앞에 있을 때 리스너)이 받아도 한 번만 울림(같은 값의 푸시는 짧은 시간 무시)
import { getRinging, ringNow, type RingPackage } from '@capstone/alarm-core';
import { friendWakeDepartMs, friendWakeFields, friendWakeLevel } from '@shared/calc/friend-wake.ts';
import { levelOfIntensity } from '@shared/calc/intensity.ts';

import { errorText, nativeNotifications } from '@/features/location/native';
import { buildServerPackages, type SyncRow } from '@/lib/alarmSync/reconcile';
import { dbTimeMs } from '@/lib/dbTime';
import { lifeDayStart } from '@/lib/format';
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

// 기상 알람 꾸러미를 친구 깨우기 모양으로 덮음 — alarmId · 약속 글자 · 미루기 한도는 그대로, 알람 화면의 큰 시각(atMillis)은 울린 지금 시각, 한 줄(notice)과 강도 네 축이 바뀜. 순수 함수
//   departMs = 출발 시각(ms, 모르면 null) — 강도 규칙은 _shared/calc/friend-wake.ts
export function overrideForFriendWake(base: RingPackage, args: { senderName?: unknown; departMs: number | null; nowMs: number }): RingPackage {
  const level = friendWakeLevel({ departMs: args.departMs, nowMs: args.nowMs, ownLevel: levelOfIntensity(base.intensity) });
  const fields = friendWakeFields(level);
  return { ...base, atMillis: args.nowMs, notice: friendWakeNotice(args.senderName), intensity: fields.intensity, voiceTone: fields.voiceTone, soundKey: fields.soundKey, vibration: fields.vibration };
}

// lib/alarmSync fetchServerRows와 같은 칸
const WAKE_SELECT =
  'alarm_id, alarm_type, scheduled_at, intensity, voice_tone, sound_key, vibration, snooze_limit, is_enabled, participant_id, routine_id, appointment_participants(est_travel_minutes, departed_at, arrived_at, appointments(title, appointment_at, dest_name)), routines(title)';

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
  appointment_participants: { est_travel_minutes: number | null; departed_at: string | null; arrived_at: string | null; appointments: { title: string; appointment_at: string; dest_name: string | null } | null } | null;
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

// 내 오늘(새벽 4시 기준 하루) 켜진 기상 알람 중 시각이 이미 지난 첫 알람 + 같은 약속의 출발 알람 시각 → 덮기 전 꾸러미와 출발 시각. 없으면 null
//   서버 plan_wake_ping의 '그날 첫 기상 알람 시각이 지남'과 같은 기준. 읽기 실패는 던짐(ringFriendWake가 알림으로 대신함)
export async function findFriendWakePackage(me: string, nowMs: number): Promise<{ base: RingPackage; departMs: number | null } | null> {
  const { data, error } = await supabase
    .from('alarms')
    .select(WAKE_SELECT)
    .eq('user_id', me)
    .eq('alarm_type', 'WAKE')
    .eq('is_enabled', true)
    .gte('scheduled_at', lifeDayStart(new Date(nowMs)).toISOString())
    .lte('scheduled_at', new Date(nowMs).toISOString())
    .order('scheduled_at')
    .limit(1);
  if (error) throw error;
  const wake = (data as unknown as AlarmRow[] | null)?.[0];
  if (!wake) return null;

  // 같은 약속의 켜진 출발 알람 시각 (일정 없는 알람 · 루틴이면 없음)
  const rows: SyncRow[] = [toSyncRow(wake)];
  let departAlarmMs: number | null = null;
  if (wake.participant_id) {
    const depart = await supabase.from('alarms').select('alarm_id, scheduled_at').eq('participant_id', wake.participant_id).eq('alarm_type', 'DEPARTURE').eq('is_enabled', true).limit(1);
    if (depart.error) throw depart.error;
    const row = (depart.data as { alarm_id: string; scheduled_at: string }[] | null)?.[0];
    if (row) {
      departAlarmMs = dbTimeMs(row.scheduled_at);
      // 꾸러미 빌더가 출발 시각(departAt) · 기상 음성 문장에 쓰는 줄
      rows.push({ ...toSyncRow(wake), alarm_id: row.alarm_id, alarm_type: 'DEPARTURE', scheduled_at: row.scheduled_at });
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
  return { base: phone, departMs };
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

// 조용한 깨우기 푸시 한 건 처리 — 던지지 않음
export async function ringFriendWake(data: unknown, nowMs: number = Date.now()): Promise<void> {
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
      found = await findFriendWakePackage(me, nowMs);
    } catch (e) {
      if (__DEV__) console.warn('[push] 깨우기: 오늘 기상 알람을 못 읽음', errorText(e));
    }
    if (!found) return await showWakePingNotice(data);
    try {
      await ringNow(overrideForFriendWake(found.base, { senderName: data.senderName, departMs: found.departMs, nowMs }));
    } catch (e) {
      if (__DEV__) console.warn('[push] 깨우기: 알람을 못 울림', errorText(e));
      await showWakePingNotice(data);
    }
  } catch (e) {
    if (__DEV__) console.warn('[push] 깨우기 처리 실패', errorText(e));
  }
}

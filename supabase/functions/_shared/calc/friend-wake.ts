// 친구 깨우기 알람 강도 — 친구가 깨우면 받는 사람 폰에서 그 사람의 오늘 기상 알람이 지금 울림 (WAKE_PING, 앱 features/push/friendWake.ts가 씀)
// 강도는 출발까지 남은 시간으로 정함 (많이 남았으면 약하게, 늦었으면 강하게). 단계 값은 LEVEL_FIELDS 그대로(자동 알람과 같은 세팅)
//   m ≥ 60분 → 약(0) · 30 ≤ m < 60 → 중(1) · m < 30 (출발이 지났어도) → 강(2)
//   최종 단계 = max(시간 단계, 그 기상 알람 자체 강도 단계) — 친구가 깨운 알람이 내 원래 알람보다 약해지지 않게
// 순수 TS — 시험은 friend-wake.test.ts
import { LEVEL_FIELDS } from './intensity.ts';
import type { Level } from './types.ts';

const MINUTE_MS = 60_000;
export const FRIEND_WAKE_MID_MINUTES = 60; // 이만큼 이상 남으면 약
export const FRIEND_WAKE_STRONG_MINUTES = 30; // 이만큼 미만이면 강, 그 사이는 중

// 출발 시각(ms) — 같은 약속의 출발 알람 시각, 없으면 약속 시각 − 이동분, 그것도 없으면 약속 시각. 약속 정보가 아예 없으면(일정 없는 알람) null
export function friendWakeDepartMs(args: { departAlarmMs?: number | null; appointmentMs?: number | null; travelMinutes?: number | null }): number | null {
  const { departAlarmMs, appointmentMs, travelMinutes } = args;
  if (typeof departAlarmMs === 'number' && Number.isFinite(departAlarmMs)) return departAlarmMs;
  if (typeof appointmentMs !== 'number' || !Number.isFinite(appointmentMs)) return null;
  return typeof travelMinutes === 'number' && Number.isFinite(travelMinutes) ? appointmentMs - travelMinutes * MINUTE_MS : appointmentMs;
}

// 출발까지 남은 분(m, 지났으면 음수)으로 정한 시간 단계. 출발 시각을 모르면(null) 시간 단계는 약(0) — 알람 자체 강도가 그대로 이김
export function friendWakeTimeLevel(departMs: number | null, nowMs: number): Level {
  if (departMs === null) return 0;
  const minutes = (departMs - nowMs) / MINUTE_MS;
  if (minutes >= FRIEND_WAKE_MID_MINUTES) return 0;
  if (minutes >= FRIEND_WAKE_STRONG_MINUTES) return 1;
  return 2;
}

// 최종 단계 = max(시간 단계, 알람 자체 단계)
export function friendWakeLevel(args: { departMs: number | null; nowMs: number; ownLevel?: Level | null }): Level {
  const time = friendWakeTimeLevel(args.departMs, args.nowMs);
  return Math.max(time, args.ownLevel ?? 0) as Level;
}

// 단계 → 네 축(intensity · voiceTone · soundKey · vibration) 한꺼번에
export function friendWakeFields(level: Level): (typeof LEVEL_FIELDS)[number] {
  return LEVEL_FIELDS[level];
}

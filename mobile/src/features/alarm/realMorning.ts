// ① 약속 기반 알람 — 실데이터 오늘 첫 일정 (기상 후 아침 흐름, 이슈 #230)
//   H08 한 줄과 홈 아침 카드가 읽음. 하루 약속은 홈 하루 일정(getDaySchedule)과 같은 읽기(realRows loadDayRows)를 같이 써서 동시에 불러도 쿼리는 한 번
//   · 오늘 첫 일정 고르기 · 칸 만들기는 morning.ts(순수 함수), 행 → 약속 한 줄은 map.ts toMorningSource
//   · 기상 확인 여부 = 그날(기상 알람이 울리는 날) 사람 단위 alarm_events WAKE_CONFIRMED (realWake.ts wakeConfirmedAtOnDay — 어느 기상 알람에서 확정했든 인정), 출발 기록 = appointment_participants.departed_at
import { now } from '@/lib/clock';
import { addDays } from '@/lib/format';
import { requireUserId } from '@/lib/user';

import { toMorningSource } from './map';
import { morningDay, pickMorningSource, toMorningPlan, wakeAlarmOf } from './morning';
import { loadDayRows } from './realRows';
import { wakeConfirmedAtOnDay } from './realWake';
import type { MorningPlan } from './types';

// 오늘(저녁이면 내일) 첫 일정 — 켜진 기상 알람이 붙은 가장 이른 약속. 없으면 null
export async function getMorningPlan(): Promise<MorningPlan | null> {
  const userId = await requireUserId();
  const from = morningDay(now());
  const rows = await loadDayRows(userId, from.toISOString(), addDays(from, 1).toISOString());
  const source = pickMorningSource(rows.map(toMorningSource));
  const wake = source ? wakeAlarmOf(source) : undefined;
  if (!source || !wake) return null;
  // 기상 확정은 카드가 알람 시각 전에 보이게 하는 가짜 시계용 보조 값이라 못 읽어도 일정 줄 · 카드는 그대로 (null = 아직 확정 전으로 봄)
  const confirmedAt = await wakeConfirmedAtOnDay(userId, wake.at).catch(() => null);
  return toMorningPlan(source, confirmedAt);
}

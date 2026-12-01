// 홈 '오늘 진행' 표시줄 계산 — 기상 → 준비 → 출발(이동) → 도착 네 단계의 상태와 시각 글자. 데이터를 읽지 않고 값만 받는 순수 함수
//   (시험: __tests__/progress.test.ts). 그리기는 components/ui/StepRail.tsx (카드 안 점 줄)
//   준비 중 = 준비 시작 기록이 있을 때만 (그룹 화면 social/map.ts wakeStateOf와 같은 규칙) — 알람 시각이 지났다고 짐작하지 않음
import { addMinutes, formatTime, timeParts } from '@/lib/format';

import { departReference, TRIP_CARD_AFTER_MINUTES } from './morning';
import { isEvening } from './schedule';
import type { MorningPlan } from './types';

export type DayStepStatus = 'done' | 'now' | 'next';

export type DayStep = {
  key: 'WAKE' | 'PREPARE' | 'MOVE' | 'ARRIVE';
  name: string; // 기상 · 준비 / 준비 중 · 출발 / 이동 중 · 도착
  status: DayStepStatus;
  time: string; // 칸 아래 글자 — 9:31 · 9:31부터 · 10:14 출발 (오전 · 오후 없음). 비어 있을 수 있음
  label: string; // 읽어 주기용 한 조각 — '준비 중 오전 9:31부터'
};

// 카드 안 점 줄 한 칸 — 알람 시각(오전 · 오후 있음) + 상태 (components/ui StepRail)
export type RailItem = { label: string; time: string; state: DayStepStatus };

export type DayProgress = { steps: DayStep[]; spoken: string; rail: RailItem[] };

// 시각 + 뒤에 붙는 말 — 칸 글자는 오전 · 오후 없이, 읽어 주기 글은 붙여서
type When = { at: Date; tail: string };

function step(key: DayStep['key'], name: string, status: DayStepStatus, when: When | null): DayStep {
  const time = when ? `${timeParts(when.at).hm}${when.tail}` : '';
  const spoken = when ? `${formatTime(when.at)}${when.tail}` : '';
  const tag = status === 'next' && key !== 'WAKE' ? `${name} 예정` : name;
  const label = key === 'WAKE' && status === 'done' && !when ? '기상 완료' : [tag, spoken].filter(Boolean).join(' ');
  return { key, name, status, time, label };
}

// 읽어 주기 글은 그려진 점 줄(rail)과 같은 칸 · 같은 시각으로 — 칸마다 상태 말: 지난 칸 '완료', 지금 칸 '지금', 다음 칸 '예정'
//   기상이 지금(확정 전)이면 '완료'와 다른 말로 '기상 확인 전'
const STATE_SPOKEN: Record<DayStepStatus, string> = { done: '완료', now: '지금', next: '예정' };
function railSpoken(item: RailItem): string {
  if (item.label === '기상' && item.state === 'now') return `기상 확인 전 ${item.time}`;
  return `${item.label} ${item.time} ${STATE_SPOKEN[item.state]}`;
}

export function dayProgressOf(plan: MorningPlan | null, current: Date): DayProgress | null {
  if (!plan || isEvening(current)) return null;
  const t = current.getTime();
  const left = plan.departedAt != null || plan.arrivedAt != null; // 이미 나섬
  // 출발 · 도착 기록이 있으면 기상 알람 시각 전이어도 보임 (이동 카드 tripCardOf가 보이는 조건과 같게)
  if (!(t >= plan.wakeAt.getTime() || plan.wakeConfirmedAt != null || left)) return null;
  if (t > addMinutes(plan.at, TRIP_CARD_AFTER_MINUTES).getTime()) return null; // 이동 카드(tripCardOf)와 같이 약속 + 60분까지 — 일찍 도착해도 같음

  // 단계는 기록으로만 — 시각(알람이 지났는지)으로 짐작하지 않음. 지금 단계 = 끝나지 않은 첫 칸
  //   기상 완료 = 기상 확정 · 준비 시작 · 출발 · 도착 중 하나, 준비 끝 = 출발 또는 도착 (그룹 화면 wakeStateOf와 같은 규칙)
  const prepStart = plan.prepareStartedAt;

  // 1 기상
  const wakeDone = plan.wakeConfirmedAt != null || prepStart != null || left;
  const wake = wakeDone
    ? step('WAKE', '기상', 'done', plan.wakeConfirmedAt ? { at: plan.wakeConfirmedAt, tail: '' } : null)
    : step('WAKE', '기상', 'now', { at: plan.wakeAt, tail: '' });

  // 2 준비
  const prepare = left
    ? step('PREPARE', '준비', 'done', prepStart ? { at: prepStart, tail: '' } : null)
    : prepStart
      ? step('PREPARE', '준비 중', 'now', { at: prepStart, tail: '부터' })
      : step('PREPARE', '준비', 'next', plan.prepareAt ? { at: plan.prepareAt, tail: '' } : null);

  // 3 출발 · 이동
  const depart = departReference(plan);
  const move =
    plan.departedAt && plan.arrivedAt
      ? step('MOVE', '출발', 'done', { at: plan.departedAt, tail: '' })
      : plan.departedAt
        ? step('MOVE', '이동 중', 'now', { at: plan.departedAt, tail: ' 출발' })
        : plan.arrivedAt
          ? step('MOVE', '출발', 'done', null)
          : step('MOVE', '출발', 'next', { at: depart, tail: '' });

  // 4 도착
  // 도착 예정 시각 — 이동분을 모르면(travelMinutes null) 출발 기록 · 출발 한계로는 못 셈 (알람의 도착 목표 시각은 그대로)
  const travel = plan.travelMinutes;
  const arriveGuess = plan.departedAt ? (travel != null ? addMinutes(plan.departedAt, travel) : null) : (plan.arriveAt ?? (travel != null ? addMinutes(depart, travel) : null));
  const arrive = plan.arrivedAt ? step('ARRIVE', '도착', 'done', { at: plan.arrivedAt, tail: '' }) : step('ARRIVE', '도착', 'next', arriveGuess ? { at: arriveGuess, tail: '' } : null);

  const steps = [wake, prepare, move, arrive];
  const rail: RailItem[] = [
    { label: '기상', time: formatTime(plan.wakeAt), state: wake.status },
    ...(plan.prepareAt ? [{ label: prepare.status === 'now' ? '준비 중' : '준비', time: formatTime(plan.prepareAt), state: prepare.status }] : []),
    { label: move.status === 'now' ? '이동 중' : '출발', time: formatTime(depart), state: move.status },
    { label: plan.arrivedAt ? '도착' : '일정', time: formatTime(plan.arrivedAt ?? plan.at), state: arrive.status },
  ];
  return { steps, rail, spoken: `오늘 진행 — ${rail.map(railSpoken).join(' · ')}` };
}

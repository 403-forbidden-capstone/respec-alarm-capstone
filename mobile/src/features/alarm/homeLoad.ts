import { getMorningPlan, getWakeInProgress } from './api';
import type { MorningPlan, WakeCheck } from './types';

type Deps = {
  getWakeInProgress: () => Promise<WakeCheck | null>;
  getMorningPlan: () => Promise<MorningPlan | null>;
};

// 홈이 읽는 진행 중 기상 확인과 아침 계획 — 순서대로.
//   getWakeInProgress는 읽으면서 자동 판정이면 기상 확정(WAKE_CONFIRMED)을 쓰므로, 아침 계획(점 줄 '기상')은 그 뒤에 읽어야 방금 확정이 보임
//   아침 카드는 저녁에는 안 보이니 안 읽고, 덧붙임 줄이라 못 읽어도 홈 전체가 막히지 않게 없는 것으로 (진행 중 기상 확인 · 미룸과 같은 방침)
export async function loadWakeAndMorning(evening: boolean, deps: Deps = { getWakeInProgress, getMorningPlan }): Promise<{ wake: WakeCheck | null; morning: MorningPlan | null }> {
  const wake = await deps.getWakeInProgress();
  const morning = evening ? null : await deps.getMorningPlan().catch(() => null);
  return { wake, morning };
}

// "내 참여 기록이 바뀜" 신호 — 준비 시작 · 출발 · 도착이 appointment_participants에 저장된 직후 화면(홈)이 바로 다시 읽게 함
//   보내는 곳: features/alarm prepareStart.ts · participantTimes.ts(원탭 · 위치 기록) · 가짜 모드 api.ts dismissRing
//   받는 곳: features/alarm/hooks/useParticipantReload (홈). lib는 기능 폴더를 가져오지 않으므로 신호만 여기 둠 (onSignOut과 같은 모양)
const handlers = new Set<() => void>();

// 구독 해제 함수를 돌려줌 (onEventsUploaded · onAlarmsSynced와 같은 모양)
export function onParticipantChanged(handler: () => void): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

// 받는 쪽이 던져도 보내는 쪽(DB 쓰기 뒤처리)은 영향 없음
export function notifyParticipantChanged(): void {
  for (const handler of [...handlers]) {
    try {
      handler();
    } catch {
      // 신호는 덧붙임 — 받는 쪽 실패로 기록 저장을 되돌리지 않음
    }
  }
}

import { useEffect } from 'react';

import { onParticipantChanged } from '@/lib/participantSignal';

// 준비 시작 · 출발 · 도착 기록이 저장되면(실데이터 후속 처리 · 가짜 모드 알람 해제) 화면을 바로 다시 읽음 — 홈 점 줄 '준비 중' · 이동 중 카드가 탭을 다시 열기 전에 바뀌게
export function useParticipantReload(reload: () => unknown) {
  useEffect(() => onParticipantChanged(() => void reload()), [reload]);
}

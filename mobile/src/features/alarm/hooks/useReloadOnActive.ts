import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

// 앱이 다시 앞에 올 때(AppState active) 다시 읽음 — 홈 전체용. 홈이 앞에 있는 채로 앱만 뒤로 갔다 오면 화면 포커스는 안 바뀌어,
//   그 사이 위치로 잡힌 출발 · 도착이 아침 카드 · 점 줄에 안 보였음
export function useReloadOnActive(reload: () => unknown) {
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  });
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void reloadRef.current();
    });
    return () => subscription.remove();
  }, []);
}

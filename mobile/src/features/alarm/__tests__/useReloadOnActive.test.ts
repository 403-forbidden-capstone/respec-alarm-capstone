import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createElement } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, create } from 'react-test-renderer';

import { useReloadOnActive } from '../hooks/useReloadOnActive';

// 홈 — 앱이 다시 앞에 올 때(AppState active) 홈 전체를 다시 읽음 (위치로 잡힌 출발 · 도착이 아침 카드 · 점 줄에도 반영되게)
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockReload = jest.fn<() => unknown>();
let listener: ((state: AppStateStatus) => void) | null = null;
let removed = 0;

function Probe() {
  useReloadOnActive(mockReload);
  return null;
}

beforeEach(() => {
  mockReload.mockReset();
  listener = null;
  removed = 0;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, fn: (state: AppStateStatus) => void) => {
    listener = fn;
    return { remove: () => void removed++ };
  }) as unknown as typeof AppState.addEventListener);
});

describe('useReloadOnActive', () => {
  it('active가 될 때만 다시 읽고, 배경 · 비활성에서는 안 읽음', () => {
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(createElement(Probe));
    });
    act(() => listener?.('background'));
    act(() => listener?.('inactive'));
    expect(mockReload).not.toHaveBeenCalled();
    act(() => listener?.('active'));
    expect(mockReload).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
    expect(removed).toBe(1); // 화면이 사라지면 구독을 풀음
  });
});

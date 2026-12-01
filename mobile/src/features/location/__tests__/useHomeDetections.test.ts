import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createElement, useEffect } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { act, create } from 'react-test-renderer';

import { db, kst } from '@/mocks/data';

import { listDetections, type LocationDetection } from '../api';
import { REJECTED_VALUE } from '../detections';
import { useHomeDetections } from '../hooks/useHomeDetections';

// 홈 감지 정정 줄 — 가짜 데이터(저녁 시나리오: 오늘 = 5월 21일 오전 8:02 출발 · 8:52 도착)에서 [아니에요] → 줄이 빠짐 → 토스트 [되돌리기] → 줄이 돌아옴
//   훅을 react-test-renderer로 실제로 그림 (폰 기억 · 예약 맞춤은 가짜로 바꿔 부름만 확인)
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('@/lib/supabase', () => ({ supabase: { from: () => ({}) } }));
jest.mock('@/lib/user', () => ({ requireUserId: async () => 'user-1' }));
jest.mock('@/lib/mode', () => ({ isMock: () => true }));
jest.mock('@/lib/clock', () => ({ now: () => new Date('2025-05-21T12:00:00Z') })); // 5월 21일 오후 9:00

type ToastOptions = { actionLabel?: string; duration?: number; onAction?: () => void };
const mockToast = jest.fn<(text: string, opts?: ToastOptions) => void>();
jest.mock('@/components/ui', () => ({ toast: (text: string, opts?: ToastOptions) => mockToast(text, opts) }));

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});

// 읽기를 붙잡아 둘 수 있게 listDetections만 감쌈 (기본은 진짜 가짜 데이터 읽기)
const mockList = jest.fn<(since: Date) => Promise<LocationDetection[]>>();
jest.mock('../api', () => {
  const actual = jest.requireActual<typeof import('../api')>('../api');
  return { ...actual, listDetections: (since: Date) => mockList(since) };
});

const mockForget = jest.fn<(d: unknown, o?: unknown) => Promise<boolean>>();
const mockRestore = jest.fn<(d: unknown) => Promise<boolean>>();
jest.mock('../correct', () => ({
  forgetGeoDetection: (d: unknown, o?: unknown) => mockForget(d, o),
  restoreGeoDetection: (d: unknown) => mockRestore(d),
}));
const mockSyncLocation = jest.fn<(o?: unknown) => Promise<void>>();
jest.mock('../register', () => ({ syncLocation: (o?: unknown) => mockSyncLocation(o) }));
const mockSyncNow = jest.fn<() => Promise<void>>();
jest.mock('@/lib/alarmSync', () => ({ syncNow: () => mockSyncNow() }));

const mockChanged = jest.fn<() => void>();
type Hook = ReturnType<typeof useHomeDetections>;
let latest: Hook | null = null;
const current = new Proxy({} as Hook, { get: (_, key) => (latest as Hook)[key as keyof Hook] }); // 늘 가장 나중에 그린 값을 읽음
function Probe() {
  const value = useHomeDetections({ onChanged: mockChanged });
  useEffect(() => {
    latest = value;
  });
  return null;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}
async function render() {
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(createElement(Probe));
  });
  await flush();
  return renderer;
}
const kinds = () => current.rows.map((r) => r.kind);

let listener: ((state: AppStateStatus) => void) | null = null;
beforeEach(() => {
  jest.clearAllMocks();
  listener = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, fn: (state: AppStateStatus) => void) => {
    listener = fn;
    return { remove: () => undefined };
  }) as unknown as typeof AppState.addEventListener);
  mockList.mockImplementation((since) => jest.requireActual<typeof import('../api')>('../api').listDetections(since));
  mockForget.mockResolvedValue(true);
  mockRestore.mockResolvedValue(true);
  mockSyncLocation.mockResolvedValue(undefined);
  mockSyncNow.mockResolvedValue(undefined);
});

describe('useHomeDetections — 홈 감지 정정 줄', () => {
  it('오늘 위치로 잡은 출발 · 도착을 시각순으로 읽음', async () => {
    const renderer = await render();
    expect(current.rows.map((r) => [r.kind, r.at.getTime()])).toEqual([
      ['DEPART', kst(21, 482).getTime()],
      ['ARRIVE', kst(21, 532).getTime()],
    ]);
    await act(async () => renderer.unmount());
  });

  it('다시 읽었더니 목록이 달라졌으면 홈에 알림 — 첫 읽기 · 그대로면 알림 없음', async () => {
    const [depart, arrive] = await jest.requireActual<typeof import('../api')>('../api').listDetections(kst(21, 0));
    mockList.mockResolvedValueOnce([depart]);
    const renderer = await render();
    expect(mockChanged).not.toHaveBeenCalled(); // 처음 읽은 것은 알림 아님

    mockList.mockResolvedValueOnce([depart]);
    await act(async () => {
      listener?.('active');
    });
    await flush();
    expect(mockChanged).not.toHaveBeenCalled(); // 같은 목록

    mockList.mockResolvedValueOnce([depart, arrive]); // 위치로 도착이 새로 잡힘
    await act(async () => {
      listener?.('active');
    });
    await flush();
    expect(kinds()).toEqual(['DEPART', 'ARRIVE']);
    expect(mockChanged).toHaveBeenCalledTimes(1);
    await act(async () => renderer.unmount());
  });

  it('[아니에요] → 줄이 빠지고 토스트 [되돌리기](5초) → 누르면 줄이 돌아옴', async () => {
    const renderer = await render();
    const editLogs = db.editLogs.length;
    const depart = current.rows[0];

    await act(async () => {
      await current.reject(depart);
    });
    expect(kinds()).toEqual(['ARRIVE']);
    expect(mockForget).toHaveBeenCalledWith({ participantId: 'mock-21', kind: 'DEPART', at: kst(21, 482).getTime() }, { voidAlways: true }); // 폰 기억도 같이
    expect(db.editLogs.slice(editLogs)).toEqual([expect.objectContaining({ screen: 'H01', field: 'departed_at', editedValue: REJECTED_VALUE })]);
    expect(mockToast).toHaveBeenCalledTimes(1);
    const [text, opts] = mockToast.mock.calls[0];
    expect(text).toBe('출발 오전 8:02 기록을 지웠어요');
    expect(opts).toMatchObject({ actionLabel: '되돌리기', duration: 5000 });
    expect(mockSyncNow).toHaveBeenCalled(); // 폰 예약 · 감시 계획 다시 맞춤
    expect(mockSyncLocation).toHaveBeenCalledWith({ ignoreThrottle: true });
    expect(mockChanged).toHaveBeenCalledTimes(1); // 홈의 다른 줄(아침 카드)도 다시 읽게

    mockToast.mockClear();
    await act(async () => {
      opts!.onAction!();
    });
    await flush();
    expect(kinds()).toEqual(['DEPART', 'ARRIVE']);
    expect(mockRestore).toHaveBeenCalledWith({ participantId: 'mock-21', kind: 'DEPART', at: kst(21, 482).getTime() });
    expect(mockToast).toHaveBeenCalledWith('출발 오전 8:02 기록을 되돌렸어요', undefined);
    expect(db.editLogs.length).toBe(editLogs); // 고친 값 기록도 지워짐
    expect(mockChanged).toHaveBeenCalledTimes(2);
    await act(async () => renderer.unmount());
  });

  it('이미 바뀐 기록(그 사이 다른 시각으로 바뀜)은 지우지 않고 알림', async () => {
    const renderer = await render();
    mockForget.mockResolvedValue(false); // 폰도 그 판정을 모름
    const stale: LocationDetection = { ...current.rows[0], at: kst(21, 400) };
    await act(async () => {
      await current.reject(stale);
    });
    expect(mockToast).toHaveBeenCalledWith('이미 바뀐 기록이에요', undefined);
    expect((await listDetections(kst(21, 0))).map((d) => d.kind)).toEqual(['DEPART', 'ARRIVE']); // 서버 값은 그대로
    expect(mockSyncNow).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('지운 직후 다시 읽는 동안에도 [되돌리기]가 바로 먹음', async () => {
    const renderer = await render();
    const actualList = jest.requireActual<typeof import('../api')>('../api').listDetections;
    let release!: () => void;
    mockList.mockImplementationOnce(
      (since) =>
        new Promise((resolve) => {
          release = () => void actualList(since).then(resolve); // 붙잡힌 읽기 — 풀 때는 서버 값이 이미 지워진 뒤라 줄 하나가 빠진 목록
        }),
    );
    await act(async () => {
      await current.reject(current.rows[0]);
    });
    const [, opts] = mockToast.mock.calls[0];
    expect(opts).toMatchObject({ actionLabel: '되돌리기' });
    expect(current.busy).toBe(false); // 다시 읽기가 아직 안 끝났어도 버튼은 풀림

    mockToast.mockClear();
    await act(async () => {
      opts!.onAction!();
    });
    await flush();
    expect(mockRestore).toHaveBeenCalledTimes(1); // 조용히 무시되지 않음
    expect(mockToast).toHaveBeenCalledWith('출발 오전 8:02 기록을 되돌렸어요', undefined);
    await act(async () => {
      release(); // 먼저 시작한 낡은 읽기가 뒤늦게 끝나도 나중 읽기(되돌린 뒤)를 덮지 않음
    });
    await flush();
    expect(kinds()).toEqual(['DEPART', 'ARRIVE']);
    await act(async () => renderer.unmount());
  });

  it('되돌리는 중 폰 기억 맞춤이 던져도 다시 읽어 서버에 돌아온 줄이 보임', async () => {
    const renderer = await render();
    await act(async () => {
      await current.reject(current.rows[0]);
    });
    const [, opts] = mockToast.mock.calls[0];
    expect(kinds()).toEqual(['ARRIVE']);
    mockToast.mockClear();
    mockRestore.mockRejectedValueOnce(new Error('boom')); // 서버는 이미 돌아온 뒤
    await act(async () => {
      opts!.onAction!();
    });
    await flush();
    expect(mockToast).toHaveBeenCalledWith('되돌리지 못했어요. 다시 해 주세요', undefined);
    expect(kinds()).toEqual(['DEPART', 'ARRIVE']);
    await act(async () => renderer.unmount());
  });

  // 서버 값이 지워진 채 끝나므로 마지막에 둠 (가짜 데이터는 시험 사이에 안 되돌아옴)
  it('지우는 중 폰 기억 맞춤이 던지면 토스트로 알리고, 다시 읽어 줄이 서버 상태를 따름', async () => {
    const renderer = await render();
    mockForget.mockRejectedValueOnce(new Error('boom')); // 서버 값은 이미 지워진 뒤
    await act(async () => {
      await current.reject(current.rows[1]);
    });
    await flush();
    expect(mockToast).toHaveBeenCalledWith('정정하지 못했어요. 연결을 확인하고 다시 시도해 주세요.', undefined);
    expect(kinds()).toEqual(['DEPART']);
    await act(async () => renderer.unmount());
  });
});

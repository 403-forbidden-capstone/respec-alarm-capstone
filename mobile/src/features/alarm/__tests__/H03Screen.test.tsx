import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createElement, Fragment, type ComponentType } from 'react';
import { Text as RNText } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { SheetHost } from '@/components/ui';
import { now } from '@/lib/clock';
import { db, kst } from '@/mocks/data';

import * as api from '../api';
import { TRAVEL_CONFIRM_EDIT, TRAVEL_CONFIRM_OK, TravelConfirmNeeded } from '../travelConfirm';
import type { AlarmEdits, AlarmSettingsDraft, StandaloneWake } from '../types';

// H03 알람 설정 화면 — 알람 없는 일정(장소 미정 · 장소를 나중에 정함)을 열고, [알람 계산해 보기] → 미리 보기 → 저장,
//   같은 날 일정 없는 기상 알람이 있으면 합칠지 · 따로 둘지 묻는 시트. 데이터는 가짜 모드 api 그대로, 독립 기상 알람 · 저장 · 토스트만 바꿔 봄

let mockId = '';
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true, canDismiss: () => false },
  useLocalSearchParams: () => ({ id: mockId }),
  useIsFocused: () => true,
  useScrollToTop: () => {},
  useNavigation: () => ({ dispatch: jest.fn() }),
  // 화면에 들어온 것처럼 한 번 (effect와 같게)
  useFocusEffect: (effect: () => void | (() => void)) => jest.requireActual<typeof import('react')>('react').useEffect(effect, [effect]),
}));
jest.mock('@/lib/useLeaveGuard', () => ({ useLeaveGuard: () => ({ allowLeave: () => {} }) }));
jest.mock('@/features/auth/AuthProvider', () => ({ useAuth: () => ({ session: null }) }));

const mockToast = jest.fn<(text: string) => void>();
jest.mock('@/components/ui', () => ({ ...jest.requireActual<object>('@/components/ui'), toast: (text: string) => mockToast(text) }));

const mockWakes = jest.fn<(at: Date) => Promise<StandaloneWake[]>>();
const mockSave = jest.fn<(id: string, draft: AlarmSettingsDraft) => ReturnType<typeof api.saveAlarmSettings>>();
const mockPreview = jest.fn<(id: string, edits: AlarmEdits) => ReturnType<typeof api.previewAlarms>>();
jest.mock('../api', () => {
  const actual = jest.requireActual<typeof import('../api')>('../api');
  return {
    ...actual,
    listStandaloneWakes: (at: Date) => mockWakes(at),
    saveAlarmSettings: (id: string, draft: AlarmSettingsDraft) => mockSave(id, draft),
    previewAlarms: (id: string, edits: AlarmEdits) => mockPreview(id, edits),
  };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Screen = require('@/app/alarm/[id]').default as ComponentType;

jest.setTimeout(30_000); // 화면 전체를 처음 불러와 그리는 시험이라 전체 실행(병렬)에서는 5초를 넘기기도 함

const SEEDS = db.appointments.map((a) => ({ ...a }));
const actualSave = jest.requireActual<typeof import('../api')>('../api').saveAlarmSettings;
const actualPreview = jest.requireActual<typeof import('../api')>('../api').previewAlarms;
const EIGHT: StandaloneWake = { id: 'al-8', at: kst(23, 480) };
let renderer: ReactTestRenderer;

beforeEach(() => {
  mockToast.mockReset();
  mockWakes.mockReset();
  mockWakes.mockResolvedValue([]);
  mockSave.mockReset();
  mockSave.mockImplementation((id, draft) => actualSave(id, draft));
  mockPreview.mockReset();
  mockPreview.mockImplementation((id, edits) => actualPreview(id, edits));
});
afterEach(() => {
  act(() => renderer?.unmount());
  db.appointments.splice(0, db.appointments.length, ...SEEDS.map((a) => ({ ...a })));
});

const flush = () => act(async () => {});
async function open(id: string) {
  mockId = id;
  await act(async () => {
    renderer = create(createElement(SafeAreaProvider, { initialMetrics: { frame: { x: 0, y: 0, width: 390, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } } }, createElement(Fragment, null, createElement(Screen), createElement(SheetHost))));
  });
  await flush();
}

const textOf = (n: unknown): string => (typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(textOf).join('') : '');
// 공용 Text가 끼우는 한글 줄바꿈용 글자 이음(U+2060)은 빼고 비교
const screenText = () => renderer.root.findAllByType(RNText).map((n) => textOf(n.props.children)).join('\n').replace(/⁠/g, '');
const buttons = (label: string) => renderer.root.findAll((n) => n.props.label === label && typeof n.props.onPress === 'function');
const button = (label: string): ReactTestInstance => {
  const found = buttons(label);
  if (!found.length) throw new Error(`버튼 "${label}" 없음\n${screenText()}`);
  return found[0];
};
const press = async (label: string) => {
  await act(async () => {
    button(label).props.onPress();
  });
  await flush();
};
const byProp = (prop: string) => renderer.root.findAll((n) => typeof n.props[prop] === 'function')[0];

// 장소 없이 저장한 일정 (가짜 모드 = alarm-commit PLACE_PENDING과 같은 모양: 장소 빈칸 · 알람 없음)
const pendingMeeting = async () => (await api.createPlacePendingAppointment({ title: '캡스톤 회의', at: kst(23, 780), importance: 'NORMAL' })).id;
const placedMeeting = async () => {
  const id = await pendingMeeting();
  await api.updateAppointment(id, { place: '세종대학교', placeLat: 37.55, placeLng: 127.07 }, 'this', { confirmed: true });
  return id;
};
async function previewShown(id: string) {
  await open(id);
  await press('알람 계산해 보기');
  await flush();
}

describe('H03 — 알람 없는 일정', () => {
  it('장소 미정: 열리고 "장소 미정" · 장소를 정하라는 안내, 알람 계산 · 저장 버튼 없음 → 연결 일정에서 장소를 고르면 같은 일정에 장소가 붙고 [알람 계산해 보기]가 생김', async () => {
    const id = await pendingMeeting();
    await open(id);
    const text = screenText();
    expect(text).toContain('캡스톤 회의');
    expect(text).toContain('장소 미정');
    expect(text).toContain('장소가 정해지지 않아 알람을 계산하지 않았어요');
    expect(text).toContain('알람 없음');
    expect(buttons('알람 계산해 보기')).toHaveLength(0);
    expect(buttons('저장')).toHaveLength(0);

    // 연결 일정 → 편집 시트 → 장소 고르기 → 저장 (화면과 같은 콜백)
    await act(async () => byProp('onPickPlace').props.onPickPlace());
    await act(async () => byProp('onPick').props.onPick({ name: '세종대학교', lat: 37.55, lng: 127.07 }));
    await act(async () => byProp('onSave').props.onSave());
    await flush();

    const after = screenText();
    expect(after).toContain('세종대학교');
    expect(after).not.toContain('장소가 정해지지 않아');
    expect(buttons('알람 계산해 보기')).toHaveLength(1);
    expect((await api.getAppointment(id, { withoutAlarms: true }))?.alarms).toEqual([]); // 장소만 · 알람은 아직
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('[알람 계산해 보기] → 미리 보기(출발 · 도착 목표) · 저장 버튼 켜짐 — 저장을 누르기 전엔 저장 안 함 · 완료 토스트 없음 → 저장하면 알람이 생기고 "알람을 만들었어요"', async () => {
    const id = await placedMeeting();
    await previewShown(id);
    expect(screenText()).toContain('출발');
    expect(button('저장').props.disabled).toBe(false);
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();

    await press('저장');
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.calls[0][1].linkWakeAlarmId).toBeUndefined();
    expect(mockToast).toHaveBeenCalledWith('알람을 만들었어요');
    expect((await api.getAppointment(id))?.alarms.length).toBeGreaterThan(0);
  });
});

describe('H03 — 같은 날 일정 없는 기상 알람 합치기 시트', () => {
  // 그날 첫 일정이라 기상이 생기는 일정 — 기상이 새로 생길 때만 시트를 띄움
  const withWake = async () => {
    const id = await placedMeeting();
    Object.assign(db.appointments.find((a) => a.id === id)!, { withWake: true, prepMinutes: 60, predictedPrepMinutes: 60, beforePrepMinutes: 20 });
    mockWakes.mockResolvedValue([EIGHT]);
    await previewShown(id);
    expect(screenText()).toContain('기상');
    return id;
  };

  it('저장을 누르면 저장 전에 시트 — 직접 만든 기상 8:00 · 계산한 기상 · [합치기] · [따로 두기], 아직 저장 · 완료 토스트 없음', async () => {
    await withWake();
    await press('저장');
    const text = screenText();
    expect(text).toContain('같은 날 기상 알람이 있어요');
    expect(text).toContain('직접 만든 기상');
    expect(text).toContain('이 일정의 기상 (계산)');
    expect(buttons('오전 8:00 알람을 이 일정 기상으로 합치기')).toHaveLength(1);
    expect(buttons('따로 두기 (둘 다 울림)')).toHaveLength(1);
    expect(mockWakes).toHaveBeenCalledWith(kst(23, 780));
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('[합치기] → 기상 = 8:00 · link_wake 알람 id로 저장, 저장이 끝난 뒤에만 "합쳤어요"', async () => {
    await withWake();
    await press('저장');
    await press('오전 8:00 알람을 이 일정 기상으로 합치기');
    expect(mockSave).toHaveBeenCalledTimes(1);
    const draft = mockSave.mock.calls[0][1];
    expect([draft.linkWakeAlarmId, draft.times.WAKE]).toEqual(['al-8', kst(23, 480)]);
    expect(mockToast).toHaveBeenCalledWith('오전 8:00 기상 알람을 이 일정의 기상 알람으로 합쳤어요');
    expect(screenText()).not.toContain('같은 날 기상 알람이 있어요');
  });

  it('[따로 두기] → 합치지 않고 저장 (일정 없는 알람은 그대로)', async () => {
    await withWake();
    await press('저장');
    await press('따로 두기 (둘 다 울림)');
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.calls[0][1].linkWakeAlarmId).toBeUndefined();
    expect(mockSave.mock.calls[0][1].times.WAKE).toBeUndefined();
    expect(mockToast).toHaveBeenCalledWith('알람을 만들었어요');
  });

  it('시트 닫기 → 저장 안 함 · 다음 저장에서 다시 물음', async () => {
    await withWake();
    await press('저장');
    const sheet = renderer.root.findAll((n) => n.props.title === '같은 날 기상 알람이 있어요' && typeof n.props.onClose === 'function')[0];
    await act(async () => sheet.props.onClose()); // 바깥 누름 · 뒤로 가기 = 시트 onClose
    await flush();
    expect(screenText()).not.toContain('같은 날 기상 알람이 있어요');
    expect(mockSave).not.toHaveBeenCalled();
    await press('저장');
    expect(screenText()).toContain('같은 날 기상 알람이 있어요');
    expect(mockWakes).toHaveBeenCalledTimes(2);
  });

  it('[합치기]로 고른 저장이 실패하면 완료 토스트 없이 다음 저장에서 다시 물음 — 이전 선택(합치기)을 묻지 않고 다시 쓰지 않음', async () => {
    await withWake();
    mockSave.mockRejectedValueOnce(new Error('네트워크'));
    await press('저장');
    await press('오전 8:00 알람을 이 일정 기상으로 합치기');
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockToast).not.toHaveBeenCalledWith(expect.stringContaining('합쳤어요'));

    await press('저장');
    expect(screenText()).toContain('같은 날 기상 알람이 있어요'); // 다시 물음
    expect(mockSave).toHaveBeenCalledTimes(1);
    await press('따로 두기 (둘 다 울림)');
    expect(mockSave.mock.calls[1][1].linkWakeAlarmId).toBeUndefined(); // 지금 고른 것(따로 두기)대로
  });

  it('[합치기] 뒤 이동시간 확인 시트를 닫고(저장 안 함) 다시 저장하면 다시 물음 — 이전 합치기를 묻지 않고 다시 쓰지 않음', async () => {
    await withWake();
    mockSave.mockRejectedValueOnce(new TravelConfirmNeeded({ minutes: 35, source: 'ESTIMATE' }));
    await press('저장');
    await press('오전 8:00 알람을 이 일정 기상으로 합치기');
    expect(screenText()).toContain('이동시간을 확인해 주세요');
    await press(TRAVEL_CONFIRM_EDIT); // 저장하지 않고 닫음
    expect(mockToast).not.toHaveBeenCalled();

    await press('저장');
    expect(screenText()).toContain('같은 날 기상 알람이 있어요'); // 다시 물음
    expect(mockSave).toHaveBeenCalledTimes(1);
    await press('따로 두기 (둘 다 울림)');
    expect(mockSave.mock.calls[1][1].linkWakeAlarmId).toBeUndefined();
  });

  it('[합치기] 뒤 이동시간 확인 시트에서 [이 값으로 저장] — 같은 저장 흐름이라 고른 합치기를 그대로 씀', async () => {
    await withWake();
    mockSave.mockRejectedValueOnce(new TravelConfirmNeeded({ minutes: 35, source: 'ESTIMATE' }));
    await press('저장');
    await press('오전 8:00 알람을 이 일정 기상으로 합치기');
    await press(TRAVEL_CONFIRM_OK);
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect([mockSave.mock.calls[1][1].linkWakeAlarmId, mockSave.mock.calls[1][1].travelMinutes]).toEqual(['al-8', 35]);
    expect(mockToast).toHaveBeenCalledWith('오전 8:00 기상 알람을 이 일정의 기상 알람으로 합쳤어요');
  });
});

describe('H03 — 자동으로 안 생긴 기상 알람을 직접 켜기 (#624)', () => {
  // a2 = 오후 6시 저녁약속, 계산된 기상이 낮 12시 이후라 기상 없이 준비 · 출발 · 도착 (그룹 일정 참여 · 그날 두 번째 일정도 같은 모양)
  const wakeToggle = () => renderer.root.findAll((n) => n.props.label === '기상 알람' && typeof n.props.onChange === 'function')[0];
  const wakeSheet = () => renderer.root.findAll((n) => n.props.title === '기상 시각' && typeof n.props.onChange === 'function')[0];

  it('기상 줄은 "미설정" · 꺼짐으로 보이고, 켜서 시각을 고르면 기상이 생김 — 준비는 고정하지 않고 일정 기준 자동, 저장 뒤 다시 열어도 남음', async () => {
    await open('a2');
    expect(screenText()).toContain('미설정');
    expect(wakeToggle().props.value).toBe(false);

    await act(async () => wakeToggle().props.onChange(true));
    await flush();
    expect(wakeSheet()).toBeDefined();
    expect(wakeSheet().props.visible).toBe(true); // 기상 줄이 아직 없어도 시각 창이 뜸 (B-18)
    await act(async () => wakeSheet().props.onChange(kst(22, 600)));
    await flush();
    expect(screenText()).not.toContain('미설정');
    expect(screenText()).toContain('10:00'); // 기상 줄에 고른 시각

    await press('저장');
    expect(mockSave).toHaveBeenCalledTimes(1);
    const draft = mockSave.mock.calls[0][1];
    expect(draft.times.WAKE).toEqual(kst(22, 600));
    expect(draft.times.PREPARE).toBeUndefined(); // 준비는 직접 고른 값으로 고정하지 않음 — 일정 시각이 바뀌면 다시 계산
    expect(screenText()).toContain('5:10'); // 준비 17:10 그대로 — 기상을 따라 10:20으로 당겨지지 않음

    act(() => renderer.unmount());
    await open('a2');
    const saved = (await api.getAppointment('a2'))?.alarms.map((x) => x.kind);
    expect(saved).toEqual(['WAKE', 'PREPARE', 'DEPARTURE', 'ARRIVE']);
    expect(screenText()).not.toContain('미설정');
  });

  it('켜기를 눌러도 시각을 안 고르고 닫으면 그대로 미설정 · 저장할 것 없음', async () => {
    await open('a2');
    await act(async () => wakeToggle().props.onChange(true));
    await flush();
    await act(async () => wakeSheet().props.onClose());
    await flush();
    expect(screenText()).toContain('미설정');
    expect(button('저장').props.disabled).toBe(true);
  });

  it('시각을 안 건드리고 [확인]만 눌러도 그 시각으로 기상이 켜짐', async () => {
    await open('a2');
    await act(async () => wakeToggle().props.onChange(true));
    await flush();
    await act(async () => wakeSheet().props.onConfirm(kst(22, 600)));
    await flush();
    expect(screenText()).not.toContain('미설정');
    expect(button('저장').props.disabled).toBe(false);
  });
});

describe('H03 — 지났거나 5분 안인 알람은 켤 수 없음 (11/30 실기기: 오후 공동 약속에 고른 기상 13:25가 꺼짐)', () => {
  // 지금 = 가짜 모드 5월 22일 오전 7:55. a2 = 오후 6시 저녁약속(자동으로는 기상 없음)
  // 실서버 켜짐 규칙을 미리 보기에 덧씌움 — 11/30 Edge · 서버판 둘 다 같은 결과를 확인함. 가짜 모드 미리 보기에는 이 규칙이 없음
  //   기상 · 준비가 지금 + 5분보다 앞이면 꺼짐(PASSED, _shared/calc/validate.ts checkAlarms)
  //   아니면 지금 상태 — 지나서 꺼진 알람은 새 시각으로 다시 켬 (_shared/commit-core.ts resolveEnabled)
  const graceEnd = () => now().getTime() + 5 * 60_000;
  async function serverPreview(id: string, edits: AlarmEdits) {
    const preview = await actualPreview(id, edits);
    const saved = await api.getAppointment(id, { withoutAlarms: true });
    return {
      ...preview,
      alarms: preview.alarms.map((x) => {
        if (x.kind === 'ARRIVE') return x;
        const old = saved?.alarms.find((y) => y.kind === x.kind);
        const passed = (x.kind === 'WAKE' || x.kind === 'PREPARE') && x.at.getTime() < graceEnd();
        const wasOn = old ? old.enabled || old.at.getTime() < graceEnd() : true;
        return { ...x, enabled: !passed && wasOn };
      }),
    };
  }
  const NOTE = '지났거나 5분 안인 알람은 켤 수 없어요';
  const a2 = () => db.appointments.find((a) => a.id === 'a2')!;
  const wakeToggle = () => renderer.root.findAll((n) => n.props.label === '기상 알람' && typeof n.props.onChange === 'function')[0];
  const wakeSheet = () => renderer.root.findAll((n) => n.props.title === '기상 시각' && typeof n.props.onChange === 'function')[0];
  const wakeTime = () =>
    renderer.root.findAll((n) => typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith('기상 시각') && typeof n.props.onPress === 'function')[0];
  async function pickWake(at: Date) {
    await act(async () => wakeTime().props.onPress());
    await flush();
    await act(async () => wakeSheet().props.onChange(at));
    await flush();
  }
  const closeSheet = async () => {
    await act(async () => wakeSheet().props.onClose());
    await flush();
  };

  beforeEach(() => {
    mockPreview.mockImplementation(serverPreview);
  });
  afterEach(() => {
    db.disabledKinds.delete('a2:WAKE');
  });

  it('새 기상을 5분 안(7:58)으로 고르면 시트에서 바로 알리고, 기상 줄은 꺼짐 · "5분 안" · 켜기 막힘 + 이유 한 줄 → 8:30으로 바꾸면 따로 안 켜도 켜짐으로 저장', async () => {
    await open('a2');
    await act(async () => wakeToggle().props.onChange(true));
    await flush();
    await act(async () => wakeSheet().props.onChange(kst(22, 478)));
    await flush();
    expect(wakeSheet().props.error).toContain('5분');
    await closeSheet();
    expect(wakeToggle().props.value).toBe(false);
    expect(wakeToggle().props.disabled).toBe(true);
    expect(screenText()).toContain('5분 안');
    expect(screenText()).toContain(NOTE);

    await pickWake(kst(22, 510));
    expect(wakeSheet().props.error).toBeUndefined();
    await closeSheet();
    expect(wakeToggle().props.value).toBe(true);
    expect(wakeToggle().props.disabled).toBe(false);
    expect(screenText()).not.toContain(NOTE);
    await press('저장');
    const draft = mockSave.mock.calls[0][1];
    expect(draft.times.WAKE).toEqual(kst(22, 510));
    expect(draft.kinds.WAKE).not.toBe(false);
  });

  it('지나서 꺼진 채 저장된 기상(실서버에 남은 상태: 기상 13:25 · 꺼짐)은 "지남" · 켜기 막힘, 저장 전 표시 없음 → 새 시각을 고르면 켜짐으로 보이고 끈 값을 보내지 않음', async () => {
    Object.assign(a2(), { manual: { times: { WAKE: kst(22, 470) } } });
    db.disabledKinds.add('a2:WAKE');
    await open('a2');
    expect(screenText()).toContain('지남');
    expect(screenText()).toContain(NOTE);
    expect(wakeToggle().props.value).toBe(false);
    expect(wakeToggle().props.disabled).toBe(true);
    expect(button('저장').props.disabled).toBe(true);

    await pickWake(kst(22, 510));
    await closeSheet();
    expect(wakeToggle().props.value).toBe(true);
    await press('저장');
    expect(mockSave.mock.calls[0][1].kinds.WAKE).toBeUndefined(); // 지나서 꺼진 것은 사용자가 끈 것이 아님 — 서버가 새 시각으로 다시 켬
  });

  it('켜서 저장했는데 서버가 켜지 않았으면(그사이 5분 안이 됨) 이유를 알리고 켜기를 되돌림 — "저장 전"으로 남지 않음', async () => {
    Object.assign(a2(), { manual: { times: { WAKE: kst(22, 510) } } });
    db.disabledKinds.add('a2:WAKE'); // 사용자가 끈 8:30 기상
    mockSave.mockResolvedValue({ turnedOff: false, turnedOn: false, refused: ['WAKE'] });
    await open('a2');
    expect(wakeToggle().props.disabled).toBeFalsy();
    await act(async () => wakeToggle().props.onChange(true));
    await flush();
    await press('저장');
    expect(mockSave.mock.calls[0][1].kinds.WAKE).toBe(true);
    expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('켜지 않았어요'));
    expect(wakeToggle().props.value).toBe(false);
    expect(button('저장').props.disabled).toBe(true);
  });
});

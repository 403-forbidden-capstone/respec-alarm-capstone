import { describe, expect, it } from '@jest/globals';

import { formatTime } from '@/lib/format';
import { kst } from '@/mocks/data';

import { loadWakeAndMorning } from '../homeLoad';
import { toAppointmentDetail, toIntensity, toMorningSource, type AlarmRow, type AppointmentRows, type DayRow } from '../map';
import { morningCardView, toMorningPlan, tripCardOf, type MorningSource } from '../morning';
import { dayProgressOf } from '../progress';
import type { AlarmKind, AlarmTime, MorningPlan } from '../types';

// 홈 현황 카드 · 알람 강도 표시 고침 (항목 2 ~ 7) — 5월 22일 한국 시각, 팀 주간회의 10:00 (기상 8:00 · 준비 8:30 · 출발 9:00 · 도착 목표 9:50, 이동 50분)
const at = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return kst(22, h * 60 + m);
};
const alarm = (kind: AlarmKind, hhmm: string): AlarmTime => ({ id: `a1:${kind}`, kind, at: at(hhmm), enabled: true });
const source: MorningSource = {
  appointmentId: 'a1',
  title: '팀 주간회의',
  at: at('10:00'),
  place: '세종대학교',
  travelMinutes: 50,
  travelSource: '길찾기',
  alarms: [alarm('WAKE', '8:00'), alarm('PREPARE', '8:30'), alarm('DEPARTURE', '9:00'), alarm('ARRIVE', '9:50')],
  prepareStartedAt: null,
  departedAt: null,
  arrivedAt: null,
};
const plan = (o: Partial<MorningPlan> = {}): MorningPlan => ({ ...toMorningPlan(source, null)!, ...o });
const steps = (p: MorningPlan, hhmm: string) => dayProgressOf(p, at(hhmm))?.steps.map((s) => `${s.key}:${s.status}:${s.time}`);

describe('항목 2 — 기상 확정 직후 읽는 순서', () => {
  it('아침 계획은 진행 중 기상 확인(읽으면서 확정을 씀)이 끝난 뒤에 읽음', async () => {
    const log: string[] = [];
    const out = await loadWakeAndMorning(false, {
      getWakeInProgress: async () => {
        log.push('wake:start');
        await new Promise((r) => setTimeout(r, 5));
        log.push('wake:end');
        return null;
      },
      getMorningPlan: async () => {
        log.push('morning:start');
        return null;
      },
    });
    expect(log).toEqual(['wake:start', 'wake:end', 'morning:start']);
    expect(out).toEqual({ wake: null, morning: null });
  });

  it('저녁에는 아침 계획을 안 읽고, 못 읽어도 홈은 그대로(null)', async () => {
    let called = false;
    const getMorningPlan = async () => {
      called = true;
      throw new Error('x');
    };
    expect((await loadWakeAndMorning(true, { getWakeInProgress: async () => null, getMorningPlan })).morning).toBeNull();
    expect(called).toBe(false);
    expect((await loadWakeAndMorning(false, { getWakeInProgress: async () => null, getMorningPlan })).morning).toBeNull();
  });
});

describe('항목 3 — 단계는 기록으로만 (시각 짐작 없음)', () => {
  it('확정 · 준비 시작 · 출발 · 도착 기록이 없으면 준비 알람 시각이 지나도 기상이 지금 · 준비는 다음', () => {
    expect(steps(plan(), '8:40')).toEqual(['WAKE:now:8:00', 'PREPARE:next:8:30', 'MOVE:next:9:00', 'ARRIVE:next:9:50']);
  });

  it('준비 시작 기록만 있어도 기상은 완료(시각 없이 기상 완료), 준비는 지금', () => {
    const p = plan({ prepareStartedAt: at('8:31') });
    expect(steps(p, '8:40')).toEqual(['WAKE:done:', 'PREPARE:now:8:31부터', 'MOVE:next:9:00', 'ARRIVE:next:9:50']);
    expect(dayProgressOf(p, at('8:40'))?.spoken).toContain('기상 완료 · 준비 중 오전 8:31부터');
  });

  it('출발 기록이 있으면 기상 · 준비 완료, 이동 중이 지금', () => {
    expect(steps(plan({ departedAt: at('8:58') }), '9:10')).toEqual(['WAKE:done:', 'PREPARE:done:', 'MOVE:now:8:58 출발', 'ARRIVE:next:9:48']);
  });

  it('도착 기록만 있어도 기상 · 준비 · 출발 완료', () => {
    expect(steps(plan({ arrivedAt: at('9:49') }), '9:52')).toEqual(['WAKE:done:', 'PREPARE:done:', 'MOVE:done:', 'ARRIVE:done:9:49']);
  });

  it('준비 시작 기록은 하루 읽기(DayRow)에서 약속 줄로 넘어와 계획에 들어감', () => {
    const row: DayRow = {
      participant_id: 'p1',
      est_travel_minutes: 50,
      travel_source: 'API',
      departed_at: null,
      arrived_at: null,
      prepare_started_at: '2025-05-22T08:31:00+09:00',
      appointments: { appointment_id: 'a1', title: '팀 주간회의', appointment_at: '2025-05-22T10:00:00+09:00', dest_name: '세종대학교' },
      alarms: [],
    };
    const src = toMorningSource(row);
    expect(src.prepareStartedAt?.getTime()).toBe(at('8:31').getTime());
    expect(toMorningPlan({ ...src, alarms: source.alarms }, null)?.prepareStartedAt?.getTime()).toBe(at('8:31').getTime());
  });
});

describe('항목 7 — 기상 시각 전에 출발이 기록돼도 점 줄이 있음', () => {
  it('출발 기록 · 도착 기록이 있으면 기상 알람 전이어도 점 줄을 만듦 (이동 카드가 보이는 조건과 같게)', () => {
    const departed = plan({ departedAt: at('7:50') });
    expect(tripCardOf(departed, at('7:55'))).not.toBeNull();
    expect(dayProgressOf(departed, at('7:55'))?.steps.map((s) => s.status)).toEqual(['done', 'done', 'now', 'next']);
    expect(dayProgressOf(plan({ arrivedAt: at('7:55') }), at('7:56'))).not.toBeNull();
  });

  it('기록이 없으면 기상 알람 전에는 여전히 숨김', () => {
    expect(dayProgressOf(plan(), at('7:50'))).toBeNull();
  });
});

describe('항목 6 — 예상 이동분이 비면 0분이 아니라 모름', () => {
  const noTravel = (o: Partial<MorningPlan> = {}) => plan({ travelMinutes: null, ...o });

  it('하루 읽기의 est_travel_minutes가 비면 null', () => {
    const row: DayRow = {
      participant_id: 'p1',
      est_travel_minutes: null,
      travel_source: 'API',
      prepare_started_at: null,
      departed_at: null,
      arrived_at: null,
      appointments: { appointment_id: 'a1', title: 't', appointment_at: '2025-05-22T10:00:00+09:00', dest_name: '' },
      alarms: [],
    };
    expect(toMorningSource(row).travelMinutes).toBeNull();
  });

  it('아침 카드 — 지금 나가면 도착 · 여유 줄만 숨기고 나머지는 그대로', () => {
    const view = morningCardView(noTravel(), at('8:30'));
    expect(view.nowLine).toBeNull();
    expect(view.summary).toBe(`${formatTime(at('10:00'))} 팀 주간회의 · 세종대학교`);
    expect(view.untilDepart).toBe('출발까지 30분');
  });

  it('이동 중 카드 — 도착 예정 줄만 숨김, 도착했어요는 그대로', () => {
    const moving = tripCardOf(noTravel({ departedAt: at('9:00') }), at('9:10'));
    expect(moving).toMatchObject({ stage: 'MOVING', label: '이동 중', title: null });
    expect(tripCardOf(noTravel({ arrivedAt: at('9:40') }), at('9:50'))).toMatchObject({ stage: 'ARRIVED', title: formatTime(at('9:40')) });
  });

  it('점 줄 — 이동분을 모르면 도착 예상 시각이 없고, 알람 기준 도착 시각은 그대로', () => {
    expect(steps(noTravel({ departedAt: at('9:00'), arriveAt: null }), '9:10')?.[3]).toBe('ARRIVE:next:');
    expect(steps(noTravel(), '8:10')?.[3]).toBe('ARRIVE:next:9:50');
  });
});

// ----- 항목 4 -----
const kstIso = (hhmm: string) => `2025-05-22T${hhmm}:00+09:00`;
const row = (o: Partial<AlarmRow> = {}): AlarmRow => ({
  alarm_id: 'w',
  alarm_type: 'WAKE',
  scheduled_at: kstIso('08:00'),
  intensity: 'NORMAL',
  voice_tone: 'NEUTRAL',
  sound_key: 'theme_default',
  vibration: null,
  is_enabled: true,
  time_source: 'AUTO',
  intensity_source: 'AUTO',
  ...o,
});

describe('항목 4 — H03 강도 카드는 폰이 울리는 저장된 값', () => {
  it('저장된 값(자동으로 저장된 것)이 지금 입력으로 다시 계산한 자동 값과 달라도 저장된 값을 보임', () => {
    // 저장 때는 강(STRONG)이었는데 지금 입력(중요 · 지각 0)으로는 보통 — 폰은 강으로 울림
    const stored = row({ intensity: 'STRONG', sound_key: 'theme_urgent', voice_tone: 'DIRECT', vibration: 'STRONG_CONTINUOUS' });
    const intensity = toIntensity([stored], 'NORMAL', 0);
    expect(intensity.auto).toBe(1); // 근거 줄의 자동 값은 지금 입력 그대로
    expect(intensity.ringing).toEqual({ sound: 2, voice: 2, vibration: 2 });
    expect(intensity.axes.sound).toEqual({ level: 1, manual: false }); // 자동 · 직접 표시 규칙은 그대로
  });

  it('칸이 비면(진동 NULL) 전체 세기에서 풀어 씀, 저장된 알람이 없으면 null', () => {
    expect(toIntensity([row({ intensity: 'SOFT', sound_key: null, voice_tone: 'CALM', vibration: null })], 'NORMAL', 0).ringing).toEqual({ sound: 0, voice: 0, vibration: 0 });
    expect(toIntensity([], 'NORMAL', 0).ringing).toBeNull();
  });

  it('여러 알람이면 직접 고른 알람 → 기상 알람 → 첫 알람 순으로 읽음 (H02 단계와 같은 알람)', () => {
    const prepare = row({ alarm_id: 'p', alarm_type: 'PREPARE', intensity: 'STRONG', sound_key: 'theme_urgent', voice_tone: 'DIRECT', vibration: 'STRONG_CONTINUOUS' });
    const wake = row({ intensity: 'SOFT', sound_key: 'theme_calm', voice_tone: 'CALM' });
    expect(toIntensity([prepare, wake], 'NORMAL', 0).ringing?.sound).toBe(0);
  });

  it('알람 설정 읽기(toAppointmentDetail)에도 실림', () => {
    const rows = {
      appointment: { appointment_id: 'a', title: 't', appointment_at: kstIso('10:00'), dest_name: '', importance: 'NORMAL', recurrence_rule: null },
      participant: { participant_id: 'p', origin_name: '집', transport_type: 'TRANSIT', est_travel_minutes: 50, travel_source: 'API', prepare_minutes: 60, buffer_minutes: 10 },
      alarms: [row({ intensity: 'STRONG', sound_key: 'theme_urgent', voice_tone: 'DIRECT', vibration: 'STRONG_CONTINUOUS' })],
      groupName: null,
      items: [],
    } as unknown as AppointmentRows;
    expect(toAppointmentDetail(rows, 0).intensity.ringing).toEqual({ sound: 2, voice: 2, vibration: 2 });
  });
});

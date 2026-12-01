import { describe, expect, it } from '@jest/globals';

import { kst } from '@/mocks/data';

import { formatTime } from '@/lib/format';

import { toMorningPlan, tripCardOf, type MorningSource } from '../morning';
import { dayProgressOf } from '../progress';
import type { AlarmKind, AlarmTime, MorningPlan } from '../types';

// 5월 22일 한국 시각 — 팀 주간회의 10:00 (기상 8:00 · 준비 8:30 · 출발 9:00 · 도착 목표 9:50, 이동 50분)
const at = (hhmm: string, day = 22) => {
  const [h, m] = hhmm.split(':').map(Number);
  return kst(day, h * 60 + m);
};
const alarm = (kind: AlarmKind, hhmm: string): AlarmTime => ({ id: `a1:${kind}`, kind, at: at(hhmm), enabled: true });
const source: MorningSource = {
  appointmentId: 'a1',
  title: '팀 주간회의',
  at: at('10:00'),
  place: '세종대학교',
  travelMinutes: 50,
  alarms: [alarm('WAKE', '8:00'), alarm('PREPARE', '8:30'), alarm('DEPARTURE', '9:00'), alarm('ARRIVE', '9:50')],
  prepareStartedAt: null,
  departedAt: null,
  arrivedAt: null,
};
const plan = (o: Partial<MorningPlan> = {}): MorningPlan => ({ ...toMorningPlan(source, at('8:03'))!, ...o });
const view = (p: MorningPlan | null, hhmm: string) => dayProgressOf(p, at(hhmm))?.steps.map((s) => `${s.key}:${s.status}:${s.name}:${s.time}`);

describe('오늘 진행 표시줄', () => {
  it('기상 알람 전에는 숨김 — 확정 기록이 있으면 보임', () => {
    expect(dayProgressOf(plan({ wakeConfirmedAt: null }), at('7:50'))).toBeNull();
    expect(dayProgressOf(plan(), at('7:50'))).not.toBeNull();
    expect(dayProgressOf(null, at('8:10'))).toBeNull();
  });

  it('기상만 — 준비는 다음', () => {
    expect(view(plan(), '8:10')).toEqual(['WAKE:done:기상:8:03', 'PREPARE:next:준비:8:30', 'MOVE:next:출발:9:00', 'ARRIVE:next:도착:9:50']);
    // 확정 전이면 기상이 지금 · 알람 시각
    expect(view(plan({ wakeConfirmedAt: null }), '8:01')?.[0]).toBe('WAKE:now:기상:8:00');
  });

  it('준비 중 — 준비 시작 기록이 있으면 그 시각부터', () => {
    const p = plan({ prepareStartedAt: at('8:31') });
    expect(view(p, '8:40')).toEqual(['WAKE:done:기상:8:03', 'PREPARE:now:준비 중:8:31부터', 'MOVE:next:출발:9:00', 'ARRIVE:next:도착:9:50']);
  });

  it('준비 알람 시각이 지나도 준비 시작 기록이 없으면 준비(다음) — 알람 시각을 보임 (그룹 화면과 같은 규칙)', () => {
    expect(view(plan(), '8:40')?.[1]).toBe('PREPARE:next:준비:8:30');
    expect(dayProgressOf(plan(), at('8:40'))?.rail.map((r) => `${r.label}:${r.state}:${r.time}`)[1]).toBe('준비:next:오전 8:30');
  });

  it('이동 중', () => {
    const p = plan({ prepareStartedAt: at('8:31'), departedAt: at('8:58') });
    expect(view(p, '9:20')).toEqual(['WAKE:done:기상:8:03', 'PREPARE:done:준비:8:31', 'MOVE:now:이동 중:8:58 출발', 'ARRIVE:next:도착:9:48']);
  });

  it('이동 중이면 도착 칸 시각 = 이동 중 카드의 도착 예정(출발 + 이동)', () => {
    const p = plan({ departedAt: at('9:05') });
    expect(view(p, '9:20')?.[3]).toBe('ARRIVE:next:도착:9:55');
    expect(tripCardOf(p, at('9:20'))?.title).toBe(`${formatTime(at('9:55'))} 도착 예정`);
  });

  it('도착 — 모두 완료, 읽어 주기 글에는 오전 · 오후와 예정', () => {
    const p = plan({ prepareStartedAt: at('8:31'), departedAt: at('8:58'), arrivedAt: at('9:49') });
    expect(view(p, '9:52')).toEqual(['WAKE:done:기상:8:03', 'PREPARE:done:준비:8:31', 'MOVE:done:출발:8:58', 'ARRIVE:done:도착:9:49']);
  });

  it('읽어 주기 글 = 그려진 점 줄과 같은 칸 · 같은 시각 · 상태 말 (지난 칸 완료 · 지금 칸 지금 · 다음 칸 예정)', () => {
    // 기상 확인 전 — 기상 칸이 지금: '기상 확인 전'(확정된 기상 완료와 다른 말)
    expect(dayProgressOf(plan({ wakeConfirmedAt: null }), at('8:10'))?.spoken).toBe('오늘 진행 — 기상 확인 전 오전 8:00 · 준비 오전 8:30 예정 · 출발 오전 9:00 예정 · 일정 오전 10:00 예정');
    // 기상 확정 · 준비 시작 · 이동 중
    expect(dayProgressOf(plan({ prepareStartedAt: at('8:31') }), at('8:40'))?.spoken).toBe('오늘 진행 — 기상 오전 8:00 완료 · 준비 중 오전 8:30 지금 · 출발 오전 9:00 예정 · 일정 오전 10:00 예정');
    expect(dayProgressOf(plan({ departedAt: at('8:58') }), at('9:10'))?.spoken).toBe('오늘 진행 — 기상 오전 8:00 완료 · 준비 오전 8:30 완료 · 이동 중 오전 9:00 지금 · 일정 오전 10:00 예정');
  });

  it('읽어 주기 글 — 준비 알람이 없으면 준비 칸을 읽지 않음, 도착하면 마지막 칸은 도착 시각', () => {
    const noPrepare = plan({ prepareAt: null, wakeConfirmedAt: null });
    expect(dayProgressOf(noPrepare, at('8:10'))?.spoken).toBe('오늘 진행 — 기상 확인 전 오전 8:00 · 출발 오전 9:00 예정 · 일정 오전 10:00 예정');
    const arrived = plan({ prepareStartedAt: at('8:31'), departedAt: at('8:58'), arrivedAt: at('9:49') });
    expect(dayProgressOf(arrived, at('9:52'))?.spoken).toBe('오늘 진행 — 기상 오전 8:00 완료 · 준비 오전 8:30 완료 · 출발 오전 9:00 완료 · 도착 오전 9:49 완료');
  });

  it('약속 + 60분 뒤 숨김 — 이동 카드(tripCardOf)와 같은 때, 일찍 도착해도 같음', () => {
    const early = plan({ departedAt: at('8:58'), arrivedAt: at('9:49') }); // 약속 10:00보다 일찍 도착
    expect(dayProgressOf(early, at('10:59'))).not.toBeNull();
    expect(dayProgressOf(early, at('11:00'))).not.toBeNull();
    expect(dayProgressOf(early, at('11:01'))).toBeNull();
    expect(dayProgressOf(plan(), at('11:00'))).not.toBeNull();
    expect(dayProgressOf(plan(), at('11:01'))).toBeNull();
    // 이동 카드와 같은 때 사라짐
    expect([at('11:00'), at('11:01')].map((t) => [tripCardOf(early, t) != null, dayProgressOf(early, t) != null])).toEqual([[true, true], [false, false]]);
  });

  it('저녁에는 숨김', () => {
    const p = plan({ wakeAt: at('19:00'), at: at('23:00') });
    expect(dayProgressOf(p, at('19:30'))).toBeNull();
  });
});

describe('오늘 진행 점 줄(rail)', () => {
  const rail = (p: MorningPlan, hhmm: string) => dayProgressOf(p, at(hhmm))?.rail.map((r) => `${r.label}:${r.state}:${r.time}`);
  it('경우별 이름 · 상태 · 알람 시각', () => {
    expect(rail(plan(), '8:10')).toEqual(['기상:done:오전 8:00', '준비:next:오전 8:30', '출발:next:오전 9:00', '일정:next:오전 10:00']);
    expect(rail(plan({ prepareStartedAt: at('8:31') }), '8:40')).toEqual(['기상:done:오전 8:00', '준비 중:now:오전 8:30', '출발:next:오전 9:00', '일정:next:오전 10:00']);
    expect(rail(plan({ prepareStartedAt: at('8:31'), departedAt: at('9:05') }), '9:20')).toEqual(['기상:done:오전 8:00', '준비:done:오전 8:30', '이동 중:now:오전 9:00', '일정:next:오전 10:00']);
    expect(rail(plan({ departedAt: at('8:58'), arrivedAt: at('9:49') }), '9:52')).toEqual(['기상:done:오전 8:00', '준비:done:오전 8:30', '출발:done:오전 9:00', '도착:done:오전 9:49']);
  });
  it('준비 알람이 없으면 준비 칸을 뺌', () => {
    expect(rail(plan({ prepareAt: null }), '8:10')).toEqual(['기상:done:오전 8:00', '출발:next:오전 9:00', '일정:next:오전 10:00']);
  });
});

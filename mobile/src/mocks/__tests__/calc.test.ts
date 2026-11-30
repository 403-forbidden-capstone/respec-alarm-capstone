import { describe, expect, it } from '@jest/globals';

import { formatTime } from '@/lib/format';

import { alarmChain, autoLevel, memberState, mockWakeRow } from '../calc';
import { db, kst } from '../data';

const appointment = (id: string) => {
  const a = db.appointments.find((x) => x.id === id);
  if (!a) throw new Error(id);
  return a;
};
const times = (id: string) => alarmChain(appointment(id)).map((x) => `${x.kind} ${formatTime(x.at)}`);

// 목업 · 발표 자료의 숫자와 같은지 — 실제 계산(#32)을 만들 때 기준으로 씀
describe('ALG-01 알람 역산', () => {
  it('11시 팀 주간회의: 기상 9:10 · 준비 9:30 · 출발 10:15 · 도착 목표 10:50', () => {
    expect(times('a1')).toEqual(['WAKE 오전 9:10', 'PREPARE 오전 9:30', 'DEPARTURE 오전 10:15', 'ARRIVE 오전 10:50']);
  });

  it('그날 첫 일정이 아니면 기상 없이 준비부터', () => {
    expect(times('a2')).toEqual(['PREPARE 오후 5:10', 'DEPARTURE 오후 5:35', 'ARRIVE 오후 5:55']);
  });
});

describe('ALG-02 강도', () => {
  // D69: 기본 보통 — 중요도 평소(LOW)인 a2도 약이 아니라 중. 규칙 표 전체는 supabase/functions/_shared/calc/intensity.test.ts
  it('기본은 보통, 최근 4주 늦잠 지각이 2회 이상이면 한 단계 올림', () => {
    expect(autoLevel(appointment('a1'))).toBe(1);
    expect(autoLevel(appointment('a2'))).toBe(1);
    db.lateCount4w = 2;
    try {
      expect(autoLevel(appointment('a1'))).toBe(2);
      expect(autoLevel(appointment('a2'))).toBe(2);
    } finally {
      db.lateCount4w = 1;
    }
  });

  it('매우 중요(HIGH)는 한 단계 올려 강', () => {
    expect(autoLevel({ ...appointment('a1'), importance: 'HIGH' })).toBe(2);
  });
});

describe('그룹원 기상 상태 — 서버 get_group_wake 줄 흉내 (친구 7장)', () => {
  const morning = kst(22, 545); // 오전 9:05

  it('오전 9:05 기준 — 기상까지만(준비 시작은 일어남에 머묾), 아직은 알람 시각', () => {
    expect(memberState('sy', morning).text).toBe('기상 완료 · 오전 8:35');
    expect(memberState('jh', morning)).toEqual({ stage: 'WOKE', text: '기상 완료 · 오전 8:30', dot: 'ok', woke: true });
    expect(memberState('js', morning)).toMatchObject({ stage: 'NO_ALARM', text: '알람 없음' }); // 기상 알람을 직접 끈 사람 — 출발 · 도착 공유 전엔 준비 알람 시각도 안 보임
    expect(memberState('me', morning).text).toBe('취침 중 · 오전 9:10 알람');
  });

  it('줄 모양: 미루기 횟수 · 해제 시각 칸 없음, 시나리오가 없는 사람은 null(공유 안 함)', () => {
    expect(Object.keys(mockWakeRow('sy', morning) ?? {}).sort()).toEqual(['arrived_at', 'departed_at', 'is_me', 'prepare_alarm_at', 'prepare_started_at', 'trip_appointment_at', 'trip_visible', 'user_id', 'wake_alarm_at', 'wake_confirmed_at', 'wake_status']);
    expect(mockWakeRow('mom', morning)).toBeNull();
  });

  it('전날 밤에는 그날 알람 시각', () => {
    expect(memberState('sy', kst(21, 1260)).text).toBe('취침 중 · 오전 8:30 알람');
  });
});

// 친구 깨우기 알람 강도 — 출발까지 남은 분 60 / 30 경계, 알람 자체 강도와 max, 출발 시각 정하는 순서
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { friendWakeDepartMs, friendWakeFields, friendWakeLevel, friendWakeTimeLevel } from './friend-wake.ts';
import type { Level } from './types.ts';

const NOW = Date.parse('2026-11-30T22:00:00Z');
const inMin = (m: number) => NOW + m * 60_000;

test('시간 단계: 60분 이상 약 · 30분 이상 60분 미만 중 · 30분 미만(출발이 지났어도) 강 — 경계는 60 · 30분 정각이 윗 단계 쪽이 아님', () => {
  const cases: [number, Level][] = [[180, 0], [60, 0], [59.9, 1], [45, 1], [30, 1], [29.9, 2], [25, 2], [0, 2], [-40, 2]];
  for (const [m, level] of cases) assert.equal(friendWakeTimeLevel(inMin(m), NOW), level, `${m}분 남음`);
});

test('출발 시각을 모르면 시간 단계는 약(0) — 알람 자체 강도가 그대로 이김', () => {
  assert.equal(friendWakeTimeLevel(null, NOW), 0);
  assert.equal(friendWakeLevel({ departMs: null, nowMs: NOW, ownLevel: 1 }), 1);
  assert.equal(friendWakeLevel({ departMs: null, nowMs: NOW }), 0);
});

test('최종 단계 = max(시간 단계, 알람 자체 단계) — 친구 알람이 내 원래 알람보다 약해지지 않음', () => {
  assert.equal(friendWakeLevel({ departMs: inMin(120), nowMs: NOW, ownLevel: 0 }), 0);
  assert.equal(friendWakeLevel({ departMs: inMin(120), nowMs: NOW, ownLevel: 1 }), 1); // 시간은 약인데 알람이 중
  assert.equal(friendWakeLevel({ departMs: inMin(120), nowMs: NOW, ownLevel: 2 }), 2);
  assert.equal(friendWakeLevel({ departMs: inMin(45), nowMs: NOW, ownLevel: 0 }), 1);
  assert.equal(friendWakeLevel({ departMs: inMin(45), nowMs: NOW, ownLevel: 2 }), 2);
  assert.equal(friendWakeLevel({ departMs: inMin(25), nowMs: NOW, ownLevel: 0 }), 2);
  assert.equal(friendWakeLevel({ departMs: inMin(25), nowMs: NOW, ownLevel: null }), 2);
});

test('네 축은 LEVEL_FIELDS[단계] 그대로 (자동 알람과 같은 세팅)', () => {
  assert.deepEqual(friendWakeFields(0), { intensity: 'SOFT', voiceTone: 'CALM', soundKey: 'theme_calm', vibration: 'NONE' });
  assert.deepEqual(friendWakeFields(1), { intensity: 'NORMAL', voiceTone: 'NEUTRAL', soundKey: 'theme_default', vibration: 'SHORT_REPEAT' });
  assert.deepEqual(friendWakeFields(2), { intensity: 'STRONG', voiceTone: 'DIRECT', soundKey: 'theme_urgent', vibration: 'STRONG_CONTINUOUS' });
});

test('출발 시각: 출발 알람 시각 → 약속 시각 − 이동분 → 약속 시각 → 없음(null)', () => {
  const appt = inMin(300);
  assert.equal(friendWakeDepartMs({ departAlarmMs: inMin(240), appointmentMs: appt, travelMinutes: 40 }), inMin(240));
  assert.equal(friendWakeDepartMs({ appointmentMs: appt, travelMinutes: 40 }), inMin(260));
  assert.equal(friendWakeDepartMs({ departAlarmMs: null, appointmentMs: appt, travelMinutes: null }), appt);
  assert.equal(friendWakeDepartMs({ appointmentMs: appt }), appt);
  assert.equal(friendWakeDepartMs({}), null);
  assert.equal(friendWakeDepartMs({ appointmentMs: Number.NaN }), null);
});

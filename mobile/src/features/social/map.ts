// DB 행 → 화면 타입(types.ts) 바꾸기 — 순수 함수만 (시험: __tests__/map.test.ts). 쿼리는 real/
// 그룹 기상 상태 — 기상은 3단계(취침 중 · 알람 울림 · 기상 완료), 출발 · 도착 공유를 켠 사람은 준비 시작 · 출발 · 도착까지 (친구 7장, 11/19 D59 범위를 도착까지로 넓힘)
import { KIND_LABEL, LEVELS, type AlarmKind } from '@/features/alarm/types';
import { now } from '@/lib/clock';
import { parseDbTime } from '@/lib/dbTime';
import { dateParts, formatTime, minutesBetween, startOfDay } from '@/lib/format';
import type { Enums } from '@/types/database';
import { levelOfIntensity, levelOfSoundKey } from '@shared/calc/intensity.ts';
import { isMoving as isMovingAt, MOVING_UNTIL_AFTER_APPOINTMENT_MINUTES, stageOf, wakePhaseOf } from '@shared/group-wake-state.ts';

import type { FriendLink, FriendRelation, HandleSearch, MemberAlarm, OpenedLink, Person, TripCounts, WakeState } from './types';

// ---------------------------------------------------------------------------
// 사람
// ---------------------------------------------------------------------------

// get_public_profiles · search_by_handle · search_related_by_name이 주는 공개 칸 (닉네임 · 사진 · 아이디)
export type ProfileRow = { user_id: string; nickname: string; handle: string | null; profile_image_url: string | null };

// 이름 첫 글자 (아바타)
export const initialOf = (text: string) => [...text.trim()][0] ?? '?';

// 실데이터엔 닉네임 하나뿐이라 name · short가 같음 (목업은 이름 이수연 / 짧은 이름 수연)
export function personFromProfile(p: ProfileRow): Person {
  return { id: p.user_id, name: p.nickname, short: p.nickname, initial: initialOf(p.nickname), handle: p.handle ? `@${p.handle}` : null };
}

// 공개 프로필을 못 읽는 사람 (관계가 끊긴 직후 등) — 가짜 api와 같은 글자
export const unknownPerson = (id: string): Person => ({ id, name: '알 수 없음', short: '?', initial: '?', handle: null });

// 2025년 3월부터 함께하는 중
export function sinceLabel(createdAt: string): string {
  const { year, month } = dateParts(parseDbTime(createdAt));
  return `${year}년 ${month}월부터 함께하는 중`;
}

// ---------------------------------------------------------------------------
// 그룹 기상 상태 (get_group_wake, 친구 7장)
// ---------------------------------------------------------------------------

// 함수가 주는 칸 — 단계 · 알람 시각 · 확인 시각 · 출발 · 도착 시각 (미루기 횟수 · 알람 끈 시각 · 울린 시각 · 미확인 시각 · 장소 · 감지 출처는 서버가 안 줌, 7-37)
//   departed_at · arrived_at = 그 사람이 이 그룹에 출발 · 도착 공유를 켰고 그 그룹 약속 참여 행일 때만 값이 있음. trip_visible = 출발 · 도착 공유가 켜져 있음(시각이 아직 없어도 true)
export type WakeRow = {
  user_id: string;
  is_me: boolean;
  wake_alarm_at: string | null; // 그날 첫 켜진 기상 알람 시각
  wake_confirmed_at: string | null;
  wake_status: string; // SCHEDULED · RINGING · DISMISSED · MISSED · CONFIRMED · NO_ALARM
  departed_at?: string | null;
  arrived_at?: string | null;
  trip_visible?: boolean;
  trip_appointment_at?: string | null; // 출발 · 도착 기록이 가장 최근인 그 그룹 약속의 시각 — '이동 중'은 이 시각 + 60분까지만
  // 준비 알람 시각 · 준비 시작(= 준비 알람 해제) 시각 — 출발 · 도착 공유(trip_visible)가 아니면 null (11/19 서버 PR). 서버 PR 머지 뒤 생성 타입(database.ts)으로 바꿈
  prepare_alarm_at?: string | null;
  prepare_started_at?: string | null;
};

// 단계 고르기(stageOf · isMoving · 이동 중 60분)는 서버 그룹 안내와 같이 쓰려고 @shared/group-wake-state.ts로 옮김 — 규칙은 그대로
export { MOVING_UNTIL_AFTER_APPOINTMENT_MINUTES, stageOf };
export const isMoving = (row: Pick<WakeRow, 'departed_at' | 'arrived_at' | 'trip_appointment_at'>, current: Date) => isMovingAt(row, current, parseDbTime);

export const NO_APPOINTMENT_STATE: WakeState = { stage: 'NO_APPOINTMENT', text: '오늘은 그룹 약속이 없어요', dot: null, woke: false };
// 약속 있는 날 줄이 없는 멤버 — 동의 안 함 · 나를 숨김 · 차단을 구분하지 않음 (7-06 · 7-10)
export const NOT_SHARED_STATE: WakeState = { stage: 'NOT_SHARED', text: '공유 안 함', dot: null, woke: false };

const at = parseDbTime; // DB 시각 글자 (lib/dbTime)

// '오전 8:50 알람' — 알람 시각 한 줄 (앱 다른 화면처럼 오전 · 오후를 붙임, 11/9 결정표) (G02 아직 단계 · G03, 7-다)
export const alarmLine = (alarmAt: Date | null) => (alarmAt ? `${formatTime(alarmAt)} 알람` : null);

// 멤버 한 줄의 기상 상태 — 목업 G02 · G03 글자 · 점 그대로(11/19 지형님): 취침 중 · 알람 울리는 중 · 기상 확인 전 · 기상 완료 · 준비 중 · 이동 중 · 출발 · 도착
//   위가 우선: 도착 · 출발 시각 → 준비 시작 시각(준비 알람 해제 체크) → 알람 기준 글자. '준비 중'은 짐작이 아니라 준비 시작 체크가 있을 때만 —
//   기상 확인 뒤 준비 시작 체크 전에는 출발 · 도착 공유를 켰어도 '기상 완료'. 출발 · 도착 · 준비 시작은 기상 확인 전이어도 보임. 색 + 글자를 같이 (14-파)
//   기상 알람이 없는 날(NO_ALARM)은 출발 · 도착 공유를 켠 사람의 준비 알람 시각을 '준비 알람 오후 5:10'(점 없음)으로, 그 밖엔 '알람 없음'
//   점: 취침 중 = 회색 z, 알람 울림 · 확인 전 = 노란 z, 준비 중 = 파랑, 출발 · 이동 중 = 보라, 끝(기상 완료 · 도착) = 초록 (목업 memberState)
//   해제와 미확인은 같은 '알람 울림 · 기상 확인 전' — 미확인 글자 · 미루기 횟수는 본인만 (7-바)
//   dayHasRows = 함수가 그날 줄을 하나라도 줬는지 (나는 늘 나오니 비었으면 그 그룹 약속이 없는 날, D57)
export function wakeStateOf(row: WakeRow | undefined, dayHasRows: boolean, current: Date = now()): WakeState {
  if (!dayHasRows) return NO_APPOINTMENT_STATE;
  if (!row) return NOT_SHARED_STATE;
  const time = (value: string | null | undefined) => (value ? formatTime(at(value)) : '');
  // 서버 단계가 SCHEDULED여도 알람 시각이 지났으면 울림으로 봄 — 울림 기록(alarm_events TRIGGERED)이 폰에서 늦게 올라오면 서버는 한동안 SCHEDULED라
  //   알람 시각이 지나도 회색 '취침 중'이고 깨우기 버튼이 없었음. @shared/group-wake-state.ts는 서버 그룹 안내와 같이 쓰는 파일이라 여기서만 바꿈 (RANG = 해제 · 미확인과 같은 '알람 울림 · 기상 확인 전')
  const phaseRow = row.wake_status === 'SCHEDULED' && row.wake_alarm_at && at(row.wake_alarm_at).getTime() <= current.getTime() ? { ...row, wake_status: 'RANG' } : row;
  switch (wakePhaseOf(phaseRow, current, at)) {
    case 'ARRIVED':
      return { stage: 'ARRIVED', text: `도착 · ${time(row.arrived_at)}`, dot: 'ok', woke: true };
    case 'MOVING':
      return { stage: 'DEPARTED', text: `이동 중 · ${time(row.departed_at)} 출발`, dot: 'move', woke: true };
    case 'DEPARTED':
      return { stage: 'DEPARTED', text: `출발 · ${time(row.departed_at)}`, dot: 'move', woke: true };
    case 'PREPARING':
      return { stage: 'PREPARING', text: `준비 중 · ${time(row.prepare_started_at)} 시작`, dot: 'mid', woke: true };
    case 'WOKE':
      return { stage: 'WOKE', text: row.wake_confirmed_at ? `기상 완료 · ${time(row.wake_confirmed_at)}` : '기상 완료', dot: 'ok', woke: true };
    case 'RINGING':
      return { stage: 'RANG', text: '알람 울리는 중', dot: 'rang', woke: false };
    case 'RANG':
      return { stage: 'RANG', text: '알람 울림 · 기상 확인 전', dot: 'rang', woke: false };
    case 'SCHEDULED': {
      const line = alarmLine(row.wake_alarm_at ? at(row.wake_alarm_at) : null);
      return { stage: 'SCHEDULED', text: line ? `취침 중 · ${line}` : '취침 중', dot: 'sleep', woke: false };
    }
    case 'PREP_SCHEDULED':
      return { stage: 'PREP_SCHEDULED', text: `준비 알람 ${time(row.prepare_alarm_at)}`, dot: null, woke: false };
    case 'NO_ALARM':
      return { stage: 'NO_ALARM', text: '알람 없음', dot: null, woke: false };
  }
}

// 일어난 것으로 셈 — 기상 확인 + 준비 시작 · 출발 · 도착 시각이 있는 사람(기상 확인 전이어도)
const wokeRow = (r: WakeRow) => stageOf(r.wake_status) === 'WOKE' || !!r.prepare_started_at || !!r.departed_at || !!r.arrived_at;
// 준비 중 = 준비 시작 체크가 있고 아직 출발 · 도착이 없음 (wakeStateOf와 같은 규칙)
const isPreparing = (r: WakeRow) => !!r.prepare_started_at && !r.departed_at && !r.arrived_at;

// 오늘 일어난 사람 수 — 준비 중 · 출발 · 도착 포함. 약속 없는 날(줄 없음)은 null이라 G01이 그 줄을 숨김 (7-사 · 7-34)
export const wokeCountOf = (rows: readonly WakeRow[]): number | null => (rows.length ? rows.filter(wokeRow).length : null);

// G01 요약 줄 숫자 — 누군가 도착했거나 이동 중이거나 준비 중일 때만(없으면 null, 줄은 '오늘 n명 기상 완료'). 기상 완료 = 준비 시작 전 + 출발 뒤 이동 중이 끝난 사람
export function tripCountsOf(rows: readonly WakeRow[], current: Date = now()): TripCounts | null {
  const arrived = rows.filter((r) => r.arrived_at).length;
  const moving = rows.filter((r) => isMoving(r, current)).length;
  const preparing = rows.filter(isPreparing).length;
  if (arrived + moving + preparing === 0) return null;
  // 출발했지만 약속 + 60분이 지나도록 도착 기록이 없는 사람은 기상 완료로 셈
  return { arrived, moving, preparing, woke: rows.filter((r) => wokeRow(r) && !r.arrived_at && !isMoving(r, current) && !isPreparing(r)).length };
}

// 팀 주간회의 · 세종대학교 · 오전 10:00
// 장소가 빈 줄(보는 사람이 그룹 멤버가 아니라 서버가 숨긴 공동 약속)은 '그룹 일정 · 오전 10:00'으로 — 빈 칸을 건너뜀
export const appointmentLabel = (title: string, place: string, when: Date) => [title, place, formatTime(when)].filter(Boolean).join(' · ');

// ---------------------------------------------------------------------------
// G04 공유받은 알람 (get_shared_alarm_appointments + alarms)
// ---------------------------------------------------------------------------

// 약속 하나가 카드 하나 — 기상 · 준비 · 출발 알람을 묶음 (도착 목표는 울리는 알람이 아니라 카드에 안 넣음)
export const CHAIN_KINDS: readonly AlarmKind[] = ['WAKE', 'PREPARE', 'DEPARTURE'];

export type SharedApptRow = { alarm_id: string; appointment_id: string; title: string; dest_name: string; appointment_at: string };
export type SharedAlarmRow = {
  alarm_id: string;
  alarm_type: Enums<'alarm_type'>;
  scheduled_at: string;
  intensity: Enums<'alarm_intensity'>;
  sound_key: string | null;
  is_enabled: boolean;
  time_source: Enums<'alarm_value_source'>;
  original_scheduled_at?: string | null; // 친구 제안을 처음 적용하기 직전의 시각
};

export type SharedCard = { appointmentId: string; title: string; place: string; appointmentAt: Date; alarms: SharedAlarmRow[] };

// 약속마다 기상 · 준비 · 출발 알람을 시각순으로 묶음. 순서는 약속 시각순(함수가 그렇게 줌), 알람이 하나도 안 읽히면 카드를 만들지 않음
export function groupSharedCards(appointments: readonly SharedApptRow[], alarms: readonly SharedAlarmRow[]): SharedCard[] {
  const byId = new Map(alarms.map((a) => [a.alarm_id, a]));
  const cards = new Map<string, SharedCard>();
  for (const row of appointments) {
    const alarm = byId.get(row.alarm_id);
    if (!alarm || !CHAIN_KINDS.includes(alarm.alarm_type as AlarmKind)) continue;
    const card = cards.get(row.appointment_id) ?? {
      appointmentId: row.appointment_id,
      title: row.title,
      place: row.dest_name,
      appointmentAt: at(row.appointment_at),
      alarms: [],
    };
    card.alarms.push(alarm);
    cards.set(row.appointment_id, card);
  }
  for (const card of cards.values()) card.alarms.sort((a, b) => at(a.scheduled_at).getTime() - at(b.scheduled_at).getTime());
  return [...cards.values()];
}

// 약속 시각이 지난 카드는 거름 (함수는 지난 알람도 줌 — 작성자 판단: 화면은 앞으로 올 알람만). 꺼진 알람은 다시 켤 수 있게 남김
export const upcomingCards = (cards: readonly SharedCard[], nowMs: number) => cards.filter((c) => c.appointmentAt.getTime() >= nowMs);

// 준비 · 출발부터 약속까지 — 이동 · 여유 값은 남의 참여 조건이라 못 읽고, 읽을 수 있는 알람 간격으로만 적음
function noteOf(card: SharedCard): string {
  const first = card.alarms[0];
  const departure = card.alarms.find((a) => a.alarm_type === 'DEPARTURE');
  if (!first || !departure || first === departure) return '';
  return `준비 ${minutesBetween(at(first.scheduled_at), at(departure.scheduled_at))}분 · 출발부터 약속까지 ${minutesBetween(at(departure.scheduled_at), card.appointmentAt)}분`;
}

// 제안을 보낼 알람 — 켜져 있고 아직 안 울린 가장 이른 알람 (서버가 그 알람이 속한 카드 전체를 같은 만큼 옮기고, 이미 울렸거나 꺼진 알람은 받지 않음). 없으면 undefined = 시각 제안 불가
export function proposalTarget(card: SharedCard, nowMs: number): SharedAlarmRow | undefined {
  return card.alarms.find((a) => a.is_enabled && at(a.scheduled_at).getTime() > nowMs);
}

export function toMemberAlarm(card: SharedCard, nowMs: number = Date.now()): MemberAlarm {
  const first = card.alarms[0];
  const target = proposalTarget(card, nowMs);
  // 강도 세 칸이 한 약속에서 같은 값이라 첫 알람의 배경음 칸으로 읽음 (features/alarm/map.ts와 같은 규칙)
  const level = levelOfSoundKey(first.sound_key) ?? levelOfIntensity(first.intensity) ?? 1;
  return {
    id: card.appointmentId,
    date: startOfDay(at(first.scheduled_at)),
    chain: card.alarms.map((a) => ({ at: at(a.scheduled_at), label: KIND_LABEL[a.alarm_type as AlarmKind] })),
    appointmentLabel: appointmentLabel(card.title, card.place, card.appointmentAt),
    levelName: LEVELS[level].name,
    note: noteOf(card),
    enabled: card.alarms.some((a) => a.is_enabled), // 카드 스위치 = 묶음 전체. 하나라도 켜져 있으면 켜짐
    firstAlarmId: target?.alarm_id, // 제안을 보낼 알람 id — 없으면 컨트롤을 숨김
    proposeAt: target ? at(target.scheduled_at) : undefined,
    originalAt: target?.original_scheduled_at ? at(target.original_scheduled_at) : null,
    proposal: null, // getSharedAlarms가 보낸 제안 상태를 붙임
  };
}

// 권한 꼬리표 (조회 · 친구, 설정 · 캡스톤팀) — 설정은 조회가 있어야 실제로 고칠 수 있어 조회가 없으면 뺌
export function shareTags(rows: readonly { source: string; viewAlarm: boolean; editAlarm: boolean }[]): string[] {
  const canView = rows.some((r) => r.viewAlarm);
  const tags = rows.flatMap((r) => [...(r.viewAlarm ? [`조회 · ${r.source}`] : []), ...(r.editAlarm && canView ? [`설정 · ${r.source}`] : [])]);
  return [...new Set(tags)];
}

// ---------------------------------------------------------------------------
// 친구 2장 — 아이디 검색 · 이름 검색 · 친구 링크 응답 (search_by_handle · search_related_by_name · my_friend_link · open_friend_link)
// ---------------------------------------------------------------------------

// 서버의 관계 값 → 앱 값 (REQUEST_SENT · REQUEST_RECEIVED가 앱의 SENT · RECEIVED)
export function relationFromServer(value: unknown): FriendRelation {
  switch (value) {
    case 'NONE':
      return 'NONE';
    case 'REQUEST_SENT':
      return 'SENT';
    case 'REQUEST_RECEIVED':
      return 'RECEIVED';
    case 'FRIEND':
      return 'FRIEND';
    default:
      throw new Error(`알 수 없는 관계 값: ${String(value)}`);
  }
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === 'object' ? (value as Json) : {});

// search_by_handle 응답 → 화면 값. 모르는 상태는 던짐 — 못 찾은 것으로 잘못 보이지 않게
export function handleSearchFromRpc(data: unknown): HandleSearch {
  const r = obj(data);
  switch (r.status) {
    case 'FOUND':
      return { status: 'FOUND', person: personFromProfile(r.profile as ProfileRow), relation: relationFromServer(r.relation) };
    case 'SELF':
      return { status: 'SELF', person: personFromProfile(r.profile as ProfileRow) };
    case 'NOT_FOUND':
      return { status: 'NOT_FOUND' };
    case 'LIMIT':
      return { status: 'LIMIT', retryAfterSeconds: Math.max(1, Math.ceil(Number(r.retry_after_seconds) || 1)) };
    default:
      throw new Error(`알 수 없는 검색 상태: ${String(r.status)}`);
  }
}

// open_friend_link 응답 → 화면 값
export function openedLinkFromRpc(data: unknown): OpenedLink {
  const r = obj(data);
  switch (r.status) {
    case 'OK':
      return { status: 'OK', person: personFromProfile(r.profile as ProfileRow), relation: relationFromServer(r.relation) };
    case 'SELF':
      return { status: 'SELF', person: personFromProfile(r.profile as ProfileRow) };
    case 'EXPIRED':
      return { status: 'EXPIRED' };
    default:
      throw new Error(`알 수 없는 링크 상태: ${String(r.status)}`);
  }
}

// my_friend_link 응답 → 화면 값
export function friendLinkFromRpc(data: unknown): FriendLink {
  const r = obj(data);
  if (typeof r.token !== 'string' || typeof r.expires_at !== 'string') throw new Error('친구 링크 응답이 이상해요');
  return { token: r.token, expiresAt: parseDbTime(r.expires_at) };
}

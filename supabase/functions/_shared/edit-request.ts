// appointment-edit 요청 읽기 (순수 · node --test) — 모양이 틀리면 VALIDATION_FAILED(400) + details.issues (read.ts)
// 앱 가짜 모드(mobile/src/features/alarm/api.ts)의 네 함수와 하나씩 맞음. 이름은 서버 규칙(snake_case · DB와 같은 값 이름)이고,
//   앱 AppointmentPatch(title · at · place · placeLat · placeLng · importance · repeatDays)는 4c(realEdit.ts)가 옮겨 담음: at → appointment_at, place · placeLat · placeLng → destination, repeatDays → repeatToRrule(…) = recurrence_rule
//
//   { action: 'UPDATE', appointment_id, scope?, patch: { title?, appointment_at?, destination?: { name, lat?, lng? }, importance?, recurrence_rule? (null = 반복 끔) }, confirmed?, expected_updated_at? }
//   { action: 'DELETE', appointment_id, scope? }
//   { action: 'RESTORE', appointment_id }     이미 지운 뒤의 되돌리기 (이번만 지운 회차만 — edit-run.ts)
//   { action: 'LEAVE', appointment_id }       공동 약속에서 나만 빠지기
//   scope: 'this' | 'following' (앱 EditScope와 같은 글자, 안 보내면 'this'). 반복이 아니면 둘 다 그 일정 하나
//   expected_updated_at: 화면에 보여 준 약속의 appointments.updated_at(DB가 준 글자 그대로). 그 뒤에 약속이 고쳐졌으면 저장하지 않고 CONFLICT (2-12). 안 보내면 서버가 읽고 쓰는 사이만 막음
//   confirmed: 확인 시트에서 "바꾸기"를 눌렀거나 되돌리기처럼 확인 없이 바로 저장 (앱 UpdateOptions.confirmed) — 아니면 늦춰지는 알람이 있을 때 저장하지 않고 needs_confirm으로 돌려줌
import { EDIT_SCOPES, type AppointmentPatch, type EditScope } from './edit.ts';
import { IMPORTANCES, readRecurrence } from './draft.ts';
import { parseIso, type Reader } from './read.ts';

export const EDIT_ACTIONS = ['UPDATE', 'DELETE', 'RESTORE', 'LEAVE'] as const;
export type EditAction = (typeof EDIT_ACTIONS)[number];

export type EditRequest =
  | { action: 'UPDATE'; appointmentId: string; scope: EditScope; patch: AppointmentPatch; confirmed: boolean; expectedUpdatedAt?: string }
  | { action: 'DELETE'; appointmentId: string; scope: EditScope }
  | { action: 'RESTORE'; appointmentId: string }
  | { action: 'LEAVE'; appointmentId: string };

// 장소는 이름이 있어야 함 — readPlace(draft.ts)는 공백 이름을 조용히 빼서 "고쳤다고 응답했는데 안 바뀜"이 되므로 제목처럼 min 1을 검, 좌표는 둘이 같이
function readDestination(parent: Reader): { name: string; lat?: number; lng?: number } | undefined {
  const r = parent.object('destination');
  if (!r) return undefined;
  const name = r.string('name', { min: 1, max: 200, required: true });
  const lat = r.number('lat', { min: -90, max: 90 });
  const lng = r.number('lng', { min: -180, max: 180 });
  if ((lat == null) !== (lng == null)) r.problemAt(lat == null ? 'lat' : 'lng', 'lat · lng는 같이 있어야 해요');
  return name ? { name, ...(lat != null && lng != null ? { lat, lng } : {}) } : undefined;
}

// 글자 그대로 둠 — Date로 바꾸면 마이크로초가 잘림
function readVersion(r: Reader): string | undefined {
  const value = r.string('expected_updated_at', { max: 40 });
  if (value !== undefined && !parseIso(value)) r.problemAt('expected_updated_at', '시각은 오프셋이 있는 ISO 8601이어야 해요 (예: 2026-10-20T10:00:00+09:00)');
  return value;
}

function readPatch(r: Reader): AppointmentPatch {
  const p = r.object('patch', { required: true });
  if (!p) return {};
  const title = p.string('title', { min: 1, max: 100 });
  const at = p.date('appointment_at');
  const destination = readDestination(p);
  const importance = p.oneOf('importance', IMPORTANCES);
  const recurrenceRule = readRecurrence(p);
  return {
    ...(title !== undefined ? { title } : {}),
    ...(at ? { at } : {}),
    ...(destination ? { destination } : {}),
    ...(importance ? { importance } : {}),
    ...(recurrenceRule !== undefined ? { recurrenceRule } : {}),
  };
}

export function readEditRequest(r: Reader): EditRequest {
  const action = r.oneOf('action', EDIT_ACTIONS, { required: true });
  const appointmentId = r.uuid('appointment_id', { required: true });
  const scope = r.oneOf('scope', EDIT_SCOPES) ?? 'this';
  // 이 함수는 읽기만 하고, 필수 값이 없으면 부르는 쪽(r.finish())에서 던짐. 아래 id는 그때 안 쓰이는 자리표시
  const id = appointmentId ?? '';
  switch (action) {
    case 'UPDATE': {
      const patch = readPatch(r);
      const confirmed = r.bool('confirmed') ?? false;
      const expectedUpdatedAt = readVersion(r);
      return { action, appointmentId: id, scope, patch, confirmed, ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}) };
    }
    case 'DELETE':
      return { action, appointmentId: id, scope };
    case 'RESTORE':
      return { action, appointmentId: id };
    case 'LEAVE':
      return { action, appointmentId: id };
    default:
      return { action: 'LEAVE', appointmentId: id }; // action이 틀렸거나 없음 — 문제는 이미 기록됨
  }
}

// appointment-edit의 쓰기 — 바꿀 것을 모아 두었다가 DB 함수 appointment_edit_apply 한 번으로 씀 (완결점 2-11)
//   함수 안이 한 트랜잭션이라 어디서 실패해도 아무것도 안 바뀜. 함수 모양 · 오류는 마이그레이션 20261129230000_appointment_edit_apply.sql (동시 수정 보호 2-12는 20261130121000_appointment_edit_version.sql)
//   쓰기 전에 "쓴 뒤 모습"을 알아야 하는 계산(7.1.3 기상 재판정)은 add()가 돌려주는 planned를 씀
//   쓴 뒤 응답 · 폰 예약에 쓸 알람 행은 함수가 돌려준 값(DB 기본값 · 시각 모양 그대로)으로 만듦 — result()
import type { AlarmDiff, AlarmWrite } from './commit-core.ts';
import { dbFail } from './db.ts';
import { HttpError } from './errors.ts';
import type { AlarmRow } from './plan-core.ts';
import type { Db } from './supabase.ts';

export type EditAction = 'UPDATE' | 'DELETE' | 'RESTORE' | 'LEAVE';

// 읽을 때의 알람 — 쓸 때 DB 값이 이것과 다르면 함수가 EDIT_CONFLICT (2-12)
export type AlarmExpect = Pick<AlarmRow, 'is_enabled' | 'scheduled_at'>;

// p_participants의 한 항목 — 한 사람의 참여 칸과 알람
export type ParticipantWrite = {
  user_id: string;
  participant_id: string;
  fields: Record<string, unknown> | null;
  alarm_updates: (AlarmDiff['update'][number] & { expect?: AlarmExpect })[];
  alarm_inserts: (AlarmWrite & { alarm_id: string })[];
  alarm_removes: string[];
};

// 함수 인자 그대로 (p_participants는 EditBatch가 채움)
export type EditHead = {
  action: EditAction;
  appointmentId: string;
  expect?: { updated_at: string }; // 읽은 약속 행의 판 — 그사이 고쳐졌으면 CONFLICT (고치기, 2-12)
  deleteIds?: readonly string[];
  clearRule?: boolean;
  patch?: Record<string, unknown>;
  clearAttempts?: { all: true } | { after: string };
};

export type PlannedWrite = {
  planned: AlarmRow[]; // 이 항목까지 쓴 뒤의 알람 (계산용 — DB 기본값 칸은 흉내)
  result: () => AlarmRow[]; // 쓴 뒤의 알람 (apply()가 끝난 다음에만)
};

// 새 알람 행에 DB가 채우는 값 (init_schema · alarm_roll) — 계산용 모습에만 씀
const INSERT_DEFAULTS = { snooze_limit: 3, recurrence_rule: null, original_scheduled_at: null, original_time_source: null };

const touchedIds = (write: ParticipantWrite) => new Set([...write.alarm_updates.map((u) => u.alarm_id), ...write.alarm_removes]);

export class EditBatch {
  private entries: { write: ParticipantWrite; existing: readonly AlarmRow[] }[] = [];
  private written: AlarmRow[][] | undefined;
  private newId: () => string;

  constructor(newId: () => string = () => crypto.randomUUID()) {
    this.newId = newId;
  }

  // 한 참여자의 참여 칸 · 알람 변경을 담음. 순서가 그대로 쓰는 순서 (같은 참여를 두 번 담으면 뒤 항목의 existing은 앞 항목의 planned)
  //   planned의 순서 = 고친 것 → 만든 것 → 손대지 않은 것
  add(args: { userId: string; participantId: string; fields?: Record<string, unknown>; diff?: AlarmDiff; existing: readonly AlarmRow[] }): PlannedWrite {
    const diff = args.diff ?? { insert: [], update: [], remove: [] };
    const byId = new Map(args.existing.map((a) => [a.alarm_id, a]));
    // 이 호출에서 처음 고치는 알람에만 읽을 때의 켜짐 · 시각을 실음 — 앞 항목이 고치거나 만든 알람의 existing은 DB에서 읽은 값이 아니라 계산한 모습
    const written = new Set(this.entries.flatMap((e) => [...e.write.alarm_updates, ...e.write.alarm_inserts].map((w) => w.alarm_id)));
    const write: ParticipantWrite = {
      user_id: args.userId,
      participant_id: args.participantId,
      fields: args.fields ?? null,
      alarm_updates: diff.update.map((u) => {
        const old = byId.get(u.alarm_id);
        return old && !written.has(u.alarm_id) ? { ...u, expect: { is_enabled: old.is_enabled, scheduled_at: old.scheduled_at } } : u;
      }),
      alarm_inserts: diff.insert.map((w) => ({ ...w, alarm_id: this.newId() })),
      alarm_removes: diff.remove,
    };
    const index = this.entries.length;
    this.entries.push({ write, existing: args.existing });
    const touched = touchedIds(write);
    const planned: AlarmRow[] = [
      ...write.alarm_updates.map((u) => ({ ...byId.get(u.alarm_id)!, ...u.patch }) as AlarmRow),
      ...write.alarm_inserts.map((w) => ({ ...INSERT_DEFAULTS, ...w, user_id: args.userId, participant_id: args.participantId }) as AlarmRow),
      ...args.existing.filter((a) => !touched.has(a.alarm_id)),
    ];
    return { planned, result: () => this.resultOf(index) };
  }

  // 쓰기 — 한 번만 부름. 'GONE' = 지우기 · 빠지기인데 대상 약속이 그사이 없어짐 (아무것도 안 씀)
  async apply(service: Db, userId: string, head: EditHead): Promise<'OK' | 'GONE'> {
    const { data, error } = await service.rpc('appointment_edit_apply', {
      p_user_id: userId,
      p_action: head.action,
      p_appointment_id: head.appointmentId,
      p_expect: head.expect ?? null,
      p_delete_ids: [...(head.deleteIds ?? [])],
      p_participants: this.entries.map((e) => e.write),
      p_clear_rule: head.clearRule ?? false,
      p_patch: head.patch ?? null,
      p_clear_attempts: head.clearAttempts ?? null,
    });
    if (error) applyFail(error);
    const out = data as { status: 'OK' | 'GONE'; alarms: AlarmRow[][] };
    if (out.status === 'OK') this.written = out.alarms;
    return out.status;
  }

  // index번째 항목까지 쓴 뒤의 알람: 그 항목이 고친 것 · 만든 것(함수가 돌려준 행) → 손대지 않은 것(앞 항목이 썼으면 그 값)
  private resultOf(index: number): AlarmRow[] {
    if (!this.written) throw new Error('EditBatch: apply()가 끝나기 전에는 결과가 없음');
    const latest = new Map<string, AlarmRow>();
    for (const rows of this.written.slice(0, index)) for (const row of rows) latest.set(row.alarm_id, row);
    const { write, existing } = this.entries[index];
    const touched = touchedIds(write);
    return [...this.written[index], ...existing.filter((a) => !touched.has(a.alarm_id)).map((a) => latest.get(a.alarm_id) ?? a)];
  }
}

// 읽은 뒤 다른 곳에서 바뀜 (약속 · 알람 · 참여자) — 앱은 새로 읽고 다시 하게 안내
export const editConflict = () => new HttpError('CONFLICT', '다른 곳에서 먼저 바뀌었어요. 새로 불러온 뒤 다시 해 주세요');

// 함수 오류 → 서버 함수 오류. 그 밖의 DB 오류(제약 위반 · 권한)는 다른 쓰기와 같은 규칙(db.ts)
function applyFail(error: { message: string; code?: string }): never {
  if (error.code === 'P0001' && error.message.includes('EDIT_CONFLICT')) throw editConflict();
  if (error.code === 'P0001' && error.message.includes('EDIT_FORBIDDEN')) throw new HttpError('FORBIDDEN', '이 약속은 지울 수 없어요');
  if (error.code === 'P0002') throw new HttpError('NOT_FOUND', '일정을 찾을 수 없어요');
  dbFail('appointment_edit_apply', error);
}

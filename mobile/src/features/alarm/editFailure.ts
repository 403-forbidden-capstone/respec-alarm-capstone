// 일정 저장 · 되돌리기가 409(CONFLICT) 또는 "서버가 저장했는지 모르는" 실패(시간 초과 · NETWORK · INTERNAL)로 끝났을 때 — 순수 판별 + 화면 복구
//   realEdit.ts(폰 맞추기)와 useScheduleEdit.ts(다시 읽기 · 문구)가 같이 씀
import { EdgeError } from '@/lib/edge';

export const CONFLICT_NOTICE = '다른 곳에서 먼저 바뀌어서 새로 불러왔어요. 확인하고 다시 저장해 주세요';
export const CHECKING_NOTICE = '저장됐는지 확인 중이에요';

// conflict = 읽은 뒤 약속이 바뀌어 서버가 저장하지 않음, unknown = 서버가 저장했을 수도 아닐 수도 있음, null = 확실한 거절 · 그 밖
export type EditFailureKind = 'conflict' | 'unknown' | null;

export function editFailureKind(e: unknown): EditFailureKind {
  if (!(e instanceof EdgeError)) return null;
  if (e.code === 'CONFLICT') return 'conflict';
  return e.code === 'TIMEOUT' || e.code === 'NETWORK' || e.code === 'INTERNAL' ? 'unknown' : null;
}

// 두 갈래는 상세를 다시 읽고 문구를 띄움 (다시 읽기가 실패해도 던지지 않음). null이면 아무것도 안 함 — 부르는 쪽이 원래 오류 문구를 보임
export async function recoverFromEditFailure(e: unknown, deps: { reload: () => Promise<unknown>; toast: (text: string) => void }): Promise<EditFailureKind> {
  const kind = editFailureKind(e);
  if (!kind) return null;
  deps.toast(kind === 'conflict' ? CONFLICT_NOTICE : CHECKING_NOTICE);
  try {
    await deps.reload();
  } catch {
    // 못 읽으면 화면은 옛 값 그대로 — 사용자가 다시 열면 읽음
  }
  return kind;
}

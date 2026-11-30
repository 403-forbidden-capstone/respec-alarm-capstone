// 방금 읽은 알람 설정(H03)의 저장된 값 — 값을 바꿀 때마다 부르는 미리 보기(alarm-suggest)가 저장된 값을 다시 읽지 않게 (실데이터)
// 읽을 때 넣고, 이 일정을 바꾸는 쓰기(켜기 · 끄기 · 강도 · 저장)가 끝나면 지움. 메모리에만 둠
import type { AppointmentDetail } from './types';

const cache = new Map<string, AppointmentDetail>();
// 같은 때 읽은 약속 행의 updated_at(DB가 준 글자 그대로) — 일정 고치기 요청의 expected_updated_at(서버 409 보호). 상세와 같이 지워짐:
//   수정 응답에는 새 updated_at이 없어, 저장이 끝난 뒤에는 화면을 다시 읽어야 새 판을 앎 (그전에 옛 판으로 또 보내면 자기 저장과 부딪힘)
const versions = new Map<string, string>();

export const rememberDetail = (detail: AppointmentDetail) => void cache.set(detail.id, detail);
export const recallDetail = (id: string) => cache.get(id);
export const rememberVersion = (id: string, updatedAt: string) => void versions.set(id, updatedAt);
export const recallVersion = (id: string) => versions.get(id);
export const forgetDetail = (id: string) => {
  cache.delete(id);
  versions.delete(id);
};
export const forgetAllDetails = () => {
  cache.clear();
  versions.clear();
};

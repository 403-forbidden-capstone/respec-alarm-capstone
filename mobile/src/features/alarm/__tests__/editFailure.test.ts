import { describe, expect, it, jest } from '@jest/globals';

import { EdgeError } from '@/lib/edge';
import { UserError } from '@/lib/errors';

import { CHECKING_NOTICE, CONFLICT_NOTICE, recoverFromEditFailure } from '../editFailure';

// 일정 저장이 409(CONFLICT) 또는 결과를 모르는 실패(시간 초과 · NETWORK · INTERNAL)로 끝났을 때 화면이 할 일 — 다시 읽고 문구를 정함

const setup = (reload: () => Promise<unknown> = async () => {}) => ({
  toast: jest.fn<(text: string) => void>(),
  reload: jest.fn(reload),
});
const edge = (code: ConstructorParameters<typeof EdgeError>[0]) => new EdgeError(code);

describe('recoverFromEditFailure', () => {
  it('CONFLICT: 상세를 다시 읽고 "먼저 바뀌었다" 안내, conflict(부르는 쪽이 시트를 닫음)', async () => {
    const { toast, reload } = setup();
    expect(await recoverFromEditFailure(edge('CONFLICT'), { reload, toast })).toBe('conflict');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(CONFLICT_NOTICE);
    expect(CONFLICT_NOTICE).toBe('다른 곳에서 먼저 바뀌어서 새로 불러왔어요. 확인하고 다시 저장해 주세요');
  });

  it.each(['TIMEOUT', 'NETWORK', 'INTERNAL'] as const)('%s: 저장됐는지 확인 중이라고 알리고 다시 읽음', async (code) => {
    const { toast, reload } = setup();
    expect(await recoverFromEditFailure(edge(code), { reload, toast })).toBe('unknown');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(CHECKING_NOTICE);
    expect(CHECKING_NOTICE).toBe('저장됐는지 확인 중이에요');
  });

  it('다시 읽기가 실패해도 던지지 않음', async () => {
    const { toast, reload } = setup(async () => {
      throw new Error('offline');
    });
    await expect(recoverFromEditFailure(edge('CONFLICT'), { reload, toast })).resolves.toBe('conflict');
  });

  it('확실한 거절 · 모르는 오류는 손대지 않음 (null → 부르는 쪽이 원래 문구로 토스트)', async () => {
    const { toast, reload } = setup();
    for (const e of [edge('VALIDATION_FAILED'), edge('NOT_FOUND'), new UserError('일정 이름을 입력해 주세요'), new Error('x')]) {
      expect(await recoverFromEditFailure(e, { reload, toast })).toBeNull();
    }
    expect(reload).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});

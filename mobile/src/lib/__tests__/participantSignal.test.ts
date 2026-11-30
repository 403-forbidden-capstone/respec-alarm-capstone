import { describe, expect, it, jest } from '@jest/globals';

import { notifyParticipantChanged, onParticipantChanged } from '../participantSignal';

describe('참여 기록 바뀜 신호', () => {
  it('구독한 모두에게 보내고, 구독 해제 뒤에는 안 보냄', () => {
    const a = jest.fn();
    const b = jest.fn();
    const offA = onParticipantChanged(a);
    const offB = onParticipantChanged(b);
    notifyParticipantChanged();
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 1]);
    offA();
    notifyParticipantChanged();
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 2]);
    offB();
  });

  it('받는 쪽이 던져도 보내는 쪽은 멈추지 않고 나머지에게도 감', () => {
    const bad = jest.fn(() => {
      throw new Error('x');
    });
    const good = jest.fn();
    const offs = [onParticipantChanged(bad), onParticipantChanged(good)];
    expect(() => notifyParticipantChanged()).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
    offs.forEach((off) => off());
  });
});

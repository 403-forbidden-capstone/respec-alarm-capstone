// 백그라운드 브리핑 갱신(#515) 기기 키 — 발급 · 유지 · 만료 임박 재발급 · 다른 계정 로그인 · 로그아웃 · 계정 삭제 · 예전 APK
import { describe, expect, it, jest } from '@jest/globals';
import type { BriefingDeviceInfo, BriefingDeviceKey } from '@capstone/alarm-core';

import {
  DEVICE_RENEW_BEFORE_MS,
  ensureBriefingDevice,
  forgetBriefingDevice,
  prepareDeviceCalls,
  syncDeviceRoutes,
  type BriefingDeviceDeps,
  type DeviceRouteDeps,
} from '../briefingDevice';

jest.mock('@capstone/alarm-core', () => ({}));
jest.mock('../../edge', () => ({ callEdge: jest.fn() }));
jest.mock('../../supabase', () => ({ supabaseUrl: '', supabasePublicKey: '' }));

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function deps(stored: BriefingDeviceKey | null = null, over: Partial<BriefingDeviceDeps> = {}) {
  let key = stored;
  const issued: string[] = [];
  const revoked: string[] = [];
  const d: BriefingDeviceDeps = {
    supported: true,
    url: 'https://proj.supabase.co/',
    apikey: 'sb_publishable_x',
    get: async (): Promise<BriefingDeviceInfo | null> => (key ? { userId: key.userId, deviceId: key.deviceId, expiresAt: key.expiresAt } : null),
    set: async (v) => {
      key = v;
    },
    clear: async () => {
      key = null;
    },
    issue: async (deviceId) => {
      issued.push(deviceId);
      return { token: `bdk_${'x'.repeat(43)}`, expires_at: new Date(NOW + 30 * DAY).toISOString() };
    },
    revoke: async (deviceId) => void revoked.push(deviceId),
    newId: () => 'new-device',
    ...over,
  };
  return { d, issued, revoked, key: () => key };
}
const saved = (userId: string, expiresAt: number): BriefingDeviceKey => ({ url: 'u', apikey: 'k', token: 'bdk_old', userId, deviceId: 'old-device', expiresAt });

describe('ensureBriefingDevice', () => {
  it('키가 없으면 받아서 네이티브에 넘김 — 함수 주소 · 공개 키 · 사용자 · 만료', async () => {
    const t = deps();
    expect(await ensureBriefingDevice('u1', NOW, t.d)).toBe('ISSUED');
    expect(t.issued).toEqual(['new-device']);
    expect(t.key()).toEqual({
      url: 'https://proj.supabase.co/functions/v1/alarm-briefing-device',
      apikey: 'sb_publishable_x',
      token: `bdk_${'x'.repeat(43)}`,
      userId: 'u1',
      deviceId: 'new-device',
      expiresAt: NOW + 30 * DAY,
    });
  });

  it('같은 계정 키가 넉넉히 남았으면 서버를 안 부름 · 만료 7일 전이면 같은 기기 id로 다시 받음', async () => {
    const kept = deps(saved('u1', NOW + DEVICE_RENEW_BEFORE_MS + DAY));
    expect(await ensureBriefingDevice('u1', NOW, kept.d)).toBe('KEPT');
    expect(kept.issued).toEqual([]);
    const soon = deps(saved('u1', NOW + DEVICE_RENEW_BEFORE_MS - 1));
    expect(await ensureBriefingDevice('u1', NOW, soon.d)).toBe('ISSUED');
    expect(soon.issued).toEqual(['old-device']);
  });

  it('다른 계정 키가 남아 있으면 지우고 새 기기 id로 이 계정 키를 받음', async () => {
    const t = deps(saved('someone-else', NOW + 20 * DAY));
    const clear = jest.fn(t.d.clear);
    expect(await ensureBriefingDevice('u1', NOW, { ...t.d, clear })).toBe('ISSUED');
    expect(clear).toHaveBeenCalledTimes(1);
    expect(t.issued).toEqual(['new-device']);
    expect(t.key()?.userId).toBe('u1');
  });

  it('계정 전환 직후 앞 계정 발급이 아직 돌면 그 결과를 받지 않고, 끝난 뒤 새 계정 키를 받음 · 같은 계정은 한 번만', async () => {
    const t = deps();
    const [a1, a2, b] = await Promise.all([ensureBriefingDevice('u1', NOW, t.d), ensureBriefingDevice('u1', NOW, t.d), ensureBriefingDevice('u2', NOW, t.d)]);
    expect([a1, a2, b]).toEqual(['ISSUED', 'ISSUED', 'ISSUED']);
    expect(t.issued).toEqual(['new-device', 'new-device']); // u1 한 번 + u2 한 번
    expect(t.key()?.userId).toBe('u2');
  });

  it('예전 APK · 서버 주소 없음이면 아무것도 안 함 · 발급이 실패하면 던지고 저장된 키는 그대로', async () => {
    const old = deps(null, { supported: false });
    expect(await ensureBriefingDevice('u1', NOW, old.d)).toBe('SKIPPED');
    expect(await ensureBriefingDevice('u1', NOW, deps(null, { url: '' }).d)).toBe('SKIPPED');
    const fail = deps(saved('u1', NOW + DAY), { issue: async () => Promise.reject(new Error('NETWORK')) });
    await expect(ensureBriefingDevice('u1', NOW, fail.d)).rejects.toThrow('NETWORK');
    expect(fail.key()?.token).toBe('bdk_old');
  });
});

describe('syncDeviceRoutes (기기 길의 서버 전환 스위치)', () => {
  function routes(server: string[], over: Partial<DeviceRouteDeps> = {}) {
    const set = jest.fn(async (_: unknown) => {});
    const d: DeviceRouteDeps = {
      supported: true,
      serverBase: () => 'https://api.example.com',
      route: async (name) => ({ mode: server.includes(name) ? 'server' : 'edge', fromTable: true }),
      set,
      ...over,
    };
    return { d, set };
  }

  it('표가 server라고 한 함수만 담아 폰에 넘김 — 계정 · 서버 주소와 함께', async () => {
    const t = routes(['alarm-events-device', 'alarm-commit']);
    expect(await syncDeviceRoutes('u1', t.d)).toBe('SAVED');
    expect(t.set).toHaveBeenCalledWith({ userId: 'u1', base: 'https://api.example.com', server: ['alarm-events-device'] });
  });

  it('전부 edge면 빈 목록을 넘김 (앞에 저장한 server가 남지 않게) · 서버 주소가 없는 빌드면 지움', async () => {
    const edge = routes([]);
    await syncDeviceRoutes('u1', edge.d);
    expect(edge.set).toHaveBeenCalledWith({ userId: 'u1', base: 'https://api.example.com', server: [] });
    const none = routes(['alarm-events-device'], { serverBase: () => null });
    await syncDeviceRoutes('u1', none.d);
    expect(none.set).toHaveBeenCalledWith(null);
  });

  it('표를 못 읽었으면 폰의 것을 지움 (옛 값으로 서버를 부르지 않음) · 예전 APK면 안 건드림', async () => {
    const unread = routes([], { route: async () => ({ mode: 'edge', fromTable: false }) });
    expect(await syncDeviceRoutes('u1', unread.d)).toBe('CLEARED');
    expect(unread.set).toHaveBeenCalledWith(null);
    const old = routes(['alarm-events-device'], { supported: false });
    expect(await syncDeviceRoutes('u1', old.d)).toBe('SKIPPED');
    expect(old.set).not.toHaveBeenCalled();
  });
});

describe('prepareDeviceCalls', () => {
  it('기기 키를 먼저, 길은 그다음 (키를 지우면 저장한 길도 지워지므로) — 키가 실패해도 길은 넘김', async () => {
    const order: string[] = [];
    const warn = jest.fn();
    await prepareDeviceCalls('u1', warn, {
      key: async () => {
        await Promise.resolve();
        order.push('key');
        throw new Error('NETWORK');
      },
      routes: async (userId) => {
        order.push(`routes:${userId}`);
      },
    });
    expect(order).toEqual(['key', 'routes:u1']);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('forgetBriefingDevice', () => {
  it('로그아웃: 서버 줄 폐기 + 폰 키 삭제 — 서버를 못 불러도 폰 키는 지움', async () => {
    const t = deps(saved('u1', NOW + DAY), { revoke: async () => Promise.reject(new Error('NETWORK')) });
    await forgetBriefingDevice({ revoke: true }, t.d);
    expect(t.key()).toBeNull();
    const ok = deps(saved('u1', NOW + DAY));
    await forgetBriefingDevice({ revoke: true }, ok.d);
    expect(ok.revoked).toEqual(['old-device']);
  });

  it('계정 삭제: 서버 줄은 계정과 같이 지워져서 폰 키만 지움', async () => {
    const t = deps(saved('u1', NOW + DAY));
    await forgetBriefingDevice({ revoke: false }, t.d);
    expect(t.revoked).toEqual([]);
    expect(t.key()).toBeNull();
  });
});

// 알람 코어 — 화면은 이 파일의 함수만 부름 (docs/alarm-core.md)
// 흐름: schedule(꾸러미) → AlarmManager → BroadcastReceiver → (기상 · 준비 · 출발) 포그라운드 서비스 + 잠금화면 위 화면 / (그 밖) 보통 알림(알림음 · 진동 한 번) + 원탭
// 울림 계획(볼륨 · 최대 시간 · 다시 울림 · 미루기 시간)은 plan.ts가 계산해서 넘기고, 네이티브는 받은 대로만 실행함
//
// 쓰는 곳에 따라 구현이 갈림 (화면은 모름):
//   Android + 모듈이 든 APK  → 네이티브 (isAvailable = true)
//   웹 · 그 밖의 플랫폼        → 메모리 대체: 예약 목록만 들고 울리지는 않음 (#98)
//   Android인데 모듈이 없는 옛 APK → 예약 · 울리기는 거절, 조회는 빈 값 ("예약된 줄 알았는데 안 울림" 방지)
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';

import { createMemoryBackend } from './memoryBackend';
import { createNativeBackend, type NativeAlarmCore } from './nativeBackend';
import { buildRingPlan, toNativePayload, validateRingPackage } from './plan';
import type {
  AlarmBackend,
  AlarmEvent,
  BriefingDeviceInfo,
  BriefingDeviceKey,
  DeviceRoutes,
  RingingAlarm,
  RingPackage,
  ScheduleOutcome,
  ScheduledAlarm,
  ScheduleStatus,
  UsageSpan,
  VoiceBriefingSave,
  VoiceTestInfo,
  VoiceTestSetup,
  VoiceTestStatus,
} from './types';

export * from './types';
export {
  buildRingPlan,
  canSnooze,
  DEFAULT_SNOOZE_LIMIT,
  DEFAULT_SOUND_KEY,
  isPastRing,
  isSnoozeLate,
  isSnoozeMinutesAllowed,
  MAX_RING_MILLIS,
  MIN_VOLUME_PERCENT,
  ringStartTimes,
  SNOOZE_LATE_CHIP,
  SNOOZE_MILLIS,
  SNOOZE_MINUTES_OPTIONS,
  snoozeCountLabel,
  snoozeButtonLabel,
  snoozeLateLine,
  snoozeLateMinutes,
  snoozeLimitNotice,
  snoozeRingAt,
  soundKeyOf,
  vibrationOf,
  wakeNowBanner,
  unansweredSpanMillis,
  volumePercentFor,
} from './plan';
export { toUseSpans, type UseSpanMinutes } from './usage';
export { makeUuid } from './uuid';
export { RATING_WINDOW, TOO_LOUD_ADJUST, TOO_LOUD_COUNT, volumeAdjustFromRatings } from './volumeAdjust';

const MISSING_MODULE_MESSAGE = '이 APK에는 알람 모듈이 없음. 개발 빌드를 다시 설치해 주세요.';

const nativeModule =
  Platform.OS === 'android' ? requireOptionalNativeModule<NativeAlarmCore>('AlarmCore') : null;

/** 이 기기에서 네이티브 알람을 쓸 수 있는지 (Android + 모듈이 들어간 APK). 웹은 false */
export const isAvailable = nativeModule != null;
/** 이 APK가 백그라운드 브리핑 갱신(#515)을 할 수 있는지 — 기기 키 함수가 든 네이티브 모듈. 예전 APK면 false (앱을 열 때만 받음) */
export const canRefreshBriefingInBackground = nativeModule?.setBriefingDevice != null;
/** 이 APK의 기기 길이 서버 전환 스위치를 따를 수 있는지. 예전 APK면 false (네이티브는 늘 Edge) */
export const canRouteDeviceCalls = nativeModule?.setDeviceRoutes != null;

function chooseBackend(): AlarmBackend {
  if (nativeModule) return createNativeBackend(nativeModule);
  const memory = createMemoryBackend();
  if (Platform.OS !== 'android') return memory;
  const reject = () => Promise.reject(new Error(MISSING_MODULE_MESSAGE));
  return { ...memory, schedule: reject, ringNow: reject };
}

const backend = chooseBackend();

/**
 * 예약: 꾸러미의 atMillis에 울리게 폰에 걸음. 같은 alarmId면 덮어씀.
 * 시각이 이미 지났으면 던지지 않고 'skipped_past'를 돌려줌 (그 알람만 건너뜀, 8장 8.2.1 · 7장 7.1.4).
 * 꾸러미가 잘못됐거나 정확한 알람 권한이 없으면 reject.
 * 이미 울리는 중이거나 미뤄 둔(또는 다시 울림을 기다리는) 같은 알람은 건드리지 않음 — 서버와 맞추려고 다시 넘겨도 미루기가 풀리지 않게.
 * 이때 시각 · 강도가 이미 같으면 'scheduled', 다르면 새 꾸러미를 받지 않았다는 뜻으로 'deferred' (해제 뒤 다음 앱 맞추기에서 다시 넘김)
 */
export async function schedule(pkg: RingPackage): Promise<ScheduleStatus> {
  validateRingPackage(pkg);
  return backend.schedule(pkg, buildRingPlan(pkg));
}

/** 여러 개 예약 — 하나가 실패해도 나머지는 계속하고, 알람마다 결과를 돌려줌 (앱을 켤 때 서버와 맞추는 용도) */
export async function scheduleAll(pkgs: readonly RingPackage[]): Promise<ScheduleOutcome[]> {
  const outcomes: ScheduleOutcome[] = [];
  for (const pkg of pkgs) {
    try {
      outcomes.push({ alarmId: pkg.alarmId, status: await schedule(pkg) });
    } catch (error) {
      outcomes.push({
        alarmId: pkg?.alarmId ?? '',
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return outcomes;
}

/** 취소: 그 알람의 예약(미루기 · 다시 울림 포함)을 지우고, 그 알람이 울리는 중이면 멈춤. 없는 id는 아무 일 없음 */
export async function cancel(alarmId: string): Promise<void> {
  await backend.cancel(alarmId);
}

/** 전체 취소: 모든 예약을 지우고 울리는 중이면 멈춤 (로그아웃 정리에 씀) */
export async function cancelAll(): Promise<void> {
  await backend.cancelAll();
}

/** 폰에 걸린 예약 목록 (다음 울릴 시각 순) — 서버 alarms와 id · atMillis · intensity · soundKey · vibration으로 맞춰 봄 */
export async function list(): Promise<ScheduledAlarm[]> {
  return backend.list();
}

/** 끄기: 지금 울리는 알람을 해제 처리함(해제 기록이 남음). 울리는 게 없으면 아무 일 없음 */
export async function stop(): Promise<void> {
  await backend.stop();
}

/** 지금 울리는 알람 (앱 H07이 그림). 울리는 게 없으면 null. 해제하면 알람이 지워지므로 처음 읽은 값을 화면이 들고 있을 것 */
export async function getRinging(): Promise<RingingAlarm | null> {
  return backend.getRinging();
}

/** 지금 울리는 알람을 minutes분 미룸 (SNOOZED 기록). 한도(3번) · 허용 분(5 · 10 · 15)을 넘었거나 울리는 게 없으면 false — 코어가 검사함 */
export async function snooze(minutes: number): Promise<boolean> {
  return backend.snooze(minutes);
}

/** 앱이 H07(/ring)을 띄웠다고 알림 — 네이티브 길잡이 화면이 닫힘. 안 알리면 몇 초 뒤 네이티브 대체 화면이 뜸 (docs/alarm-core.md) */
export function ackRingScreen(): void {
  backend.ackRingScreen();
}

/**
 * 알람이 끝나(해제 · 미루기) H07의 잠금화면 위 설정을 되돌림. 해제는 true — 잠금 해제를 요청해 기상 확인(H08)이 이어서 보이게 함.
 * 미루기는 false — 설정만 되돌리고 앱을 뒤로 보냄 (잠금화면으로 돌아감)
 */
export async function releaseRingOverLock(dismissKeyguard: boolean): Promise<void> {
  await backend.releaseRingOverLock(dismissKeyguard);
}

/** 테스트: 예약 없이 지금 바로 울림. 같은 id가 있으면 덮어씀 */
export async function ringNow(pkg: RingPackage): Promise<void> {
  validateRingPackage(pkg);
  return backend.ringNow(pkg, buildRingPlan(pkg));
}

/** 정확한 알람 권한. 꺼져 있으면 schedule이 reject됨 */
export async function canScheduleExactAlarms(): Promise<boolean> {
  return backend.canScheduleExactAlarms();
}

/** 잠금화면 위 알람 화면(전체 화면 알림) 권한 */
export async function canUseFullScreenIntent(): Promise<boolean> {
  return backend.canUseFullScreenIntent();
}

/** 사용 정보 접근 권한(설정에서 켬)을 받았는지 — 기상 자동 확인에 필요 (#35) */
export async function hasUsageAccess(): Promise<boolean> {
  return backend.hasUsageAccess();
}

/** 사용 정보 접근 설정 화면을 엶. 돌아오면 hasUsageAccess()로 다시 확인 */
export async function openUsageAccessSettings(): Promise<void> {
  await backend.openUsageAccessSettings();
}

/**
 * 화면이 켜져 있고 잠금이 풀려 있던 구간(epoch ms)을 시각순으로 돌려줌. 권한이 없으면 reject.
 * 기상 판정 쪽 UseSpan으로는 toUseSpans(spans, 해제 시각)으로 바꿈
 */
export async function getUsageSpans(fromMillis: number, toMillis: number): Promise<UsageSpan[]> {
  return backend.getUsageSpans(fromMillis, toMillis);
}

/** 폰에 쌓인 울림 기록 중 아직 서버에 안 올린 것 (오래된 순) */
export async function getPendingEvents(): Promise<AlarmEvent[]> {
  return backend.getPendingEvents();
}

/** 서버에 올린 기록을 폰에서 지움. 올리는 데 성공한 clientEventId만 넘길 것 */
export async function markEventsUploaded(clientEventIds: string[]): Promise<void> {
  if (clientEventIds.length === 0) return;
  await backend.markEventsUploaded(clientEventIds);
}

/** 기상이 확정되면 부름 — 폰이 띄운 "지금 일어나셨나요?" 알림을 거둠. 실패는 호출하는 쪽에서 삼킴 */
export async function dismissWakePrompt(alarmId: string): Promise<void> {
  await backend.dismissWakePrompt(alarmId);
}

/** 해제로 보는 시각부터 10분 뒤 판정을 폰에 검 (미루기 취소 = 해제, G13). 못 걸어도(예전 APK) 호출하는 쪽이 삼킴 */
export async function scheduleWakeJudge(alarmId: string, dismissedAtMillis: number): Promise<void> {
  await backend.scheduleWakeJudge(alarmId, dismissedAtMillis);
}

/** 앱이 켜져 있는 동안 새 기록이 생기면 알림 (꺼져 있을 때 쌓인 것은 getPendingEvents로 읽음) */
export function addAlarmEventListener(listener: (event: AlarmEvent) => void): { remove(): void } {
  return backend.addEventListener(listener);
}

/** AI 음성 브리핑 저장 (lib/alarmSync/briefing.ts가 alarm-briefing 응답을 넘김) */
export async function saveVoiceBriefing(alarmId: string, value: VoiceBriefingSave): Promise<void> {
  await backend.saveVoiceBriefing(alarmId, value);
}

export async function getVoiceBriefingHashes(alarmId: string): Promise<string[]> {
  return backend.getVoiceBriefingHashes(alarmId);
}

export async function clearVoiceBriefing(alarmId: string): Promise<void> {
  await backend.clearVoiceBriefing(alarmId);
}

/** 백그라운드 브리핑 갱신(#515)용 기기 키 — 네이티브 Keystore 저장소에 (lib/alarmSync/briefingDevice.ts) */
export async function setBriefingDevice(value: BriefingDeviceKey): Promise<void> {
  await backend.setBriefingDevice(value);
}

/** 저장된 기기 키 정보(키 원문 빼고). 없으면 null */
export async function getBriefingDevice(): Promise<BriefingDeviceInfo | null> {
  return backend.getBriefingDevice();
}

export async function clearBriefingDevice(): Promise<void> {
  await backend.clearBriefingDevice();
}

/** 기기 길의 서버 전환 스위치 저장 (null = 지움 — 네이티브는 Edge로) */
export async function setDeviceRoutes(value: DeviceRoutes | null): Promise<void> {
  await backend.setDeviceRoutes(value);
}

// --- 개발 화면(dev/alarm-test) AI 음성 시험 — 네이티브만 (웹 · 메모리 대체는 소리가 없어 지원 안 함) ---
const VOICE_TEST_MISSING = '이 APK에는 AI 음성 시험 기능이 없음. 새 개발용 APK를 설치해 주세요.';

/**
 * 시험 알람(id 앞머리 de70a1a0-)에 샘플 브리핑을 쓰고 ringNow와 같은 실제 알람 경로로 바로 울림.
 * snoozeCount = 미룬 뒤 상태 재현(단계 2 · 3). 네트워크 · Gemini 호출 없음
 */
export async function ringVoiceTest(pkg: RingPackage, snoozeCount: number, voice: VoiceTestSetup): Promise<VoiceTestInfo> {
  validateRingPackage(pkg);
  if (!nativeModule?.ringVoiceTest) throw new Error(VOICE_TEST_MISSING);
  const payload = { ...JSON.parse(toNativePayload(pkg, buildRingPlan(pkg))), snoozeCount };
  return nativeModule.ringVoiceTest(JSON.stringify(payload), JSON.stringify(voice));
}

/** 시험 재생 상태. 기능이 없으면 null */
export async function voiceTestStatus(): Promise<VoiceTestStatus | null> {
  return nativeModule?.voiceTestStatus ? nativeModule.voiceTestStatus() : null;
}

/** 시험 알람만 즉시 정지 (알람음 · 진동 · 음성 · 다시 울림 · 출발 알림). 운영 알람은 안 건드림 */
export async function stopVoiceTest(alarmId?: string | null): Promise<void> {
  await nativeModule?.stopVoiceTest?.(alarmId ?? null);
}

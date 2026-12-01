import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type ScrollView } from 'react-native';

import {
  Button,
  Card,
  confirm,
  EmptyState,
  Loading,
  LoadError,
  Screen,
  SectionHeader,
  Text,
  toast,
  TopBar,
  TopBarIconButton,
} from '@/components/ui';
import { cancelSnooze, getAppointment, listAppointments, getAutoWake, getDaySchedule, getEarlyWake, getNextAlarm, getSnooze } from '@/features/alarm/api';
import { AutoWakeCard } from '@/features/alarm/components/AutoWakeCard';
import { dayProgressOf } from '@/features/alarm/progress';
import { EarlyWakeCard } from '@/features/alarm/components/EarlyWakeCard';
import { getGroupSummary, listGroups } from '@/features/social/api';
import { ProposalCards } from '@/features/social/components/ProposalCards';
import { ReceivedWakePingLine } from '@/features/social/components/ReceivedWakePingLine';
import { AppointmentAlarmCard } from '@/features/alarm/components/AppointmentAlarmCard';
import { NewAlarmSheet } from '@/features/alarm/components/NewAlarmSheet';
import { MorningCard } from '@/features/alarm/components/MorningCard';
import { TripCard } from '@/features/alarm/components/TripCard';
import { ScheduleList } from '@/features/alarm/components/ScheduleList';
import { TextLink } from '@/features/alarm/components/TextLink';
import { useAppointmentToggle } from '@/features/alarm/hooks/useAppointmentToggle';
import { loadWakeAndMorning } from '@/features/alarm/homeLoad';
import { useNow } from '@/features/alarm/hooks/useNow';
import { useParticipantReload } from '@/features/alarm/hooks/useParticipantReload';
import { useReloadOnActive } from '@/features/alarm/hooks/useReloadOnActive';
import { useStandaloneAlarmEdit } from '@/features/alarm/hooks/useStandaloneAlarmSave';
import { useWakeCardRefresh } from '@/features/alarm/hooks/useWakeCardRefresh';
import { morningCardVisible, tripCardOf } from '@/features/alarm/morning';
import { isEvening } from '@/features/alarm/schedule';
import { KIND_LABEL } from '@/features/alarm/types';
import { DetectionRows } from '@/features/location/DetectionRows';
import { bannerLines, bannerSummary, PermissionBanner, useFailedAlarmCount, usePermissions } from '@/features/permissions';
import { getPendingSuggestion } from '@/features/records/api';
import { RecordsSection, type Register } from '@/features/records/components/RecordsSection';
import { advanceRoutine, getEveningRoutine, getJournal, getTodayRoutine, listTodos, toggleTodo } from '@/features/routine/api';
import { RoutineCard } from '@/features/routine/components/RoutineCard';
import { TodoList } from '@/features/routine/components/TodoList';
import { SkyBackdrop } from '@/features/sky/components/SkyBackdrop';
import { useSky } from '@/features/sky/hooks/useSky';
import { dayPartOfPhase, skyGreeting, type DayPart } from '@/features/sky/sky';
import { groupWakeLine } from '@/features/social/wakeTexts';
import { now } from '@/lib/clock';
import { addDays, dayKey, formatDate, isSameDay, formatMinuteOfDay, formatRelative, formatTime, minuteOfDay, startOfDay } from '@/lib/format';
import { canUseRealData, isMock } from '@/lib/mode';
import { useAction } from '@/lib/useAction';
import { useLoad } from '@/lib/useLoad';
import { useAccent } from '@/lib/skyTone';
import { colors, radius, size } from '@/theme';

// 저녁(오후 6시부터 · 전날 밤)에는 내일 일정 · 내일 준비물, 낮에는 오늘 일정 · 오늘 루틴
// 제안 카드 · 그룹 기상 카드는 그룹 탭으로 옮겨 홈에서는 안 읽음 (D110)
async function loadHome() {
  const today = startOfDay(now());
  const evening = isEvening(now());
  const target = evening ? addDays(today, 1) : today;
  const [next, schedule, routine, todos, eveningRoutine, snooze, wakeAndMorning, early] = await Promise.all([
    getNextAlarm(),
    getDaySchedule(target),
    getTodayRoutine(),
    listTodos(target),
    evening ? getEveningRoutine() : Promise.resolve(null),
    getSnooze(),
    // 진행 중 기상 확인 → 아침 카드 순서 (읽으면서 확정을 쓰므로 아침 계획은 그 뒤에 — homeLoad)
    loadWakeAndMorning(evening),
    // [먼저 깼어요] 입구 — 기상 알람 60분 전부터 (11/9 결정표). 덧붙임 카드라 못 읽어도 홈은 그대로
    getEarlyWake().catch(() => null),
  ]);
  const { wake, morning } = wakeAndMorning;
  // 자동 판정으로 확정한 기상 — 확정 뒤 60분 안 [아니에요] 카드 (D61 1탭 정정). 위 getWakeInProgress가 읽으면서 확정하므로 그 뒤에 읽음. 덧붙임 카드라 못 읽어도 홈은 그대로
  const autoWake = await getAutoWake().catch(() => null);
  // 다음 알람이 그룹 약속이면 흐름 카드 아래 "같이 준비하는 사람" 줄 — 덧붙임 줄이라 못 읽어도 홈은 그대로
  const together = await loadTogether(next?.appointment.groupName ?? null, next != null && isSameDay(next.appointment.at, today)).catch(() => null);
  const attention = await loadAttention(today).catch(() => null);
  // 첫 일정 안내 — 다음 알람도 그날 일정도 없을 때만 알람 목록(알람 탭이 쓰는 읽기)으로 한 번 세어, 일정이 정말 하나도 없을 때만 true. 못 읽으면 false(잘못 띄우는 것보다 안 띄움)
  const noAppointments = next == null && schedule.length === 0 ? await listAppointments().then((list) => list.length === 0, () => false) : false;
  return { evening, target, next, schedule, routine, todos, eveningRoutine, snooze, wake, morning, early, autoWake, together, attention, noAppointments };
}

// 확인할 일 한 줄 (UX K4) — 한 번에 하나, 약속이 바뀜 > 알람 조정 제안 > 오늘 하루 기록 순
//   약속 변경은 서버에서 읽는 길이 아직 없어 가짜 데이터에서만 보임 (실데이터 연결 남음) — 알림(needsConfirm)을 누르면 같은 화면으로 열림
type Attention =
  | { kind: 'changed'; id: string; text: string }
  | { kind: 'suggestion'; id: string; text: string }
  | { kind: 'journal'; date: string; text: string }
  | { kind: 'first'; text: string }; // 온보딩을 끝냈는데 일정이 하나도 없을 때 — 확인할 일이 따로 없으면 이 줄

async function loadAttention(today: Date): Promise<Attention | null> {
  if (isMock()) {
    const a = await getAppointment('a1');
    if (a) return { kind: 'changed', id: a.id, text: `${a.groupName ?? '캡스톤팀'} 약속이 바뀌었어요` };
  }
  const suggestion = await getPendingSuggestion();
  if (suggestion) return { kind: 'suggestion', id: suggestion.id, text: '알람 조정 제안이 있어요' };
  const date = dayKey(today);
  if (await getJournal(date)) return { kind: 'journal', date, text: '오늘 하루 기록이 생겼어요' };
  return null;
}

const ATTENTION_ACTION = { changed: '알람 확인 ›', suggestion: '보기 ›', journal: '보기 ›', first: '만들기 ›' } as const;

function openAttention(a: Attention, newSchedule: () => void) {
  if (a.kind === 'first') newSchedule();
  else if (a.kind === 'changed') router.push({ pathname: '/alarm/changed', params: { id: a.id } });
  else if (a.kind === 'suggestion') router.push({ pathname: '/suggestion/[id]', params: { id: a.id } });
  else router.push({ pathname: '/journal/[date]', params: { date: a.date } });
}

// 인사말 바로 아래 유리 카드 한 줄 — 흐름 카드와 같은 계열
function AttentionRow({ attention, onNewSchedule }: { attention: Attention; onNewSchedule: () => void }) {
  const accent = useAccent();
  return (
    <Pressable
      onPress={() => openAttention(attention, onNewSchedule)}
      accessibilityRole="button"
      accessibilityLabel={`${attention.text}, ${ATTENTION_ACTION[attention.kind].replace(' ›', '')}`}
      style={({ pressed }) => [styles.attention, pressed && styles.pressed]}
    >
      <Text variant="bodyStrong" style={styles.attentionText} numberOfLines={1}>
        {attention.text}
      </Text>
      <Text variant="rowLabel" weight={700} style={{ color: accent }}>
        {ATTENTION_ACTION[attention.kind]}
      </Text>
    </Pressable>
  );
}

// 같이 준비하는 그룹 줄 — 멤버 이름 앞 글자(나 포함)와 오늘 기상 수. 일정에는 그룹 이름만 있어 이름으로 찾음
//   기상 수는 오늘 것이라, 다음 알람이 오늘 약속이 아니면(저녁의 내일 약속) 그룹 이름만 보임
async function loadTogether(groupName: string | null, today: boolean) {
  if (!groupName) return null;
  const group = (await listGroups(null)).find((g) => g.name === groupName);
  const summary = group ? await getGroupSummary(group.id, null) : null;
  if (!summary) return null;
  const line = today ? groupWakeLine(summary.wokeCount, summary.trip) : null;
  return { faces: summary.members.map((m) => m.person.initial), line: line ? `${summary.name} · ${line}` : summary.name };
}

// 인사말의 때 — 저녁 화면이면 저녁, 해 뜨기 전이면 새벽, 아니면 정오 앞뒤로 아침 · 오후. 문구는 날씨와 합쳐 features/sky의 skyGreeting이 만듦
function dayPart(t: Date, beforeSunrise: boolean): DayPart {
  if (isEvening(t)) return 'evening';
  if (beforeSunrise) return 'dawn';
  return minuteOfDay(t) < 12 * 60 ? 'morning' : 'afternoon';
}

// H01 홈 — 다음 알람(오늘 아침 흐름) · 오늘 일정 · 루틴 · 준비물 · 맨 아래 나의 기록(R02 이번 주 요약, "자세히"로 월간 · 주간 · 일간, D110)
export default function HomeScreen() {
  const { data, error, reload } = useLoad(loadHome);
  const { preview: previewParam } = useLocalSearchParams<{ preview?: string }>(); // 가짜 데이터 모드에서만: /?preview=first로 일정이 하나도 없는 첫 화면을 바로 봄 (시안 확인용)
  // 당겨서 새로고침 — 홈 내용 + 아래 기록 구역(보이는 월간 · 주간 · 일간)이 맡겨 둔 다시 읽기
  const recordsReload = useRef<(() => Promise<unknown>) | null>(null);
  const registerRecords = useCallback<Register>((r) => {
    recordsReload.current = r;
  }, []);
  const refresh = useCallback(() => Promise.all([reload(), recordsReload.current?.()]), [reload]);
  const current = useNow(); // 30초마다 다시 읽음 — "N분 뒤" · 인사말이 열 때 값에 멈춰 있지 않게
  const sky = useSky(); // 위쪽 하늘 배경 — 날씨 × 시간대
  const toggleAppointment = useAppointmentToggle(reload); // 다음 알람 카드 스위치
  const edit = useStandaloneAlarmEdit(reload); // 다음 알람이 기본 알람이면 카드를 눌러 고치기 · 삭제 (알람 탭과 같은 시트)
  const { run } = useAction(); // 루틴 단계 · 준비물 체크는 한 번에 하나씩, 실패하면 토스트 (실데이터는 네트워크 오류가 있음)
  const permissions = usePermissions(); // 홈 빨간 줄 — 알림 · 전체화면 알림이 꺼짐, 폰에 못 건 알람
  const failedAlarms = useFailedAlarmCount();
  const scrollRef = useRef<ScrollView>(null); // 오른쪽 위 [기록] → 맨 아래 나의 기록으로
  const recordsY = useRef(0);
  const [earlyDoneAt, setEarlyDoneAt] = useState<Date | null>(null); // [먼저 깼어요]를 누른 시각 — 그 자리에 기록 한 줄

  // 저녁으로 넘어갔거나 다음 알람 시각이 지났으면 내용을 다시 읽음
  const stale = data != null && (isEvening(current) !== data.evening || (data.next != null && data.next.alarm.at.getTime() < current.getTime()));
  useEffect(() => {
    if (stale) void reload();
  }, [stale, reload]);

  useParticipantReload(reload); // 준비 시작 · 출발 · 도착 기록이 저장되면 바로 다시 읽음
  // 기상 확인 중 카드가 있는 동안 15초마다 다시 읽음 — 판정은 읽을 때 확정되므로 안 읽으면 상세 화면에 들어가야 카드가 사라짐
  useReloadOnActive(reload); // 앱이 다시 앞에 올 때 홈 전체를 다시 읽음 (위치로 잡힌 출발 · 도착이 아침 카드 · 점 줄에도 반영)
  useWakeCardRefresh(data?.wake != null && !isMock(), reload); // 가짜 데이터는 시연 버튼으로 넘기므로 안 읽음 (H08과 같은 방침)

  if (!data) return (
    <Screen>
      <TopBar />
      {error ? <LoadError onRetry={reload} /> : <Loading text="홈을 불러오는 중" />}
    </Screen>
  );
  const noSchedulePreview = isMock() && previewParam === 'first';
  const { evening, target, routine, todos, eveningRoutine, snooze, wake, morning, early, autoWake, together } = data;
  const next = noSchedulePreview ? null : data.next;
  const schedule = noSchedulePreview ? [] : data.schedule;
  // 일정(약속)이 실제로 하나도 없을 때만 — 다음 알람 · 그날 일정이 없고 알람 목록도 비었을 때(loadHome의 noAppointments). 일정을 만들면 저절로 사라짐
  const firstGuide = noSchedulePreview || (next == null && schedule.length === 0 && data.noAppointments);
  const attention: Attention | null = noSchedulePreview ? null : data.attention;
  const topLine: Attention | null = attention ?? (firstGuide ? { kind: 'first', text: '첫 일정을 만들어 볼까요?' } : null);
  // 추가한 일정이 홈이 보여 주는 날(낮 = 오늘, 저녁 = 내일)에 들어가게 날짜를 넘김
  const newSchedule = () => router.push({ pathname: '/schedule/new', params: { from: 'home', date: dayKey(target) } });

  function tickRoutine() {
    if (!routine) return;
    void run(async () => {
      const updated = await advanceRoutine(routine.id);
      if (updated && updated.done === updated.steps.length) toast('오늘 루틴을 모두 마쳤어요');
      await reload();
    });
  }

  function tickTodo(id: string) {
    void run(async () => {
      await toggleTodo(id);
      await reload();
    });
  }

  async function askCancelSnooze() {
    if (!snooze) return;
    const ok = await confirm({
      title: '미루기를 취소할까요?',
      message: `${formatTime(snooze.at)}에 다시 울리지 않아요. 직접 일어나야 해요.`,
      okLabel: '미루기 취소',
      cancelLabel: '그대로 두기',
      destructive: true,
    });
    if (!ok) return;
    // 실데이터에서는 폰 예약을 못 지울 수 있어(네이티브 오류) run으로 — 두 번 누름 막기 · 실패 토스트
    await run(async () => {
      const { wakeCheck } = await cancelSnooze(snooze.alarmId);
      toast('미루기를 취소했어요');
      // 기상 알람의 미루기 취소는 해제로 기록됨(실데이터) — 알람을 끈 것과 같게 기상 확인으로 이어감
      if (wakeCheck) router.push({ pathname: '/wake', params: { alarm: snooze.alarmId } });
      await reload();
    }, '미루기를 취소하지 못했어요');
  }

  const snoozed = snooze != null && snooze.at.getTime() > current.getTime();
  // 위 현황 카드(아침 · 이동)가 보이고 다음 알람과 같은 약속이면 다음 알람 카드는 점 줄을 안 보임 (현황 카드가 그 줄을 가짐)
  const statusAppointmentId = morning && (morningCardVisible(morning, current) || tripCardOf(morning, current)) ? morning.appointmentId : null;
  const permissionSummary = bannerSummary(bannerLines(permissions.snapshot, { failedCount: failedAlarms, hasAlarm: next != null }));

  // 설정 — 홈 위 오른쪽 모서리의 둥근 유리 버튼 (D90 기본안 A). 해 · 달 그림은 인사말 옆에 있어 안 겹침 (SkyBackdrop sunAt · moonAt). 실데이터를 쓸 수 있을 때만 (아니면 _layout에서 settings가 빠져 막다른 길)
  const settingsButton = canUseRealData ? (
    <TopBarIconButton icon={{ ios: 'gearshape', android: 'settings', web: 'settings' }} accessibilityLabel="설정" glass onPress={() => router.push('/settings')} />
  ) : null;
  return (
    <Screen onRefresh={refresh} scrollRef={scrollRef} backdrop={<SkyBackdrop kind={sky.kind} phase={sky.phase} />}>
      <TopBar
        left={
          // 하늘 배경 맨 위라 본문 색 — 보조 색은 대비가 모자람 (features/sky/sky.ts SKY_SUB_TEXT_FROM)
          <Text variant="small" tone="ink">
            {formatDate(current)}
          </Text>
        }
        right={
          <View style={styles.gearCorner}>
            {/* [기록] — 홈 맨 아래 나의 기록으로 (UX E-01) */}
            <TopBarIconButton
              icon={{ ios: 'calendar', android: 'calendar_month', web: 'calendar_month' }}
              accessibilityLabel="기록"
              glass
              onPress={() => scrollRef.current?.scrollTo({ y: Math.max(0, recordsY.current - 12), animated: true })}
            />
            {settingsButton}
          </View>
        }
      />
      <Text variant="display" style={styles.title}>
        {skyGreeting(sky.kind, sky.preview ? dayPartOfPhase(sky.phase) : dayPart(current, sky.beforeSunrise))}
      </Text>

      {/* 확인할 일 — 인사 바로 아래, 한 번에 하나 (UX K4) */}
      {topLine ? <AttentionRow attention={topLine} onNewSchedule={newSchedule} /> : null}

      {permissionSummary ? <PermissionBanner text={permissionSummary} onPress={() => router.push('/ring-check')} /> : null}
      {/* 아침 카드 자리 — 인사 바로 아래. 다른 줄(알림 · 제안 등)은 이 위에 끼워 넣음 */}
      {/* 현황 카드 — 아침 카드(출발 전) · 이동 카드(출발 뒤, 약속 + 60분까지). 아래 점 줄이 오늘 진행을 보임 */}
      {(() => {
        const progress = dayProgressOf(morning, current);
        const trip = tripCardOf(morning, current);
        // 이동 카드가 먼저 — 출발 기록 없이 도착만 있어도 '도착했어요' (tripCardOf), 이동 카드가 없을 때만 출발 전 아침 카드
        if (trip && morning) return <TripCard view={trip} progress={progress} onPress={() => router.push({ pathname: '/alarm/[id]', params: { id: morning.appointmentId } })} />;
        if (morning && morningCardVisible(morning, current))
          return (
            <MorningCard
              plan={morning}
              current={current}
              progress={progress}
              onPress={() => router.push({ pathname: '/alarm/[id]', params: { id: morning.appointmentId } })}
            />
          );
        return null;
      })()}
      {/* 위치로 잡은 출발 · 도착 — 출발하면 아침 카드가 빠지고 이 줄이 그 자리를 이음 */}
      <DetectionRows reloadOn={data} onChanged={reload} />

      {/* 자동 판정으로 기상이 확정되면 그 자리에서 1탭 정정 — [아니에요]면 취소하고 H08 확인 단계로 (D61) */}
      {autoWake ? <AutoWakeCard wake={autoWake} onDone={() => void reload()} /> : null}

      {/* 기상 알람을 끈 뒤 판정 중이면 H08로 다시 들어가는 길 */}
      {wake ? (
        <Card onPress={() => router.push({ pathname: '/wake', params: { alarm: wake.alarmId } })} accessibilityLabel="기상 확인 중, 보기">
          <View style={styles.banner}>
            <View style={styles.bannerText}>
              <Text variant="bodyStrong">기상 확인 중</Text>
              <Text variant="small" tone="sub">
                {wake.appointmentTitle} · {wake.phase === 'prompt' ? '조건을 채우지 못해 확인 알림을 보냈어요' : '알람을 끈 뒤 폰 사용을 보고 있어요'}
              </Text>
            </View>
            <Text variant="rowLabel" weight={700}>
              보기
            </Text>
          </View>
        </Card>
      ) : null}

      {/* 미룬 알람은 다시 울리기 전까지 보이고 취소할 수 있음 */}
      {snooze && snoozed ? (
        <Card>
          <View style={styles.banner}>
            <View style={styles.bannerText}>
              <Text variant="bodyStrong">미룸 · {formatTime(snooze.at)}에 다시 울려요</Text>
              <Text variant="small" tone="sub">
                {KIND_LABEL[snooze.kind]} 알람 · {snooze.appointmentTitle}
              </Text>
            </View>
            <TextLink label="취소" onPress={askCancelSnooze} accessibilityLabel={`${snooze.appointmentTitle} 미루기 취소`} strong />
          </View>
        </Card>
      ) : null}

      {/* 친구가 보낸 알람 시각 제안 (친구 10장) */}
      <ProposalCards onChanged={() => void reload()} />

      <SectionHeader title="다음 알람" right={next ? formatRelative(current, next.alarm.at) : undefined} />
      {next ? (
        <AppointmentAlarmCard appointment={next.appointment} current={current} onToggle={(on) => toggleAppointment(next.appointment, on)} onEditStandalone={() => edit.open(next.appointment)} variant="flow" together={together} noSteps={statusAppointmentId === next.appointment.id} />
      ) : (
        <EmptyState
          title="예정된 알람이 없어요"
          {...(firstGuide ? {} : { body: '일정을 추가하면 기상 · 준비 · 출발 알람을 계산해 드려요.', action: { label: '새 일정', onPress: newSchedule } })}
        />
      )}

      {/* 기상 알람 60분 전부터 [먼저 깼어요] 한 줄 — 누르면 줄이 사라지고 그룹 줄의 내 상태가 '일어났어요'로 */}
      {earlyDoneAt ? (
        // 누른 뒤 같은 자리에 기록 한 줄 (UX C-07) — 되돌리기는 알람 코어 확인 뒤
        <View style={styles.earlyDone}>
          <Text variant="small" tone="sub">{`${formatTime(earlyDoneAt)}에 일어났어요`}</Text>
        </View>
      ) : early ? (
        <EarlyWakeCard
          early={early}
          onDone={() => {
            setEarlyDoneAt(now());
            toast('일어났어요로 기록했어요');
            void reload();
          }}
        />
      ) : null}

      {/* 오늘 친구가 깨운 기록 한 줄 (친구 8장) */}
      <ReceivedWakePingLine />

      <SectionHeader title={evening ? '내일 일정' : '오늘 일정'} right={
          <View style={styles.links}>
            <TextLink label="+ 새 일정" onPress={newSchedule} strong />
          </View>
        } />
      <Card>
        <ScheduleList items={schedule} />
      </Card>

      {/* 루틴 · 준비물 — 한 카드 안 두 구역. 준비물은 늘 보임 — 비어도 "챙길 준비물이 없어요" (AI 대화에서 말한 준비물이 바로 여기 들어옴) */}
      <Card>
        {!evening && routine ? (
          <>
            <View style={styles.zoneHead}>
              <Text variant="section">오늘 루틴</Text>
              <Text variant="small">{`${routine.done}/${routine.steps.length} 완료`}</Text>
            </View>
            <RoutineCard bare routine={routine} onPress={tickRoutine} onVoice={() => router.push('/routine-run')} />
            <View style={styles.zoneLine} />
          </>
        ) : null}
        <View style={styles.zoneHead}>
          <Text variant="section">{evening ? '내일 준비물' : '오늘 준비물'}</Text>
          <Text variant="small">{`${todos.filter((x) => x.done).length}/${todos.length}`}</Text>
        </View>
        <TodoList todos={todos} onToggle={tickTodo} />
      </Card>

      {evening ? (
        <>
          {/* 저장한 저녁 루틴이 있으면 루틴 편집(A04)으로 — 목업 SCR.home 저녁 루틴 카드 */}
          {eveningRoutine ? (
            <>
              <SectionHeader title="저녁 루틴" />
              <Card
                onPress={() => router.push({ pathname: '/routine/[id]', params: { id: eveningRoutine.id } })}
                accessibilityLabel={`${eveningRoutine.title} 루틴 열기`}
              >
                <Text variant="bodyLarge" weight={600}>
                  {eveningRoutine.title}
                </Text>
                <Text variant="small" tone="sub" style={styles.cardSub}>
                  매주 {eveningRoutine.days.join(' · ')} · {formatMinuteOfDay(eveningRoutine.startMinute)}부터 {eveningRoutine.stepCount}단계
                </Text>
              </Card>
            </>
          ) : null}
          <Card>
            <Text variant="bodyStrong">자기 전 AI 대화</Text>
            <Text variant="small" tone="sub" style={styles.ctaText}>
              오늘을 돌아보고 내일 일정과 준비물을 정리해요.
            </Text>
            <View style={styles.ctaButton}>
              <Button label="대화 시작" onPress={() => router.push('/ai')} />
            </View>
          </Card>
        </>
      ) : null}

      {/* 나의 기록 (R02) — 기록 탭을 없애고 홈 맨 아래로 (D110) */}
      <View onLayout={(e) => (recordsY.current = e.nativeEvent.layout.y)}>
        <RecordsSection register={registerRecords} />
      </View>
      {edit.sheet ? <NewAlarmSheet key={edit.id} {...edit.sheet} current={current} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  links: { flexDirection: 'row', gap: 14 },
  gearCorner: { marginRight: -10, flexDirection: 'row', alignItems: 'center' }, // 버튼을 화면 여백 쪽으로 조금 밀어 모서리에 붙임 — 기록 · 설정 두 버튼
  attention: {
    minHeight: size.touch,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    marginBottom: 12,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: colors.glassLine,
    backgroundColor: colors.glassCard,
    boxShadow: colors.glassShadow,
  },
  attentionText: { flex: 1 },
  pressed: { opacity: 0.7 },
  earlyDone: { minHeight: 28, justifyContent: 'center', marginTop: -2, marginBottom: 4, paddingHorizontal: 4 },
  zoneHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  zoneLine: { height: 1, backgroundColor: colors.line, marginTop: 14, marginBottom: 14 },
  title: { marginTop: 4, marginBottom: 12 }, // 날짜와는 가깝게(한 묶음), 아래 내용과는 띄움
  ctaText: { marginTop: 4 },
  ctaButton: { marginTop: 12 },
  cardSub: { marginTop: 2 },
  banner: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  bannerText: { flex: 1 },
});

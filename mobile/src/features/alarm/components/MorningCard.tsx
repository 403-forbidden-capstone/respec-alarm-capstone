import { Pressable, StyleSheet, View } from 'react-native';

import { Card, StepRail, Text } from '@/components/ui';
import { keepWords } from '@/lib/format';

import { morningCardView } from '../morning';
import type { DayProgress } from '../progress';
import type { MorningPlan } from '../types';

type Props = {
  plan: MorningPlan;
  current: Date; // 지금 시각 — "출발까지" · 도착 · 여유는 늘 지금 기준으로 다시 셈
  progress: DayProgress | null; // 맨 아래 점 줄(기상 · 준비 · 출발 · 일정, progress.ts dayProgressOf)
  onPress: () => void; // 카드를 누르면 알람 설정(H03)
};

// 홈 아침 카드 (H01, 이슈 #230) — 첫 일정 · 출발까지 남은 시간 · 지금 나가면 도착 · 여유(지각 위험이면 경고색)
// 보이는 때는 morning.ts morningCardVisible이 정함 (이 부품은 그리기만)
export function MorningCard({ plan, current, progress, onPress }: Props) {
  const view = morningCardView(plan, current);
  return (
    <Card>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={[`${plan.title} 알람 설정 열기`, progress?.spoken].filter(Boolean).join(' · ')} style={({ pressed }) => pressed && styles.pressed}>
        <Text variant="bodyLarge" weight={600}>
          {keepWords(view.summary)}
        </Text>
        {view.untilDepart ? (
          <Text variant="big" style={styles.until}>
            {keepWords(view.untilDepart)}
          </Text>
        ) : null}
        {view.nowLine ? (
          <Text variant="body" tone={view.status === 'LATE_RISK' ? 'warn' : undefined} style={styles.nowLine}>
            {keepWords(view.nowLine)}
          </Text>
        ) : null}
        {progress ? (
          <View style={styles.rail}>
            <StepRail items={progress.rail} />
          </View>
        ) : null}
      </Pressable>
    </Card>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
  until: { marginTop: 10 },
  nowLine: { marginTop: 2 },
  rail: { marginTop: 14 },
});

import { StyleSheet, View } from 'react-native';

import { useAccent } from '@/lib/skyTone';
import { colors } from '@/theme';

import { Text } from './Text';

export type RailState = 'done' | 'now' | 'next';
export type RailItem = { label: string; time: string; state: RailState };

const DOT = 10;
const RING = 3;

// 점 줄 — AlarmCard(홈 다음 알람)의 기상 → 준비 → 출발 → 일정 줄과 같은 모양에 칸마다 상태를 더한 것 (위 간격은 부르는 쪽이 줌)
//   done = 강조색으로 채움 · now = 강조색 + 바깥 고리 · 시각 · 이름 굵게 · next = 흰 바탕 · 옅은 테두리 (AlarmCard 꺼진 점)
export function StepRail({ items, accessibilityLabel }: { items: readonly RailItem[]; accessibilityLabel?: string }) {
  const accent = useAccent();
  return (
    <View style={styles.steps} accessible={accessibilityLabel != null} accessibilityLabel={accessibilityLabel}>
      {items.map((it, i) => {
        const nextState = items[i + 1]?.state;
        const lit = it.state === 'done' && (nextState === 'done' || nextState === 'now');
        return (
          <View key={it.label} style={styles.step}>
            <View style={styles.rail}>
              {it.state === 'now' ? (
                <View style={[styles.ring, { borderColor: `${accent}40` }]}>
                  <View style={[styles.dot, { backgroundColor: accent, borderColor: accent }]} />
                </View>
              ) : (
                <View style={[styles.dot, it.state === 'done' && { backgroundColor: accent, borderColor: accent }]} />
              )}
              {i < items.length - 1 ? <View style={[styles.bar, lit && { backgroundColor: accent, height: 2 }]} /> : null}
            </View>
            <Text variant="label" tone="ink" weight={it.state === 'now' ? 700 : 400} style={styles.time}>
              {it.time}
            </Text>
            <Text variant="caption" tone={it.state === 'now' ? 'ink' : 'sub'} weight={it.state === 'now' ? 700 : undefined}>
              {it.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  steps: { flexDirection: 'row' },
  step: { flex: 1, gap: 1 },
  rail: { flexDirection: 'row', alignItems: 'center', height: 14, marginBottom: 4 },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 1.5, borderColor: colors.faint, backgroundColor: colors.card },
  ring: { margin: -RING, borderWidth: RING, borderRadius: (DOT + RING * 2) / 2 },
  bar: { flex: 1, height: 1.5, backgroundColor: colors.line, marginHorizontal: 4 },
  time: { fontSize: 13, lineHeight: 18 },
});

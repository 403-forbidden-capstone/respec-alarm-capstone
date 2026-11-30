import { StyleSheet, View } from 'react-native';

import { colors, size } from '@/theme';

import { Text } from './Text';

export type WakeDot = 'sleep' | 'rang' | 'ok' | 'mid' | 'move'; // 취침 중(회색 z) · 알람 울림 · 확인 전(노랑 z) · 기상 완료 · 도착(초록) · 준비 중(파랑) · 출발 · 이동 중(보라)

type Props = {
  initial: string; // 이름 첫 글자
  small?: boolean;
  dot?: WakeDot;
};

// 사람 동그라미 (.avatar) — 오른쪽 위 점으로 기상 상태
export function Avatar({ initial, small, dot }: Props) {
  const d = small ? size.avatarSm : size.avatar;
  return (
    <View style={[styles.circle, { width: d, height: d, borderRadius: d / 2 }]}>
      <Text variant={small ? 'label' : 'small'} tone="ink" weight={600}>
        {initial}
      </Text>
      {dot === 'sleep' || dot === 'rang' ? (
        <Text variant="caption" weight={700} style={[styles.zz, { color: dot === 'sleep' ? colors.sleep : colors.zz }]}>
          z
        </Text>
      ) : dot ? (
        <View style={[styles.dot, { backgroundColor: dot === 'ok' ? colors.ok : dot === 'move' ? colors.move : colors.mid }]} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  circle: { backgroundColor: colors.chip, alignItems: 'center', justifyContent: 'center' },
  dot: {
    position: 'absolute',
    top: -1,
    right: -2,
    width: 12,
    height: 12,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.card,
  },
  zz: { position: 'absolute', top: -6, right: -2, fontSize: 11 },
});

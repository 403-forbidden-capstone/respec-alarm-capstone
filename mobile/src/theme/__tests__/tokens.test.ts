import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';

import { colors } from '../tokens';

// 상대 휘도 → 흰 바탕과의 대비 (WCAG)
const channel = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
};
const contrastOnWhite = (hex: string) => 1.05 / (luminance(hex) + 0.05);

describe('상태 점 회색 (취침 중 z)', () => {
  it('글자로도 쓰이는 회색이라 흰 바탕에서 4.5 : 1 이상 (faint와 같은 값)', () => {
    expect(contrastOnWhite(colors.sleep)).toBeGreaterThanOrEqual(4.5);
    expect(colors.sleep).toBe(colors.faint);
  });

  it('목업(mockup.html)의 --sleep도 같은 값', () => {
    const html = readFileSync(join(__dirname, '../../../public/mockup.html'), 'utf-8');
    expect(html).toMatch(new RegExp(`--sleep:${colors.sleep.toLowerCase()}`));
  });
});

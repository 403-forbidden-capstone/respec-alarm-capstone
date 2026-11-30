package expo.modules.alarmcore

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// ringNow(친구 깨우기 · 시험)의 규칙 — 정확한 알람으로 약 1초 뒤 울림, 이미 저장된 같은 알람의 미루기 횟수를 이어받음
class RingNowRulesTest {
  @Test
  fun delayIsAboutOneSecond() {
    assertTrue(RingNowRules.DELAY_MILLIS in 500L..2_000L)
  }

  @Test
  fun keepsExistingSnoozeCount() {
    // 미룬 알람(2번)에 친구 울림이 와도 0으로 돌아가지 않음
    assertEquals(2, RingNowRules.carriedSnoozeCount(existing = 2, incoming = 0))
    assertEquals(0, RingNowRules.carriedSnoozeCount(existing = 0, incoming = 0))
  }

  @Test
  fun usesIncomingWhenNothingSaved() {
    // 저장된 알람이 없으면 꾸러미가 넘긴 값(AI 음성 시험이 미룬 뒤 상태를 재현할 때) 그대로
    assertEquals(0, RingNowRules.carriedSnoozeCount(existing = null, incoming = 0))
    assertEquals(2, RingNowRules.carriedSnoozeCount(existing = null, incoming = 2))
  }
}

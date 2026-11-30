package expo.modules.alarmcore

import android.content.Context
import android.util.Log
import org.json.JSONObject

// 기기 길(네이티브가 기기 키로 직접 부르는 함수)의 서버 전환 스위치 — 앱이 server_routes(get_server_routes) 답을 넘겨 저장해 둔 것
//   값 = { userId, base(우리 서버 주소, https), server: [서버가 담당인 함수 이름] }. 비밀 값이 없어 암호화하지 않음
//   네이티브는 표를 못 읽음(로그인 토큰이 없음) → 앱이 알람을 맞출 때마다 새로 넘겨 줌(lib/alarmSync/briefingDevice.ts syncDeviceRoutes).
//   저장한 지 DeviceUploadRules.ROUTES_MAX_AGE_MILLIS가 지났거나 · 다른 계정 것이면 안 씀(전부 Edge). 서버를 못 쓰면 그 자리에서 Edge로 한 번 더
//   로그아웃 · 계정 전환 때 기기 키(BriefingCredential)와 같이 지워짐
internal object DeviceRoutes {
  private const val TAG = "AlarmDeviceRoutes"
  private const val PREFS = "alarm_device_routes"
  private const val VALUE = "value"
  private const val SAVED_AT = "savedAt"

  private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** 앱이 넘긴 JSON을 확인하고 저장. null이면 지움. 모양이 틀리면 던짐(앱 Promise reject) */
  @Synchronized
  fun save(context: Context, json: String?) {
    if (json == null) return clear(context)
    requireNotNull(parse(json, 0L)) { "기기 길 값이 이상해요" }
    prefs(context).edit().putString(VALUE, json).putLong(SAVED_AT, System.currentTimeMillis()).commit()
  }

  @Synchronized
  fun load(context: Context): DeviceUploadRules.ServerRoutes? {
    val raw = prefs(context).getString(VALUE, null) ?: return null
    return parse(raw, prefs(context).getLong(SAVED_AT, 0L))
  }

  @Synchronized
  fun clear(context: Context) {
    prefs(context).edit().clear().commit()
  }

  private fun parse(json: String, savedAt: Long): DeviceUploadRules.ServerRoutes? = runCatching {
    val o = JSONObject(json)
    val userId = o.optString("userId")
    val base = o.optString("base")
    val names = o.getJSONArray("server")
    if (userId.isEmpty() || base.isEmpty()) null
    else DeviceUploadRules.ServerRoutes(userId, base, (0 until names.length()).map { names.getString(it) }.toSet(), savedAt)
  }.getOrNull()

  /**
   * Edge 주소 하나를 부를 자리에서 부름 — 서버가 담당이면 우리 서버 먼저, unusable이면 Edge로 한 번 더. call은 주소 하나를 부른 결과(예외는 안에서 처리)
   * 로그에는 함수 이름만 (주소의 토큰 · 본문은 안 남김)
   */
  fun <T> call(context: Context, credential: BriefingCredential.Credential, edgeUrl: String, unusable: (T) -> Boolean, call: (String) -> T): T {
    val targets = DeviceUploadRules.targets(edgeUrl, load(context), credential.userId, System.currentTimeMillis())
    return DeviceUploadRules.firstUsable(targets, unusable) { url ->
      if (url == edgeUrl && targets.size > 1) Log.w(TAG, "서버를 못 씀 → Edge로 한 번 더: ${edgeUrl.substringAfterLast('/')}")
      call(url)
    }
  }
}

<div align="center">

<img src="https://github.com/403-forbidden-capstone.png?size=200" width="80" alt="403 Forbidden" />

# Re:Spec Alarm

나의 하루를 이해하고, 우리의 하루를 연결하는 AI 대화형 소셜 알람 서비스

![Expo](https://img.shields.io/badge/Expo_SDK_57-24292f?style=flat-square&logo=expo&logoColor=white)
![React Native](https://img.shields.io/badge/React_Native-24292f?style=flat-square&logo=react&logoColor=white)
![Kotlin](https://img.shields.io/badge/Kotlin-24292f?style=flat-square&logo=kotlin&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-24292f?style=flat-square&logo=fastapi&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-24292f?style=flat-square&logo=supabase&logoColor=white)
![Gemini API](https://img.shields.io/badge/Gemini_API-24292f?style=flat-square&logo=googlegemini&logoColor=white)
![CatBoost](https://img.shields.io/badge/CatBoost-24292f?style=flat-square)

<a href="https://github.com/403-forbidden-capstone/respec-alarm-capstone/releases/download/v1.0.0/respec-alarm.apk"><img src="https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=8&data=https%3A%2F%2Fgithub.com%2F403-forbidden-capstone%2Frespec-alarm-capstone%2Freleases%2Fdownload%2Fv1.0.0%2Frespec-alarm.apk" width="120" alt="v1.0.0 APK 설치 QR" /></a>

**[APK v1.0.0 받기](https://github.com/403-forbidden-capstone/respec-alarm-capstone/releases/download/v1.0.0/respec-alarm.apk)** · **[웹에서 바로 보기](https://respec-alarm-capstone.vmgfh878.workers.dev)** · **[프로젝트 소개 · 팀](https://github.com/403-forbidden-capstone)** · **[서버 레포](https://github.com/403-forbidden-capstone/respec-server)**

</div>

---

Android 앱, DB, 준비시간 예측 서비스가 있는 레포입니다. 무엇을 하는 서비스인지와 팀 소개는 [조직 페이지](https://github.com/403-forbidden-capstone)에, 알람 서버는 [respec-server](https://github.com/403-forbidden-capstone/respec-server)에 있습니다.

## 시스템 구성

<img src="docs/readme/architecture.png" alt="시스템 구성도: Android 앱, 알람 서버, Supabase, 외부 API" />

| 구성 | 맡는 일 | 위치 |
|---|---|---|
| Android 앱 | 화면, 네이티브 알람 엔진, 실시간 음성 대화, 행동 · 위치 기반 상태 판정, 서버 - 단말 상태 동기화 | [`mobile/`](mobile) |
| 알람 서버 | 알람 역산, 준비시간 예측, 백그라운드 작업, LLM 호출, 이동시간, 푸시 발송 | [respec-server](https://github.com/403-forbidden-capstone/respec-server) |
| Supabase | 로그인(카카오 · 구글), PostgreSQL · RLS 접근 제어, Realtime | [`supabase/`](supabase) |
| 준비시간 예측 | CatBoost 모델 서빙 | [`services/prepare-ml/`](services/prepare-ml) |
| 외부 API | Gemini(대화 · 음성), Claude(시간표 이미지), 카카오(길찾기 · 장소), Expo · FCM(푸시) | — |

## 설계 의도

| 구조 | 이유 |
|---|---|
| 알람 계획은 TypeScript, 실행은 Kotlin | 알람은 네트워크가 끊기거나 앱이 꺼져 있어도 울려야 함. 무엇을 언제 울릴지는 한 번 계산해 단말에 넘기고, 울림 · 재부팅 복원은 단말이 혼자 처리 |
| 버튼 대신 행동 · 위치로 상태 추론 | 사용자가 매번 누르는 기록은 쌓이지 않음. 화면 사용으로 기상을, 지오펜스로 출발 · 도착을 자동으로 기록 |
| LLM은 의도 추출과 문장만 | 알람 시각을 LLM이 정하면 틀릴 수 있음. 대화에서 뽑은 의도를 규칙 코드가 계산 · 저장하고, LLM은 결과를 말로 옮김 |
| 저장 · 수정은 DB 함수 한 번 | 일정 하나에 알람 여러 개와 참여자 여러 명이 걸려 있음. 중간에 실패하면 전부 취소, 같은 요청은 한 번만 반영 |
| 서버와 Edge 함수 두 길 | 서버가 멈춰도 알람 저장은 되어야 함. 함수마다 처리할 곳을 DB 표 한 줄로 정하고, 서버가 멈추면 Edge 함수가 이어받음 |
| 시나리오로 검증 | 여러 사람 · 여러 날에 걸친 흐름은 단위 시험으로 잡히지 않음. 가상 사용자가 일주일을 살게 하고 규칙 위반을 검사 |

## 레포 구성

| 폴더 | 내용 |
|---|---|
| [`mobile/`](mobile) | 앱. 화면 `src/app`, 기능 `src/features`, 알람 엔진 `modules/alarm-core`(Kotlin) |
| [`supabase/`](supabase) | DB 마이그레이션 84 · RLS · Edge 함수 24 · 예약 작업 · 데모 시드 |
| [`services/prepare-ml/`](services/prepare-ml) | 준비시간 예측 서버(CatBoost) |
| [`tools/`](tools) | 시험 도구. 친구 대본 `friend-e2e` · 가상 유저 일주일 `sim-week` · 계산 대조 `golden` |
| [`docs/`](docs) | [결정 안건](docs/decisions.md) · [화면 ↔ 데이터 매핑](docs/screen-data-map.md) · [알람 엔진](docs/alarm-core.md) · [AI 실험](docs/ai-lab) · [제출 문서](docs/제출물) |

<sub>머지된 PR 392 · 이슈 284 · 릴리스 v0.0.1 ~ v1.0.0 — 2026-12-01 기준</sub>

## 개발 흐름

| 항목 | 내용 |
|---|---|
| 배포 | PR마다 웹 미리보기, 머지 시 DB · Edge 함수 자동 적용, 태그로 APK 릴리스 |
| 리뷰 | PR마다 자동 리뷰, 기능 흐름을 바꾸는 PR은 작업자가 화면에서 확인 |
| 결정 기록 | 기능 · 화면 판단은 [결정 안건](https://respec-alarm-capstone.vmgfh878.workers.dev/decisions/)으로 남기고 의견 · 투표 뒤 확정 |
| 현황 | [개발 보드](https://respec-alarm-capstone.vmgfh878.workers.dev/board) — 기능별 웹 · 실기기 · 서버 · 테스트 동작 여부 |

작업 규칙(이슈 · 브랜치 · PR · 자동화)은 [CONTRIBUTING.md](CONTRIBUTING.md)에 있습니다.

## 실행

```bash
cd mobile
npm install
npm run web
```

브라우저에서 휴대폰 틀 안의 앱이 열립니다. 폰에는 위 APK를 설치합니다. 세부 옵션은 [`mobile/README.md`](mobile/README.md) · [`supabase/README.md`](supabase/README.md).

## 라이선스

팀 403 Forbidden(유혜린 · 김지형 · 이수연 · 전준성)의 저작물입니다. 포텐셜랩스와의 산학 협력 범위 안에서만 사용할 수 있습니다. 자세한 내용은 [LICENSE](LICENSE)를 참고합니다.

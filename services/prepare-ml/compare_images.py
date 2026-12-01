"""두 예측 이미지가 같은 입력에 같은 답을 내는지 확인 (이미지 · 라이브러리를 바꿨을 때). Docker와 표준 라이브러리만 씀.

  python compare_images.py --old <옛 이미지> --new <새 이미지> --models <.cbm이 있는 폴더> [--platform linux/arm64]

① 각 이미지 안에서 피처 조합 전체를 predict 함수에 넣어 응답을 뽑아 줄 단위로 비교 (raw_minutes는 한 자리도 안 틀려야 같음)
   C1 = 요일 7 × 평토일 3 × 휴일 7 × 연령 8 = 1,176 / W4 = C1 × 전날 준비 분 10~240 = 271,656 /
   설문 v2(파일이 있을 때) = 같은 271,656 (범위 밖이라 거절하는 답까지 비교)
② 두 컨테이너를 띄워 HTTP로 표본 · 잘못된 입력을 보내 상태 코드와 본문을 비교
판 이름 칸(version · versions)은 옛 이미지에 없어서 빼고 비교. --models를 안 주면 새 이미지로 가짜 모델을 만들어 씀(make_test_models.py).
"""
from __future__ import annotations

import argparse
import itertools
import json
import random
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
TOKEN = "compare-local-only"
MOUNT = "/app/models/v4_age_only"
SURVEY = "prep_start_ratio_v2"
BASELINE = "survey_previous_day_app_proxy_transfer_v1"
WEEKDAYS = [str(n) for n in range(7)]
DAY_KINDS = ["1", "2", "3"]
HOLIDAYS = [*(str(n) for n in range(1, 7)), "__MISSING__"]
AGES = [str(n) for n in range(1, 9)]
PREVIOUS = range(10, 241)

# 컨테이너 안에서 도는 코드 (표준 입력으로 넘김). 한 줄 = [모델, 칸 값, 응답 또는 거절]
DUMP = f"""
import itertools, json, sys
import app
from fastapi import HTTPException
WEEKDAYS, DAY_KINDS, HOLIDAYS, AGES = {WEEKDAYS!r}, {DAY_KINDS!r}, {HOLIDAYS!r}, {AGES!r}
def out(model, values, features, **extra):
    try:
        answer = app.predict(app.PredictRequest(model=model, features=features, **extra), x_api_key={TOKEN!r})
        answer.pop("version", None)
    except HTTPException as error:
        answer = [error.status_code, error.detail]
    sys.stdout.write(json.dumps([model, values, answer], ensure_ascii=True) + "\\n")
for w, k, h, a in itertools.product(WEEKDAYS, DAY_KINDS, HOLIDAYS, AGES):
    base = {{"weekday_code": w, "평토일구분코드": k, "휴일종류코드": h, "연령코드": a}}
    out("c1_mae", [w, k, h, a], base)
    for p in range(10, 241):
        out("w4_mae", [w, k, h, a, p], {{**base, "previous_day_target_minutes": p}})
        if app.SURVEY_V2 is not None:
            out({SURVEY!r}, [w, k, h, a, p], {{**base, "baseline_observed": float(p)}},
                baseline_definition={BASELINE!r}, history_count=10)
"""


def docker(*args: str, **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run(["docker", *args], capture_output=True, check=True, **kwargs)


def run_args(image: str, models: Path, platform: str | None) -> list[str]:
    args = ["--mount", f"type=bind,src={models},dst={MOUNT},readonly", "-e", f"CATBOOST_API_TOKEN={TOKEN}"]
    if platform:
        args += ["--platform", platform]
    return [*args, image]


def dump(image: str, models: Path, platform: str | None) -> list[bytes]:
    *options, name = run_args(image, models, platform)
    command = ["docker", "run", "--rm", "-i", *options, "-e", "PYTHONPATH=/app", "--entrypoint", "python", name, "-"]
    done = subprocess.run(command, input=DUMP.encode(), capture_output=True)
    if done.returncode:
        raise SystemExit(f"{image} 안에서 실패:\n{done.stderr.decode(errors='replace')[-2000:]}")
    return done.stdout.splitlines()


class Server:
    def __init__(self, image: str, models: Path, platform: str | None) -> None:
        *options, name = run_args(image, models, platform)
        self.id = docker("run", "-d", "--rm", "-p", "127.0.0.1::8091", *options, name, text=True).stdout.strip()
        port = docker("port", self.id, "8091/tcp", text=True).stdout.strip().rsplit(":", 1)[-1]
        self.url = f"http://127.0.0.1:{port}"
        for _ in range(240):
            try:
                if self.call("/health")[0] == 200:
                    return
            except OSError:
                pass
            time.sleep(0.5)
        logs = subprocess.run(["docker", "logs", self.id], capture_output=True, text=True, errors="replace")
        self.stop()
        raise SystemExit(f"{image}가 준비되지 않음:\n{(logs.stdout + logs.stderr)[-2000:]}")

    def call(self, path: str, body: bytes | None = None, token: str | None = TOKEN) -> tuple[int, object]:
        headers = {"Content-Type": "application/json", **({"x-api-key": token} if token else {})}
        request = urllib.request.Request(self.url + path, data=body, headers=headers)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(request, timeout=60) as response:
                status, raw = response.status, response.read()
        except urllib.error.HTTPError as error:
            status, raw = error.code, error.read()
        answer = json.loads(raw)
        if isinstance(answer, dict):
            answer.pop("version", None)
            answer.pop("versions", None)
        return status, answer

    def stop(self) -> None:
        subprocess.run(["docker", "stop", "-t", "1", self.id], capture_output=True)


def http_cases(samples: int) -> list[tuple[str, bytes | None, str | None]]:
    rng = random.Random(33)
    every = list(itertools.product(WEEKDAYS, DAY_KINDS, HOLIDAYS, AGES))

    def body(model: str, features: dict, **extra) -> bytes:
        return json.dumps({"model": model, "features": features, **extra}, ensure_ascii=False).encode()

    cases: list[tuple[str, bytes | None, str | None]] = [("/health", None, None), ("/health", None, TOKEN)]
    for _ in range(samples):
        w, k, h, a = rng.choice(every)
        base = {"weekday_code": w, "평토일구분코드": k, "휴일종류코드": h, "연령코드": a}
        previous = rng.choice([rng.choice(PREVIOUS), round(rng.uniform(10, 240), 3)])
        cases.append(("/predict", body("c1_mae", base), TOKEN))
        cases.append(("/predict", body("w4_mae", {**base, "previous_day_target_minutes": previous}), TOKEN))
        cases.append((
            "/predict",
            body(SURVEY, {**base, "baseline_observed": previous}, baseline_definition=BASELINE, history_count=10),
            TOKEN,
        ))
    good = {"weekday_code": "2", "평토일구분코드": "1", "휴일종류코드": "__MISSING__", "연령코드": "2"}
    bad_features = [
        {}, {**good, "extra": 1}, {**good, "연령코드": None}, {**good, "연령코드": True},
        {**good, "연령코드": ["2"]}, {**good, "연령코드": 2}, {**good, "연령코드": "99"},
    ]
    cases += [("/predict", body("c1_mae", f), TOKEN) for f in bad_features]
    for value in ("abc", "nan", "inf", -5, 0, 9, 241, 100000, "60", 1e308):
        cases.append(("/predict", body("w4_mae", {**good, "previous_day_target_minutes": value}), TOKEN))
    cases += [
        ("/predict", body("other", good), TOKEN),
        ("/predict", body("c1_mae", good, surprise=1), TOKEN),
        ("/predict", b"{broken", TOKEN),
        ("/predict", body("c1_mae", good), None),
        ("/predict", body("c1_mae", good), "wrong"),
    ]
    return cases


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--old", required=True)
    parser.add_argument("--new", required=True)
    parser.add_argument("--models", help="c1_mae.cbm · w4_mae.cbm이 있는 폴더 (없으면 가짜 모델)")
    parser.add_argument("--platform")
    parser.add_argument("--http-samples", type=int, default=1000)
    args = parser.parse_args()

    with tempfile.TemporaryDirectory() as temp:
        if args.models:
            models = Path(args.models).resolve()
        else:
            models = Path(temp).resolve()
            platform = ["--platform", args.platform] if args.platform else []
            docker(
                "run", "--rm", *platform, "-v", f"{HERE / 'make_test_models.py'}:/tmp/make.py:ro",
                "-v", f"{models}:/out", "--entrypoint", "python", args.new, "/tmp/make.py", "/out",
            )
            print("가짜 모델로 비교 (--models 없음)")

        old, new = dump(args.old, models, args.platform), dump(args.new, models, args.platform)
        differences = [(a, b) for a, b in zip(old, new) if a != b]
        counts: dict[str, list[int]] = {}
        for line in new:
            model, _, answer = json.loads(line)
            row = counts.setdefault(model, [0, 0])
            row[0] += 1
            row[1] += isinstance(answer, list)  # 거절한 답
        for model, (total, refused) in counts.items():
            print(f"① {model}: {total:,}조합 (거절 {refused:,})")
        if SURVEY not in counts:
            print(f"① {SURVEY}: 비교 안 함 (모델 폴더에 설문 파일이 없거나 안 읽힘)")
        print(f"① 전체 {len(old):,} 대 {len(new):,}줄, 다른 줄 {len(differences):,}")
        for a, b in differences[:5]:
            print("   old", a.decode(), "\n   new", b.decode())

        servers = []
        try:
            servers.append(Server(args.old, models, args.platform))
            servers.append(Server(args.new, models, args.platform))
            cases = http_cases(args.http_samples)
            unequal = []
            for case in cases:
                a, b = (server.call(*case) for server in servers)
                if a != b:
                    unequal.append((case, a, b))
        finally:
            for server in servers:
                server.stop()
        print(f"② HTTP {len(cases):,}건, 다른 답 {len(unequal):,}")
        for case, a, b in unequal[:5]:
            print("  ", case[1], "\n   old", a, "\n   new", b)

    same = bool(old) and len(old) == len(new) and not differences and not unequal
    print("결과: 같음" if same else "결과: 다름")
    return 0 if same else 1


if __name__ == "__main__":
    raise SystemExit(main())

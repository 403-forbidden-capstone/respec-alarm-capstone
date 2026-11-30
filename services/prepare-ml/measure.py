"""예측 컨테이너 재기 — 이미지 크기 · 켜는 시간 · 첫 예측 대 그 뒤 · 부하 중 메모리 · CPU. Docker와 표준 라이브러리만 씀.

  python measure.py --image <이미지> --models <.cbm 폴더> [--starts 10] [--seconds 30]

서버 컨테이너는 운영 compose처럼 메모리 512MiB, CPU 2개(코어 0 · 1)에 묶음. 요청을 보내는 쪽은 같은 이미지로 띄운
다른 컨테이너(네트워크만 같이 씀, 코어 2 · 3)라서 호스트의 포트 전달 시간이 안 섞이고 서버 메모리 · CPU에도 안 들어감.
  켜는 시간 = 컨테이너 시작 → uvicorn "Application startup complete" (둘 다 Docker가 찍은 시각)
  첫 예측   = 새 컨테이너의 첫 C1 · 첫 W4 요청 (--starts번 켜서 모음)
  메모리    = cgroup 사용량 − inactive_file (docker stats와 같은 셈), 최대는 memory.peak
  CPU       = cgroup cpu.stat의 늘어난 값 (100% = 코어 하나)
x86 PC에서 잰 값은 운영(t4g.small, ARM)의 절댓값이 아님 — 옛 이미지와 새 이미지를 같은 PC에서 비교하는 데 씀.
"""
from __future__ import annotations

import argparse
import json
import statistics
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

TOKEN = "measure-local-only"
MOUNT = "/app/models/v4_age_only"
SERVER = "respec-prepare-ml-measure"
# 보내는 쪽 컨테이너 안에서 도는 코드. 인자: 동작 · 동시 수 · 초
CLIENT = r'''
import http.client, json, random, sys, threading, time
TOKEN = "measure-local-only"
def body(model, rng):
    features = {"weekday_code": str(rng.randrange(7)), "평토일구분코드": rng.choice("123"),
                "휴일종류코드": rng.choice(["1", "2", "__MISSING__"]), "연령코드": str(rng.randrange(1, 9))}
    if model == "w4_mae":
        features["previous_day_target_minutes"] = rng.randrange(10, 241)
    return json.dumps({"model": model, "features": features}, ensure_ascii=False).encode()
def send(conn, data):
    started = time.perf_counter()
    conn.request("POST", "/predict", data, {"Content-Type": "application/json", "x-api-key": TOKEN})
    response = conn.getresponse()
    response.read()
    if response.status != 200:
        raise RuntimeError(f"predict {response.status}")
    return (time.perf_counter() - started) * 1000
def connect():
    return http.client.HTTPConnection("127.0.0.1", 8091, timeout=30)
mode, workers, seconds = sys.argv[1], int(sys.argv[2]), float(sys.argv[3])
rng = random.Random(7)
if mode == "first":
    conn = connect()
    first = {m: send(conn, body(m, rng)) for m in ("c1_mae", "w4_mae")}
    later = [send(conn, body(("c1_mae", "w4_mae")[i % 2], rng)) for i in range(200)]
    print(json.dumps({"first": first, "later": later}))
else:
    results, errors, deadline = [], [], time.monotonic() + seconds
    def loop(seed):
        local, conn = random.Random(seed), connect()
        mine = []
        try:
            while time.monotonic() < deadline:
                mine.append(send(conn, body(local.choice(["c1_mae", "w4_mae"]), local)))
        except Exception as error:  # 스레드 안의 실패는 저절로 종료 코드가 안 됨 — 모아서 끝에 실패로
            errors.append(f"{type(error).__name__}: {error}")
        finally:
            results.extend(mine)
    threads = [threading.Thread(target=loop, args=(i,)) for i in range(workers)]
    for t in threads: t.start()
    for t in threads: t.join()
    if errors or not results:
        raise SystemExit(f"부하 실패 {len(errors)}/{workers} (성공 {len(results)}건): {errors[:1]}")
    print(json.dumps({"ms": results}))
'''


def docker(*args: str, check: bool = True, **kwargs) -> subprocess.CompletedProcess:
    return subprocess.run(["docker", *args], capture_output=True, text=True, encoding="utf-8",
                          errors="replace", check=check, **kwargs)


def pct(values: list[float], q: float) -> float:
    ordered = sorted(values)
    return ordered[max(0, min(len(ordered) - 1, round(q * len(ordered) + 0.5) - 1))]


def stamp(text: str) -> float:
    """Docker의 나노초 시각 → 유닉스 초"""
    head, _, rest = text.rstrip("Z").partition(".")
    return datetime.fromisoformat(head + "+00:00").timestamp() + float("0." + (rest or "0"))


def start(image: str, models: Path) -> float:
    """서버 컨테이너를 켜고 켜는 시간(초)을 돌려줌"""
    docker("rm", "-f", SERVER, check=False)
    docker("run", "-d", "--name", SERVER, "--memory", "512m", "--cpuset-cpus", "0,1",
           "--mount", f"type=bind,src={models},dst={MOUNT},readonly", "-e", f"CATBOOST_API_TOKEN={TOKEN}", image)
    for _ in range(600):
        logs = docker("logs", "--timestamps", SERVER)
        ready = [line for line in (logs.stdout + logs.stderr).splitlines() if "Application startup complete" in line]
        if ready:
            break
        if docker("inspect", "-f", "{{.State.Running}}", SERVER).stdout.strip() != "true":
            raise SystemExit("컨테이너가 꺼짐:\n" + (logs.stdout + logs.stderr)[-2000:])
        time.sleep(0.1)
    else:
        raise SystemExit("60초 안에 안 켜짐")
    started = docker("inspect", "-f", "{{.State.StartedAt}}", SERVER).stdout.strip()
    for _ in range(100):  # "startup complete" 바로 뒤에 소켓이 열림
        probe = docker("exec", SERVER, "python", "-c",
                       "import json,urllib.request as u; assert json.load(u.urlopen('http://127.0.0.1:8091/health'))['ok']",
                       check=False)
        if probe.returncode == 0:
            return stamp(ready[0].split()[0]) - stamp(started)
        time.sleep(0.1)
    raise SystemExit("/health가 ok가 아님 — 모델 폴더 확인")


def client(image: str, mode: str, workers: int = 1, seconds: float = 0) -> dict:
    done = docker("run", "--rm", "-i", "--network", f"container:{SERVER}", "--cpuset-cpus", "2,3",
                  "--entrypoint", "python", image, "-", mode, str(workers), str(seconds), input=CLIENT, check=False)
    if done.returncode:  # 한 건이라도 실패하면 숫자를 내지 않음
        raise SystemExit(f"요청 보내는 쪽 실패 ({mode}):\n{done.stderr.strip()[-1500:]}")
    return json.loads(done.stdout)


def cgroup() -> dict[str, float]:
    text = docker("exec", SERVER, "sh", "-c",
                  "cd /sys/fs/cgroup; echo current $(cat memory.current); echo peak $(cat memory.peak); "
                  "grep inactive_file memory.stat; grep usage_usec cpu.stat; grep oom_kill memory.events").stdout
    return {name: float(value) for name, value in (line.split() for line in text.splitlines())}


def used_mib(row: dict[str, float]) -> float:
    return (row["current"] - row["inactive_file"]) / 1048576


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--image", required=True)
    parser.add_argument("--models", required=True)
    parser.add_argument("--starts", type=int, default=10)
    parser.add_argument("--seconds", type=float, default=30)
    parser.add_argument("--workers", default="2,16", help="부하의 동시 수 (api는 동시 2로 부름)")
    parser.add_argument("--out", help="결과 JSON 파일")
    args = parser.parse_args()
    models = Path(args.models).resolve()
    try:
        boots, firsts, later = [], {"c1_mae": [], "w4_mae": []}, []
        for _ in range(args.starts):
            boots.append(start(args.image, models))
            got = client(args.image, "first")
            for key, ms in got["first"].items():
                firsts[key].append(ms)
            later += got["later"]
        start(args.image, models)
        time.sleep(15)
        idle = used_mib(cgroup())
        loads = []
        for workers in (int(x) for x in args.workers.split(",")):
            before = cgroup()
            memory, cpu_points = [], []
            with ThreadPoolExecutor(1) as pool:  # 결과가 커서 끝날 때까지 계속 읽어야 함 — client()를 다른 스레드에서
                running = pool.submit(client, args.image, "load", workers, args.seconds)
                while not running.done():
                    point = cgroup()
                    memory.append(used_mib(point))
                    cpu_points.append((time.monotonic(), point["usage_usec"]))
                    time.sleep(1)
                samples = running.result()["ms"]
            after = cgroup()
            # CPU %는 요청이 실제로 돌던 구간(앞뒤 컨테이너 켜고 끄는 시간을 뺌)에서
            rates = [(b[1] - a[1]) / (b[0] - a[0]) / 1e4 for a, b in zip(cpu_points, cpu_points[1:])]
            loads.append({
                "workers": workers,
                "requests": len(samples),
                "per_second": len(samples) / args.seconds,
                "p50_ms": pct(samples, 0.5),
                "p95_ms": pct(samples, 0.95),
                "memory_max_mib": max(memory),
                "cpu_percent_median": statistics.median([r for r in rates if r > 5] or [0]),
                "cpu_percent_max": max(rates or [0]),
                "cpu_ms_per_request": (after["usage_usec"] - before["usage_usec"]) / 1000 / max(1, len(samples)),
            })
        end = cgroup()
        size = docker("image", "ls", args.image, "--format", "{{.Size}}").stdout.strip()
        result = {
            "image": args.image,
            "image_size": size,
            "starts": args.starts,
            "boot_s_median": statistics.median(boots),
            "boot_s_max": max(boots),
            "first_ms": {k: {"median": statistics.median(v), "max": max(v)} for k, v in firsts.items()},
            "later_ms": {"p50": pct(later, 0.5), "p95": pct(later, 0.95)},
            "memory_idle_mib": idle,
            "memory_peak_mib": end["peak"] / 1048576,
            "oom_kills": end["oom_kill"],
            "load": loads,
        }
    finally:
        docker("rm", "-f", SERVER, check=False)
    text = json.dumps(result, ensure_ascii=False, indent=1)
    print(text)
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

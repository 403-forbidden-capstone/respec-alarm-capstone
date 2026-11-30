"""시험용 가짜 모델 — 진짜 .cbm(깃 · CI에 없음) 없이 이미지가 모델을 읽고 예측하는지 확인하는 데만 씀.

  python make_test_models.py <빈 폴더>   → c1_mae.cbm · w4_mae.cbm (칸 이름 · 순서 · 종류는 진짜와 같고 값은 의미 없음)

CatBoost가 설치된 곳(예측 이미지 안)에서 돌림. 운영 모델 폴더에는 절대 두지 않음.
"""
import itertools
import sys
from pathlib import Path

from catboost import CatBoostRegressor, Pool

NAMES = {
    "c1_mae": ["weekday_code", "평토일구분코드", "휴일종류코드", "연령코드"],
    "w4_mae": ["weekday_code", "평토일구분코드", "휴일종류코드", "previous_day_target_minutes", "연령코드"],
}


def rows(key: str) -> tuple[list[list], list[float]]:
    x, y = [], []
    for weekday, kind, holiday, age in itertools.product(range(7), "123", ["1", "2", "__MISSING__"], "1234"):
        row = [str(weekday), kind, holiday, age]
        minutes = 30 + weekday * 3 + int(kind) * 5 + int(age) * 2
        if key == "w4_mae":
            previous = 10 + (weekday * 17 + int(age) * 31) % 230
            row.insert(3, float(previous))
            minutes = (minutes + previous) / 2
        x.append(row)
        y.append(float(minutes))
    return x, y


def make(folder: Path, *, iterations: int = 30) -> None:
    existing = [f"{key}.cbm" for key in NAMES if (folder / f"{key}.cbm").exists()]
    if existing:  # 진짜 모델 폴더를 잘못 줘도 깃에 없는 원본을 덮어쓰지 않게
        raise SystemExit(f"{folder}에 이미 모델이 있어 만들지 않음: {', '.join(existing)}")
    folder.mkdir(parents=True, exist_ok=True)
    for key, names in NAMES.items():
        x, y = rows(key)
        categorical = [i for i, name in enumerate(names) if name != "previous_day_target_minutes"]
        model = CatBoostRegressor(
            iterations=iterations, depth=4, loss_function="MAE", random_seed=1,
            thread_count=1, verbose=False, allow_writing_files=False,
        )
        model.fit(Pool(x, y, cat_features=categorical, feature_names=names))
        model.save_model(str(folder / f"{key}.cbm"))


if __name__ == "__main__":
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    make(Path(sys.argv[1]), iterations=int(sys.argv[2]) if len(sys.argv) > 2 else 30)
    print("made", ", ".join(NAMES), "in", sys.argv[1])

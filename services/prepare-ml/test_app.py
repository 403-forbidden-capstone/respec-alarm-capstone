"""예측 이미지 안에서 도는 시험: 가짜 모델로 읽기 · 데우기 · 판 이름 · 응답.

  docker run --rm -v "$PWD:/tests:ro" -e PYTHONPATH=/app:/tests -e PYTHONSAFEPATH=1 -e CATBOOST_API_TOKEN=ci-only \
    --entrypoint python <이미지> /tests/test_app.py

CatBoost · FastAPI가 있어야 해서 이미지 안에서 돌림 (진짜 .cbm은 필요 없음 — make_test_models.py).
PYTHONSAFEPATH=1이 없으면 /tests의 app.py(마운트한 레포 것)를 불러와 이미지의 코드를 검사하지 못함 — 첫 시험이 잡음.
"""
import hashlib
import importlib
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException, Response

import make_test_models

TOKEN = "test-only"
C1 = {"weekday_code": "2", "평토일구분코드": "1", "휴일종류코드": "__MISSING__", "연령코드": "2"}


def load_app(folder: Path):
    """모델 폴더를 바꿔 app을 새로 불러옴 (app은 불러올 때 모델을 읽음)"""
    with patch.dict(os.environ, {"CATBOOST_MODEL_DIR": str(folder), "CATBOOST_API_TOKEN": TOKEN}):
        os.environ.pop("SURVEY_V2_MODEL_PATH", None)
        sys.modules.pop("app", None)
        return importlib.import_module("app")


def health(app) -> tuple[int, dict]:
    response = Response()
    body = app.health(response)
    return response.status_code or 200, body


class AppTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.folder = Path(cls.temp.name) / "v9_test"
        make_test_models.make(cls.folder)
        cls.hashes = {
            key: hashlib.sha256((cls.folder / f"{key}.cbm").read_bytes()).hexdigest()[:8]
            for key in ("c1_mae", "w4_mae")
        }
        cls.app = load_app(cls.folder)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_the_app_under_test_is_the_one_baked_into_the_image(self):
        if Path("/app/app.py").exists():
            self.assertEqual(Path(self.app.__file__), Path("/app/app.py"))

    def test_health_names_the_version_by_folder_and_file_hash(self):
        status, body = health(self.app)
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(body["versions"], {k: f"v9_test@{h}" for k, h in self.hashes.items()})
        self.assertEqual(body["version"], f"v9_test@{self.hashes['c1_mae']}+{self.hashes['w4_mae']}")

    def test_predict_answers_with_the_version_of_the_model_used(self):
        for model, features in (
            ("c1_mae", C1),
            ("w4_mae", {**C1, "previous_day_target_minutes": 60}),
        ):
            with self.subTest(model=model):
                body = self.app.PredictRequest(model=model, features=features)
                out = self.app.predict(body, x_api_key=TOKEN)
                self.assertEqual(out["version"], f"v9_test@{self.hashes[model]}")
                self.assertEqual(out["model"], model)
                self.assertTrue(10 <= out["minutes"] <= 240)
        with self.assertRaises(HTTPException) as raised:
            self.app.predict(self.app.PredictRequest(model="c1_mae", features={}), x_api_key=TOKEN)
        self.assertEqual(raised.exception.status_code, 422)

    def test_models_are_warmed_up_once_while_loading(self):
        calls = []
        from catboost import CatBoostRegressor

        real = CatBoostRegressor.predict

        def counting(model, data, *args, **kwargs):
            calls.append(len(data[0]))
            return real(model, data, *args, **kwargs)

        with patch.object(CatBoostRegressor, "predict", counting):
            load_app(self.folder)
        self.assertEqual(sorted(calls), [4, 5])  # C1(칸 4) · W4(칸 5) 한 번씩

    def test_a_model_that_loads_but_cannot_predict_is_not_ready(self):
        from catboost import CatBoostRegressor

        with patch.object(CatBoostRegressor, "predict", side_effect=RuntimeError("boom")):
            app = load_app(self.folder)
        status, body = health(app)
        self.assertEqual(status, 503)
        self.assertFalse(body["ok"])
        self.assertIsNone(body["version"])
        self.assertEqual(sorted(app.LOAD_ERRORS), ["c1_mae", "w4_mae"])

    def test_making_fake_models_never_overwrites_existing_files(self):
        before = (self.folder / "c1_mae.cbm").read_bytes()
        with self.assertRaises(SystemExit):
            make_test_models.make(self.folder)
        self.assertEqual((self.folder / "c1_mae.cbm").read_bytes(), before)

    def test_empty_folder_is_not_ready_and_has_no_version(self):
        with tempfile.TemporaryDirectory() as empty:
            status, body = health(load_app(Path(empty)))
        self.assertEqual(status, 503)
        self.assertEqual((body["version"], body["versions"]), (None, {}))


if __name__ == "__main__":
    unittest.main()

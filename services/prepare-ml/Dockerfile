FROM python:3.11-slim

WORKDIR /app
COPY requirements.txt requirements-catboost.txt ./
# 설치와 정리를 한 RUN에 — 층을 나누면 지운 파일이 아래 층에 그대로 남아 이미지가 안 줄어듦.
# catboost는 --no-deps: 그림 라이브러리(matplotlib · plotly · graphviz와 그 의존성)를 안 끌고 옴. 실행에 필요한 것은 requirements.txt.
# numpy · pandas · scipy 안의 tests 폴더는 실행에 안 씀. 마지막 import는 빠진 의존성이 있으면 빌드가 여기서 실패하게.
RUN pip install --no-cache-dir -r requirements.txt \
 && pip install --no-cache-dir --no-deps -r requirements-catboost.txt \
 && cd /usr/local/lib/python3.11/site-packages \
 && find numpy pandas scipy -type d -name tests -prune -exec rm -rf {} + \
 && cd /app \
 && python -c "import catboost, scipy.sparse"
COPY app.py survey_v2_model.py ./

# Ship application code only. Provision C1/W4 .cbm artifacts on the host and
# mount /app/models/v4_age_only read-only at runtime (no binaries in GHCR/Git).
ENV CATBOOST_MODEL_DIR=/app/models/v4_age_only PORT=8091
EXPOSE 8091

# A running Uvicorn process is not enough: both models must load successfully.
# The Python standard library is available in the image; no curl dependency.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD python -c "import json,os,urllib.request; response=urllib.request.urlopen('http://127.0.0.1:'+os.environ.get('PORT','8091')+'/health',timeout=3); assert json.load(response).get('ok') is True" || exit 1

CMD ["sh", "-c", "exec uvicorn app:app --host 0.0.0.0 --port ${PORT:-8091}"]

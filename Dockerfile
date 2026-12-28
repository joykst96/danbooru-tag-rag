# danbooru-tags-rag 배포 이미지 (CPU 추론)
# 모델/LanceDB/CSV/.env 는 이미지에 굽지 않고 볼륨 마운트한다.
FROM python:3.12-slim

# uv 설치. 판을 고정한다: latest 는 새 판이 나올 때마다 아래 의존성 레이어의 캐시를 깬다
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /uvx /bin/

WORKDIR /app

# 의존성 메타만 먼저 복사해 레이어 캐시 활용
COPY pyproject.toml uv.lock ./

# uv.lock 에 적힌 버전 그대로 시스템 파이썬(/usr/local)에 설치한다. --locked: lock 이 pyproject 와 맞지 않으면 빌드가 실패한다.
# --no-cache: 받은 휠을 이미지에 남기지 않는다(약 1.9GB).
# torch·torchvision 은 pyproject 의 tool.uv.sources 에 따라 CPU 휠이다. 버전을 올리는 방법은 MAINTENANCE.md "패키지 버전 갱신".
ENV UV_LINK_MODE=copy
RUN UV_PROJECT_ENVIRONMENT=/usr/local uv sync --locked --no-cache --no-dev --no-install-project --inexact

# 애플리케이션 코드
COPY core/ ./core/
COPY index.html ./
COPY web/ ./web/

# 생성 로그 build.commit 용(이미지 안에는 .git 이 없다). 코드 COPY 뒤에 둬서 의존성 레이어 캐시를 깨지 않는다.
# 넘기지 않으면 unknown 이고, 로그의 build.code_sha(core/*.py 해시)로 코드를 식별한다.
ARG GIT_COMMIT=unknown
ENV GIT_COMMIT=$GIT_COMMIT

# 런타임 환경: CPU 임베딩 강제, 데이터 경로는 마운트 위치로
ENV EMBEDDING_DEVICE=cpu \
    DATA_DIR=/app/data \
    MODELS_DIR=/app/models \
    PYTHONUNBUFFERED=1

EXPOSE 3333

# uvicorn 단일 프로세스(reload 끔). 워커 늘리면 인메모리 로그/캐시 분산되니 1로.
CMD ["python", "-m", "core.api"]

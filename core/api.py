"""
API 모듈 (배포용)

- 정적 파일 서빙: index.html(루트 UI), danbooru-tags.csv(태그 호버 설명)
- /api/generate      : 기본 모드. structured 파이프라인(core/pipeline_structured.py)을 NDJSON 스트림으로 응답
                       매뉴얼 모드(core/pipeline_manual.py)의 두 단계도 이 경로의 candidates_only / picked 로 받는다
- /api/expand        : 장면 채우기. 입력을 구체적인 한국어 장면 묘사로 다시 써서 돌려준다(태그는 만들지 않는다)
- /api/generate_split: 고급(분할) 모드. 인물칸 N + 배경칸 1 (core/pipeline_split.py)
- /api/direct_search : 단일 쿼리 벡터검색 (카테고리 지정 가능)

응답 필드명은 UI(index.html)가 기대하는 형태로 매핑한다:
    ko_units / person_units / keywords / final_prompt(쉼표문자열) / suspicious_tags / english_prompt

스트림의 줄마다 화면 문구를 고르는 code(와 params)가 실린다. 화면은 이것으로 web/locales 의 "server.<code>" 문구를 쓴다.
status·message 의 한국어 문구는 로그를 읽거나 API 를 직접 부르는 쪽을 위한 것이고, 화면은 모르는 code 일 때만 쓴다.

생성 스트림의 마지막 줄에는 그 요청의 리포트(report)가 실린다(_report_event). 리포트를 따로 조회하는 API는 없다.
"""

import gzip
import json
import logging
import os
import random
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse, FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .embeddings import EmbeddingManager
from . import search as search_mod
from .pipeline_structured import stream_structured_pipeline, strip_weight_syntax
from .pipeline_creative import stream_creative_pipeline, expand
from .pipeline_nl_only import stream_nl_only_pipeline
from .pipeline_manual import stream_candidates, stream_picked
from .pipeline_split import stream_split_pipeline, CharBlock
from . import genlog, i18n
from .exceptions import LLMError
from .config import (
    PROJECT_ROOT, TAGS_CSV_PATH, DEFAULT_TOP_K, CATEGORY_LABELS,
    MAIN_VARIANT, GEMMA2_LOCAL_NAME, EXPAND_SEPARATE_QUEUE, GEN_CONCURRENCY,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

# 인덱스는 config.MAIN_VARIANT(sim) 하나 (tag-embedding 벤치 실측, config.py 참고).

# ---------------------------------------------------------------------------
# 생성 요청 줄 세우기 (동시 GEN_CONCURRENCY 개, 기본 1) + 실시간 대기열
# ---------------------------------------------------------------------------
# LLM 서버 하나를 모두가 나눠 쓴다. 정한 수까지만 동시에 돌리고, 나머지에게는 대기번호를 실시간으로 보여줘
# 사용자가 새로고침 대신 기다리게 한다. 단일 프로세스/워커라 프로세스 내 변수로 충분
# (Redis 불필요). direct_search 는 가벼우므로 큐에 안 태운다.
#
# 티켓 방식: 도착 시 번호를 받아 open 에 넣고, 끝나거나 떠나면 뺀다. open 에서 나보다 앞 번호가 limit 개보다
# 적으면 내 차례다. 앞 번호 수는 줄기만 하므로 순서와 동시 limit 개가 함께 지켜진다.
#
# 생성 동시 2건(GEN_CONCURRENCY=2, x300 실측 2026-12-26, 벤치 gen_test/e18_queue): 보통 2건이 40.6 → 32.9초에 끝나지만
#   한 건은 20 → 33초로 느려져 평균 완료 시간은 같다. 긴 것끼리 겹치면 LLM 컨텍스트 합계 8192 를 넘어 HTTP 500 이 난다
#   → 2 이상으로 올리려면 LLM 서버의 컨텍스트를 먼저 늘린다(llama.cpp `-c 16384`). 그래서 기본은 1.
#
# 줄은 두 개다(2026-11-26): 생성 줄(generate, generate_split)과 장면 채우기 줄(expand). 채우기 줄은 동시 1개.
# 채우기는 2초짜리라 생성(10~40초) 뒤에 세우면 기다리는 시간이 대부분이다. 나누면 LLM 에 "생성 1 + 채우기 1"이 같이 들어간다.
#   x300 실측(벤치 gen_test/e18_queue, 채우기가 쉬지 않고 들어오는 최악): 생성 10.7 → 15.2초, 긴 생성(조각 22~30) 약 37 → 56초,
#   채우기 2.0 → 3.9초(긴 생성의 선택 단계와 겹치면 드물게 20초). 오류 0. 겹친 채우기 1건당 생성 +1.3초쯤.
#   채우기를 2건 이상 동시에 넣는 것, 고급 모드와 겹치는 것은 재지 않았다 → 채우기 줄도 동시 1개로 둔다.
# 같은 IP 중복 차단(_active_ips)은 두 줄이 같이 쓴다. 한 사람이 생성과 채우기를 동시에 돌리지는 못한다(남의 생성 뒤에서 안 기다릴 뿐).
# 환경변수 EXPAND_SEPARATE_QUEUE=off 면 채우기도 생성 줄에 선다(11-26 이전 동작, 재배포 없이 되돌리는 용도).
import asyncio as _asyncio
import time as _time

_gen_lock = _asyncio.Lock()           # 번호 발급·IP 등록 보호 (두 줄이 같이 쓴다)
_active_ips: set[str] = set()          # 큐 대기 또는 처리 중인 클라이언트 IP


class _Queue:
    """줄 하나. open = 기다리거나 처리 중인 번호, limit = 동시에 처리할 수."""
    def __init__(self, limit: int):
        self.limit, self.last, self.open = limit, 0, set()


# 아래 함수들은 줄을 인자로 받고, 안 주면 생성 줄이다.
_GEN_QUEUE = _Queue(GEN_CONCURRENCY)
_EXPAND_QUEUE = _Queue(1)


def _ms_since(t: float) -> int:
    """생성 로그 timing_ms 용 경과 시간(ms)."""
    return int((_time.monotonic() - t) * 1000)


def _split_input_summary(req) -> str:
    """분할입력을 생성 로그 input 용 한 줄 요약으로. 형식은 v1 로그와 같다(기존 분석 스크립트가 이 형식을 읽는다)."""
    char_lines = []
    for c in req.characters:
        parts = []
        if c.is_original:
            parts.append("[오리지널]")
        elif c.is_passthrough:
            parts.append("[패스스루]")
            if c.series.strip():
                parts.append(f"[{c.series.strip()}]")
            if c.name.strip():
                parts.append(c.name.strip())
        else:
            if c.series.strip():
                parts.append(f"[{c.series.strip()}]")
            if c.name.strip():
                parts.append(c.name.strip())
        if c.desc.strip():
            parts.append(f"- {c.desc.strip()}")
        if parts:
            char_lines.append(" ".join(parts))
    summary = " / ".join(char_lines)
    if req.background.strip():
        summary += f" / 배경: {req.background.strip()}"
    return summary


def _client_ip(request) -> str:
    """실제 클라이언트 IP. 프록시(Cloudflare Tunnel/nginx) 뒤이므로 헤더 우선.
    CF-Connecting-IP → X-Forwarded-For(첫 IP) → request.client.host 순."""
    h = request.headers
    cf = h.get("cf-connecting-ip")
    if cf:
        return cf.strip()
    xff = h.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


async def _try_register_ip(ip: str) -> bool:
    """IP를 활성 집합에 등록. 이미 있으면(동일 IP 큐/처리 중) False=거절."""
    async with _gen_lock:
        if ip in _active_ips:
            return False
        _active_ips.add(ip)
        return True


async def _release_ip(ip: str) -> None:
    async with _gen_lock:
        _active_ips.discard(ip)


async def _take_ticket(q: _Queue = _GEN_QUEUE) -> int:
    async with _gen_lock:
        q.last += 1
        q.open.add(q.last)
        return q.last


def _ahead(my: int, q: _Queue = _GEN_QUEUE) -> int:
    """티켓 my 앞에 남은 인원(처리 중 포함, 떠난 번호 제외)."""
    return sum(1 for t in q.open if t < my)


def _waiting_count(my: int, q: _Queue = _GEN_QUEUE) -> int:
    """티켓 my 기준 대기 인원(자기 포함). 앞에 아무도 없으면 1(바로 나)."""
    return _ahead(my, q) + 1


def _leave_queue(my: int, q: _Queue = _GEN_QUEUE) -> None:
    """요청이 끝날 때(성공·실패·연결끊김, 차례 전이든 후든) 부른다. await 가 없어서 취소되는 중에도 반드시 끝난다."""
    q.open.discard(my)


def _error_event(e: BaseException, record: dict | None = None) -> str:
    """
    파이프라인 예외 → 클라이언트 오류 이벤트(NDJSON 한 줄). 예전에는 예외를 다시 던져 스트림이 그냥 끊겼다.
    record 가 있으면 거기까지의 리포트를 같이 싣는다(오류 이벤트가 스트림의 마지막 줄이라 따로 보낼 자리가 없다).
    """
    if isinstance(e, LLMError):
        code, msg = "llm_failed", "LLM 처리에 실패했습니다. 입력이 너무 길거나 서버가 바쁠 수 있습니다. 입력을 줄이거나 잠시 뒤 다시 시도해 주세요."
    else:
        code, msg = "generate_failed", "생성 중 오류가 발생했습니다. 잠시 뒤 다시 시도해 주세요."
    ev = {"status": "error", "code": code, "reason": type(e).__name__, "message": msg, "data": {}}
    if record:
        ev["report"] = genlog.public_report(record)
    return json.dumps(ev, ensure_ascii=False) + "\n"


def _report_event(record: dict) -> str:
    """
    생성 리포트 이벤트(NDJSON 한 줄). 생성이 끝난 요청의 응답 스트림 맨 끝에 한 번만 보낸다.

    리포트를 주는 길은 이것 하나다. 일부러 이렇게 둔다:
      - 리포트를 돌려주는 엔드포인트를 만들지 않는다(요청 id·쿼리스트링으로 조회하는 길이 없어야 한다).
      - 서버는 리포트를 메모리에 보관하지 않는다. 방금 만든 레코드를 그 요청의 스트림에 쓰고 끝이다.
      - 내용은 요청 본문·쿼리와 무관하게 정해진다(genlog.public_report 허용 목록).
    그래서 남의 리포트를 받을 방법이 없고, 자기 것도 이 응답을 놓치면 다시 받을 수 없다.
    """
    return json.dumps({"status": "완료", "code": "done", "data": {}, "report": genlog.public_report(record)},
                      ensure_ascii=False) + "\n"


async def _wait_for_turn(my: int, q: _Queue = _GEN_QUEUE):
    """티켓 my 차례가 올 때까지 대기번호를 실시간 yield (generate/generate_split 은 생성 줄, expand 는 채우기 줄)."""
    notified = None
    while (ahead := _ahead(my, q)) >= q.limit:
        if ahead != notified:
            notified = ahead
            yield json.dumps(
                {"status": f"대기 중... 앞에 {ahead}명", "code": "queue", "params": {"n": ahead}, "data": {}},
                ensure_ascii=False,
            ) + "\n"
        await _asyncio.sleep(0.8)


# 콘솔 로그를 HTTP 로 돌려주던 /api/logs(인메모리 버퍼)는 2026-11-18 에 없앴다. 콘솔 로그에는 모든 사용자의
# 입력·최종 태그·자연어가 찍히는데, 인증 없이 열려 있어서 주소만 알면 남의 생성 내용을 볼 수 있었다.
# 로그는 서버에서 본다: 콘솔은 `docker compose logs`, 생성 기록은 logs/generations-*.jsonl(로그 뷰어). 다시 만들지 않는다.
logging.getLogger("core").setLevel(logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info(f"임베딩 모델 프리로드 중... (embedding={GEMMA2_LOCAL_NAME}, variant={MAIN_VARIANT})")
    EmbeddingManager.get_model()
    try:
        search_mod.get_tagset(MAIN_VARIANT)
        search_mod.get_tag_rows(MAIN_VARIANT)   # structured 어휘 일치용 (첫 요청 지연 방지)
        if search_mod._SEARCH_BACKEND != "lancedb":
            search_mod.get_vector_matrix(MAIN_VARIANT)   # 메모리 행렬 검색용 벡터 (첫 요청 지연 방지)
    except Exception as e:
        logger.warning(f"태그집합 프리로드 실패(첫 요청 시 재시도): {e}")
    logger.info("준비 완료")
    yield


app = FastAPI(title="Danbooru RAG", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# 요청 스키마
# ---------------------------------------------------------------------------
class PickedUnitIn(BaseModel):
    kind: str = Field(default="unit", pattern="^(character|unit)$")
    ko: str = Field(max_length=500)
    en: str = Field(default="", max_length=500)
    cands: list[str] = Field(default_factory=list, max_length=100, description="화면에 있던 후보 태그 이름. 로그·리포트에만 쓴다")
    tags: list[str] = Field(default_factory=list, max_length=100, description="고른 태그. DB 에 없는 것은 버린다")
    phrase: str | None = Field(default=None, max_length=500, description="태그 대신 넣을 영어 구")
    removed: bool = Field(default=False, description="뺀 조각: 태그와 자연어 모두에 넣지 않는다")


class PickedIn(BaseModel):
    girls: int = Field(default=0, ge=0, le=6)
    boys: int = Field(default=0, ge=0, le=6)
    others: int = Field(default=0, ge=0, le=6)
    no_humans: bool = False
    people_edited: bool = Field(default=False, description="분해가 센 인원을 사용자가 고쳤는가")
    units: list[PickedUnitIn] = Field(default_factory=list, max_length=200)


class GenerateRequest(BaseModel):
    prompt: str = Field(description="한국어 프롬프트")
    nl_temperature: float | None = Field(
        default=None, description="자연어 온도. None 이면 톤별 권장값(분해·선택은 항상 0)"
    )
    search_categories: list[int] | None = Field(
        default=None, description="검색 풀 카테고리(고급). None/빈값이면 일반(cat0)만"
    )
    nl_tone: str | None = Field(
        default=None,
        description="자연어 톤: rich/plain. None이면 rich. 단어형 보조출력: phrase",
    )
    include_phrases: bool = Field(
        default=True,
        description="최종 태그에 DB 밖 영어 구(선택 단계가 맞는 태그를 못 찾아 낸 구)를 넣을지. 자연어에는 영향 없음",
    )
    creative: bool = Field(
        default=False,
        description="창작 모드: 짧거나 막연한 입력을 구체적인 장면 묘사로 다시 쓴 뒤 기본 파이프라인에 넣는다. "
                    "화면은 2026-11-26 부터 /api/expand(장면 채우기)를 쓰고 이 플래그를 보내지 않는다. API 호환용으로 남긴다",
    )
    nl_only: bool = Field(
        default=False,
        description="자연어만: 분해·태그 검색·선택을 건너뛰고 입력에서 바로 자연어 프롬프트만 만든다(pipeline_nl_only). "
                    "이미 태그를 갖고 있고 자연어만 필요한 입력용. 태그는 비어서 나간다. creative 와 같이 오면 이쪽이 우선한다",
    )
    expand_id: str | None = Field(
        default=None, max_length=32,
        description="이 입력이 장면 채우기(/api/expand)를 거쳐 온 것이면 그 요청의 id. 로그에만 남는다"
                    "(사용자가 그 뒤에 고쳐 썼을 수 있다). 처리에는 쓰지 않는다",
    )
    candidates_only: bool = Field(
        default=False,
        description="매뉴얼 모드 1단계: 분해와 후보 검색까지만 하고 조각별 후보를 돌려준다(pipeline_manual)",
    )
    picked: PickedIn | None = Field(
        default=None,
        description="매뉴얼 모드 2단계: 사용자가 고른 것. 태그를 확정하고 자연어를 만든다. 있으면 다른 모드 플래그보다 우선한다",
    )
    candidates_id: str | None = Field(
        default=None, max_length=32,
        description="2단계가 이어받은 요청의 id(1단계, 또는 \"직접 고치기\"를 누른 자동 생성). 로그에만 남는다",
    )


class ExpandRequest(BaseModel):
    prompt: str = Field(default="", description="한국어 프롬프트. 비어 있으면 무작위 장면을 만든다")


class DirectSearchRequest(BaseModel):
    query: str = Field(description="직접 검색할 단어")
    variant: str = Field(default=MAIN_VARIANT)
    top_k: int = Field(default=DEFAULT_TOP_K)
    threshold: float = Field(default=0.0)
    categories: list[int] | None = Field(default=None)


class CharBlockIn(BaseModel):
    name: str = Field(default="", description="캐릭터명(옵션)")
    series: str = Field(default="", description="작품명(옵션)")
    desc: str = Field(default="", description="캐릭터묘사(한국어)")
    is_original: bool = Field(default=False, description="오리지널 캐릭터(작품/캐릭터 검색 skip)")
    is_passthrough: bool = Field(default=False, description="패스스루(신규 캐릭터): DB 검색 skip, 입력 이름을 NL 핸들로 사용")


class GenerateSplitRequest(BaseModel):
    characters: list[CharBlockIn] = Field(default_factory=list, description="인물칸 목록")
    background: str = Field(default="", description="배경/공통요소(한국어)")
    nl_temperature: float | None = Field(
        default=None, description="자연어 온도. None 이면 톤별 권장값"
    )
    nl_tone: str | None = Field(
        default=None,
        description="자연어 톤: rich/plain. None이면 rich. 단어형 보조출력: phrase",
    )
    include_phrases: bool = Field(
        default=True,
        description="최종 태그에 DB 밖 영어 구를 넣을지(GenerateRequest 와 같음)",
    )


# ---------------------------------------------------------------------------
# /api/generate — structured 파이프라인 → NDJSON 스트림
# ---------------------------------------------------------------------------
@app.post("/api/generate")
async def generate(req: GenerateRequest, request: Request):
    client_ip = _client_ip(request)
    # 창작 모드·자연어만 모드는 같은 엔드포인트의 플래그다. 로그·콘솔에는 모드 "creative" / "nl_only" 로 남겨 기본 모드와 따로 센다.
    # 매뉴얼 모드는 요청이 둘이라 "candidates"(1단계)와 "manual"(2단계)로 나뉘어 남는다.
    mode = ("manual" if req.picked else "candidates" if req.candidates_only
            else "nl_only" if req.nl_only else "creative" if req.creative else "basic")

    async def stream():
        if not req.prompt.strip():
            yield json.dumps({"status": "오류", "code": "empty_input", "data": {}}, ensure_ascii=False) + "\n"
            return

        # 동일 IP가 이미 큐/처리 중이면 거절(자동화 연속요청 차단). 정상 UI는 동시요청 안 보냄.
        if not await _try_register_ip(client_ip):
            genlog.console_log_rejected(mode, client_ip)
            yield json.dumps(
                {"status": "rejected", "code": "duplicate_ip", "reason": "duplicate_ip",
                 "message": "동일 IP로 처리 중인 작업이 있습니다.", "data": {}},
                ensure_ascii=False,
            ) + "\n"
            return

        rid = genlog.new_request_id()
        t0 = _time.monotonic()
        my = await _take_ticket()
        genlog.console_log_request(mode, _waiting_count(my), req_id=rid)
        _final_tags: list[str] = []
        _nl_prompt: str = ""
        _trace: dict = {}
        _timing: dict = {"stages": {}}
        _logged = False
        _record: dict | None = None      # 파일에 남긴 레코드. 사용자 리포트의 원본

        def _log(status: str, err: BaseException | None = None) -> None:
            # 성공·실패·중단 모두 한 번만 파일에 남긴다. 실패·중단이면 거기까지의 단계만 담긴다.
            nonlocal _logged, _record
            if _logged:
                return
            _logged = True
            _timing["total"] = _ms_since(t0)
            _record = genlog.log_generation(
                user_input=req.prompt.strip(),
                final_tags=_final_tags,
                nl_prompt=_nl_prompt,
                mode=mode,
                req_id=rid,
                status=status,
                # picked 는 trace.units 에 같은 내용이 남으므로 요청에서는 뺀다
                request=req.model_dump(exclude={"picked"}),
                trace=_trace,
                timing_ms=_timing,
                error=err,
            )

        try:
            # 내 차례가 올 때까지 대기번호 실시간 표시
            async for w in _wait_for_turn(my):
                yield w
            _timing["queue"] = _ms_since(t0)
            t_turn = _time.monotonic()

            # 내 차례 — 단계별 스트리밍 (korean → english → final → nl). 창작 모드는 맨 앞에 expand 가 하나 더 온다.
            # 자연어만 모드는 nl 이벤트 하나만 온다(태그·키워드 이벤트 없음 → _final_tags 는 빈 채로 기록된다).
            _cats = set(req.search_categories) if req.search_categories else None
            if req.picked:
                _events = stream_picked(req.prompt, req.picked.model_dump(), nl_tone=req.nl_tone,
                                        nl_temperature=req.nl_temperature)
            elif req.candidates_only:
                _events = stream_candidates(req.prompt, search_categories=_cats)
            elif req.nl_only:
                _events = stream_nl_only_pipeline(req.prompt, nl_tone=req.nl_tone, nl_temperature=req.nl_temperature)
            else:
                _pipeline = stream_creative_pipeline if req.creative else stream_structured_pipeline
                _events = _pipeline(
                    req.prompt,
                    variant=MAIN_VARIANT,
                    generate_nl=True,
                    search_categories=_cats,
                    nl_tone=req.nl_tone,
                    nl_temperature=req.nl_temperature,
                    include_phrases=req.include_phrases,
                )
            async for ev in _events:
                stage = ev["stage"]
                d = ev["data"]
                _timing["stages"][stage] = _ms_since(t_turn)
                out: dict = {}
                if stage == "expand":
                    out["expanded_prompt"] = d["scene"]
                    _trace["expand"] = d                   # 다시 쓴 문장·시드·실패 여부. 파일 로그와 리포트에 남는다
                elif stage == "korean":
                    out["ko_units"] = d["ko_units"]
                    out["person_units"] = d["person_units"]
                    _trace["ko_units"] = d["ko_units"]
                elif stage == "english":
                    out["keywords"] = d["en_units"]
                    _trace["en_units"] = d["en_units"]
                elif stage == "candidates":
                    out["pick"] = d["pick"]
                    out["candidates_id"] = rid
                    _trace.update(d["trace"])
                elif stage == "final":
                    out["final_prompt"] = ", ".join(d["final_tags"])
                    out["suspicious_tags"] = d["hallucinated"]
                    _final_tags = d["final_tags"]          # 원본(언더스코어 포함) — genlog가 치환
                    _trace["hallucinated"] = d["hallucinated"]
                    if mode == "basic" and d.get("edit"):
                        out["edit"] = d["edit"]            # 자동 결과의 "직접 고치기"용 후보. 내용은 trace 와 겹쳐 로그에는 안 남긴다
                        out["candidates_id"] = rid
                    _trace.update(d.get("trace") or {})    # 이 이벤트로는 안 보낸다. 파일 로그와 스트림 끝의 리포트에만 실린다
                elif stage == "nl":
                    out["english_prompt"] = d["nl_prompt"]
                    _nl_prompt = d["nl_prompt"]

                # code 는 단계 이름. 매뉴얼 모드의 태그 확정은 문구가 달라 따로 둔다
                code = "picked" if req.picked and stage == "final" else stage
                yield json.dumps(
                    {"status": ev["status"], "code": code, "data": out}, ensure_ascii=False
                ) + "\n"

            _log("ok")
            genlog.console_log_generation(
                user_input=req.prompt.strip(),
                final_tags=_final_tags,
                nl_prompt=_nl_prompt,
                mode=mode,
                settings={
                    "톤": req.nl_tone or "rich",
                    "검색범위": req.search_categories or "일반(기본)",
                    "자연어온도": req.nl_temperature if req.nl_temperature is not None else "톤 기본",
                },
                req_id=rid,
            )
            if _record:
                yield _report_event(_record)   # 스트림의 마지막 줄 (기록·콘솔 출력이 끝난 뒤)
        except Exception as e:
            # 파이프라인 예외 — 콘솔과 파일(status=error)에 남기고, 클라이언트에는 오류 이벤트를 보낸 뒤 스트림을 정상 종료.
            genlog.console_log_error(mode, req.prompt.strip(), e, req_id=rid)
            if not isinstance(e, LLMError):
                logger.exception(f"파이프라인 예외 ({mode})")   # 코드 버그는 트레이스백을 남긴다
            _log("error", e)
            yield _error_event(e, _record)
        finally:
            # 여기까지 기록이 없으면 클라이언트 연결끊김 등으로 중단된 것(GeneratorExit/CancelledError).
            _log("aborted")
            # 성공/실패/연결끊김 무엇이든 큐가 막히지 않게 정리 (대기 중에 떠났으면 번호만 표시)
            _leave_queue(my)
            await _release_ip(client_ip)

    return StreamingResponse(
        stream(),
        media_type="application/x-ndjson",
        headers={
            "X-Accel-Buffering": "no",
            "Cache-Control": "no-cache",
        },
    )


# ---------------------------------------------------------------------------
# /api/expand — 장면 채우기: 입력을 구체적인 장면 묘사로 다시 써서 돌려준다 (NDJSON 스트림)
# ---------------------------------------------------------------------------
# 화면의 "장면 채우기" 버튼. 다시 쓴 문장을 입력칸에 넣어 주고, 사용자가 고친 뒤 기본 모드로 생성한다.
# 예전 창작 모드(creative 플래그)와 같은 확장 호출(pipeline_creative.expand)을 쓰고, 뒤쪽 파이프라인은 돌리지 않는다.
#   - 대기열은 생성과 따로다(채우기끼리만 순서대로, 동시 1개. 근거는 맨 위 대기열 주석). IP 중복 차단은 생성과 같이 쓴다.
#     줄을 서므로 응답도 대기번호를 보낼 수 있는 NDJSON 이다.
#   - 확장이 실패하면(fallback) 원문을 돌려주지 않고 오류 이벤트를 보낸다. 입력칸을 같은 글로 덮어쓰면 된 것처럼 보인다.
#   - 파일 로그에 mode="expand" 로 남는다(input=원문, trace.expand=다시 쓴 문장·시드). 태그·자연어는 비어 있다.
#     이어지는 생성 요청은 mode="basic" 이고 request.expand_id 로 이 레코드와 이어진다.
# 빈 입력으로 누르면 대신 넣는 말. 벤치 gen_test/e16_creative 의 O01 과 같은 문장이다(시드마다 장면이 잘 흩어짐).
EXPAND_EMPTY_INPUT = "랜덤 상황 만들어줘"


@app.post("/api/expand")
async def expand_scene(req: ExpandRequest, request: Request):
    client_ip = _client_ip(request)
    mode = "expand"

    async def stream():
        if not await _try_register_ip(client_ip):
            genlog.console_log_rejected(mode, client_ip)
            yield json.dumps(
                {"status": "rejected", "code": "duplicate_ip", "reason": "duplicate_ip",
                 "message": "동일 IP로 처리 중인 작업이 있습니다.", "data": {}},
                ensure_ascii=False,
            ) + "\n"
            return

        rid = genlog.new_request_id()
        t0 = _time.monotonic()
        # 어느 줄에 설지는 요청마다 본다(스위치를 끄면 생성 줄).
        q = _EXPAND_QUEUE if EXPAND_SEPARATE_QUEUE else _GEN_QUEUE
        my = await _take_ticket(q)
        genlog.console_log_request(mode, _waiting_count(my, q), req_id=rid)
        user_input = req.prompt.strip()
        _trace: dict = {}
        _timing: dict = {"stages": {}}
        _logged = False

        def _log(status: str, err: BaseException | None = None) -> None:
            nonlocal _logged
            if _logged:
                return
            _logged = True
            _timing["total"] = _ms_since(t0)
            genlog.log_generation(
                user_input=user_input, final_tags=[], nl_prompt="", mode=mode, req_id=rid, status=status,
                request=req.model_dump(), trace=_trace, timing_ms=_timing, error=err,
            )

        try:
            async for w in _wait_for_turn(my, q):
                yield w
            _timing["queue"] = _ms_since(t0)
            t_turn = _time.monotonic()

            text = strip_weight_syntax(user_input)
            ex = await expand(text or EXPAND_EMPTY_INPUT, random.randrange(1, 2**31 - 1))
            _timing["stages"]["expand"] = _ms_since(t_turn)
            _trace["expand"] = ex
            if ex["fallback"]:
                # expand 는 실패를 삼키고 원문을 돌려준다(창작 모드용 동작). 여기서는 실패로 알린다.
                _log("error")
                genlog.console_log_expand(user_input, "", req_id=rid, failed=True)
                yield json.dumps(
                    {"status": "error", "code": "expand_failed", "reason": "expand_failed",
                     "message": "장면을 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.", "data": {}},
                    ensure_ascii=False,
                ) + "\n"
                return
            _log("ok")
            genlog.console_log_expand(user_input, ex["scene"], req_id=rid)
            yield json.dumps(
                {"status": "장면 채우기 완료", "code": "expanded", "data": {"expanded_prompt": ex["scene"], "expand_id": rid}},
                ensure_ascii=False,
            ) + "\n"
        except Exception as e:
            genlog.console_log_error(mode, user_input, e, req_id=rid)
            logger.exception("장면 채우기 예외")
            _log("error", e)
            yield _error_event(e)
        finally:
            _log("aborted")
            _leave_queue(my, q)
            await _release_ip(client_ip)

    return StreamingResponse(
        stream(),
        media_type="application/x-ndjson",
        headers={"X-Accel-Buffering": "no", "Cache-Control": "no-cache"},
    )


@app.post("/api/generate_split")
async def generate_split(req: GenerateSplitRequest, request: Request):
    """분할입력(고급) — 인물칸 N + 배경칸 1. 큐는 /api/generate 와 공유."""
    client_ip = _client_ip(request)

    async def stream():
        blocks = [
            CharBlock(name=c.name, series=c.series, desc=c.desc, is_original=c.is_original, is_passthrough=c.is_passthrough)
            for c in req.characters
        ]
        has_char = any(
            b.name.strip() or b.series.strip() or b.desc.strip() for b in blocks
        )
        if not has_char and not req.background.strip():
            yield json.dumps({"status": "오류", "code": "empty_input", "data": {}}, ensure_ascii=False) + "\n"
            return

        # 동일 IP 큐/처리 중이면 거절(자동화 차단). 큐는 generate 와 공유하므로 IP 집합도 공유.
        if not await _try_register_ip(client_ip):
            genlog.console_log_rejected("split", client_ip)
            yield json.dumps(
                {"status": "rejected", "code": "duplicate_ip", "reason": "duplicate_ip",
                 "message": "동일 IP로 처리 중인 작업이 있습니다.", "data": {}},
                ensure_ascii=False,
            ) + "\n"
            return

        rid = genlog.new_request_id()
        t0 = _time.monotonic()
        my = await _take_ticket()
        genlog.console_log_request("split", _waiting_count(my), req_id=rid)
        _final_tags: list[str] = []
        _nl_prompt: str = ""
        _err_input: str = f"{len(req.characters)}인물" + (" +배경" if req.background.strip() else "")
        _trace: dict = {"characters": []}
        _timing: dict = {"stages": {}}
        _logged = False
        _record: dict | None = None      # 파일에 남긴 레코드. 사용자 리포트의 원본
        input_summary = _split_input_summary(req)

        def _log(status: str, err: BaseException | None = None) -> None:
            # 성공·실패·중단 모두 한 번만 파일에 남긴다. 분할입력은 사람이 읽기 좋은 요약을 input 에.
            nonlocal _logged, _record
            if _logged:
                return
            _logged = True
            _timing["total"] = _ms_since(t0)
            _record = genlog.log_generation(
                user_input=input_summary,
                final_tags=_final_tags,
                nl_prompt=_nl_prompt,
                mode="split",
                extra={   # v1 과 같은 자리·형식(기존 분석 스크립트 호환). 전체 요청은 request 에.
                    "characters": [
                        {"name": c.name, "series": c.series, "desc": c.desc, "is_passthrough": c.is_passthrough}
                        for c in req.characters
                    ],
                    "background": req.background,
                },
                req_id=rid,
                status=status,
                request=req.model_dump(),
                trace=_trace,
                timing_ms=_timing,
                error=err,
            )

        try:
            async for w in _wait_for_turn(my):
                yield w
            _timing["queue"] = _ms_since(t0)
            t_turn = _time.monotonic()

            async for ev in stream_split_pipeline(
                blocks,
                background_desc=req.background,
                variant=MAIN_VARIANT,
                top_k=5,
                generate_nl=True,
                nl_tone=req.nl_tone,
                nl_temperature=req.nl_temperature,
                include_phrases=req.include_phrases,
            ):
                stage = ev["stage"]
                d = ev["data"]
                _timing["stages"][stage if stage != "character" else f"character{d.get('index')}"] = _ms_since(t_turn)
                out: dict = {}
                if stage == "character":
                    out["character"] = d
                    _trace["characters"].append(d)
                elif stage == "background":
                    out["background_tags"] = d["background_tags"]
                    _trace["background_tags"] = d["background_tags"]
                elif stage == "final":
                    out["final_prompt"] = ", ".join(d["final_tags"])
                    _final_tags = d["final_tags"]          # 원본(언더스코어 포함) — genlog가 치환
                    if d.get("phrases_dropped"):
                        _trace["phrases_dropped"] = d["phrases_dropped"]
                elif stage == "nl":
                    out["english_prompt"] = d["nl_prompt"]
                    _nl_prompt = d["nl_prompt"]

                yield json.dumps(
                    {"status": ev["status"], "code": stage, "params": {"n": d.get("index")}, "data": out}, ensure_ascii=False
                ) + "\n"

            _log("ok")
            genlog.console_log_generation(
                user_input=input_summary,
                final_tags=_final_tags,
                nl_prompt=_nl_prompt,
                mode="split",
                settings={
                    "톤": req.nl_tone or "rich",
                    "자연어온도": req.nl_temperature if req.nl_temperature is not None else "톤 기본",
                    "인물수": len(req.characters),
                },
                req_id=rid,
            )
            if _record:
                yield _report_event(_record)   # 스트림의 마지막 줄
        except Exception as e:
            genlog.console_log_error("split", _err_input, e, req_id=rid)
            if not isinstance(e, LLMError):
                logger.exception("파이프라인 예외 (split)")
            _log("error", e)
            yield _error_event(e, _record)
        finally:
            _log("aborted")   # 기록이 없으면 연결끊김 등으로 중단된 것
            _leave_queue(my)
            await _release_ip(client_ip)

    return StreamingResponse(
        stream(),
        media_type="application/x-ndjson",
        headers={
            "X-Accel-Buffering": "no",
            "Cache-Control": "no-cache",
        },
    )


@app.post("/api/direct_search")
async def direct_search(req: DirectSearchRequest):
    include = set(req.categories) if req.categories else None
    cats = "+".join(CATEGORY_LABELS.get(c, str(c)) for c in sorted(include)) if include else "전체"
    logger.info(f'🔎 벡터DB 직접조회: [{cats}] "{req.query}" (threshold={req.threshold})')
    hits = search_mod.search_one(
        req.query, variant=req.variant, top_k=req.top_k, include_categories=include
    )
    results = [
        {
            "tag": r.tag, "score": r.score, "category": r.category,
            "major": r.major, "minor": r.minor,
            "definition": r.definition, "aliases": r.aliases,
        }
        for r in hits.results if r.score >= req.threshold
    ]
    logger.info(f"   \u2514 {len(results)}건 반환")
    return {"query": req.query, "variant": req.variant, "results": results}


@app.get("/api/health")
async def health():
    return {"status": "ok", "variant": MAIN_VARIANT, "embedding": GEMMA2_LOCAL_NAME}


# ---------------------------------------------------------------------------
# 정적 파일 서빙
# ---------------------------------------------------------------------------
@app.get("/")
async def index(request: Request, lang: str | None = None):
    # index.html 은 절대 캐시하지 않는다(언어마다 내용이 다르고 문구 묶음이 실린다).
    # 업데이트 시 클라이언트가 강제 새로고침 없이 바로 최신 UI 를 받게 한다.
    locale = i18n.pick_locale(lang, request.cookies.get("lang"), request.headers.get("accept-language"))
    return HTMLResponse(
        i18n.render_index((PROJECT_ROOT / "index.html").read_text(encoding="utf-8"), locale),
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


# 프론트엔드 정적 파일(web/: CSS·JS 모듈). index.html 과 함께 배포하므로 매번 변경 확인(no-cache, ETag 304).
# 확장자별 타입을 직접 정한다: Windows mimetypes 는 레지스트리 영향으로 .js 를 text/plain 으로 줄 수 있고,
# 그러면 브라우저가 <script type="module"> 을 거부한다.
WEB_DIR = (PROJECT_ROOT / "web").resolve()
_WEB_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json",
}


@app.get("/web/{path:path}")
async def web_asset(path: str):
    target = (WEB_DIR / path).resolve()
    if not target.is_relative_to(WEB_DIR) or not target.is_file():
        return JSONResponse({"error": "not found"}, status_code=404)
    return FileResponse(
        target,
        media_type=_WEB_TYPES.get(target.suffix.lower()),
        headers={"Cache-Control": "no-cache"},
    )


# CSV(태그 호버 설명·자동완성)는 약 20MB 라 gzip(약 6.6MB)으로 보낸다. 압축본은 파일이 바뀔 때만 다시 만들어 메모리에 둔다.
_csv_gzip: tuple[tuple[int, int], bytes] | None = None      # ((mtime_ns, size), 압축본)
_csv_gzip_lock = _asyncio.Lock()


async def _csv_gzipped(stat: os.stat_result) -> bytes:
    global _csv_gzip
    key = (stat.st_mtime_ns, stat.st_size)
    async with _csv_gzip_lock:                              # 첫 요청이 겹쳐도 한 번만 압축한다
        if _csv_gzip is None or _csv_gzip[0] != key:
            body = await _asyncio.to_thread(lambda: gzip.compress(TAGS_CSV_PATH.read_bytes(), 6))
            _csv_gzip = (key, body)
        return _csv_gzip[1]


@app.get("/danbooru-tags.csv")
async def tags_csv(request: Request):
    if not TAGS_CSV_PATH.exists():
        return JSONResponse({"error": "csv not found"}, status_code=404)
    # no-cache = 캐시하되 매번 변경 확인. 인덱스를 갱신하면 CSV 도 바뀔 수 있어 묵은 파일을 막는다.
    stat = TAGS_CSV_PATH.stat()
    plain = FileResponse(
        TAGS_CSV_PATH,
        media_type="text/csv",
        headers={"Cache-Control": "no-cache", "Vary": "Accept-Encoding"},
        stat_result=stat,
    )
    etag = plain.headers["etag"]
    # FileResponse 는 If-None-Match 를 보지 않으므로 304 는 여기서 준다. 압축본의 ETag 는 앞에 W/ 만 붙는다
    # (바이트는 달라도 내용은 같다는 뜻. 화면의 tag-data.js 도 W/ 를 떼고 비교한다).
    headers = {"Cache-Control": "no-cache", "Vary": "Accept-Encoding", "ETag": f"W/{etag}"}
    known = [t.strip().removeprefix("W/") for t in request.headers.get("if-none-match", "").split(",")]
    if etag in known:
        return Response(status_code=304, headers=headers)
    if "gzip" not in request.headers.get("accept-encoding", "") or "range" in request.headers:
        return plain
    return Response(
        await _csv_gzipped(stat),
        media_type="text/csv",
        headers={**headers, "Content-Encoding": "gzip"},
    )


def main():
    import uvicorn
    uvicorn.run("core.api:app", host="0.0.0.0", port=3333, reload=False)


if __name__ == "__main__":
    main()

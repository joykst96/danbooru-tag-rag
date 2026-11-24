"""
창작 모드 파이프라인: 확장(다시 쓰기) 1회 → 기본 모드 파이프라인.

짧거나 막연한 입력, "알아서 작성" 같은 요청을 구체적인 한국어 장면 묘사로 다시 쓴 뒤, 그 문장을
stream_structured_pipeline 에 그대로 넣는다. 분해·검색·선택·자연어는 기본 모드와 같은 코드다.
프롬프트와 정한 경위는 llm_structured.SYSTEM_EXPAND 주석에 있다.

- 확장만 온도를 올리고 요청마다 시드를 새로 뽑는다(다시 생성하면 다른 장면). 분해·선택은 그대로 온도 0.
- 확장이 실패하거나 비면 원문으로 기본 파이프라인을 탄다(fallback). 창작 모드라는 이유로 요청이 실패하지 않게 한다.
- 고급(분할) 모드에는 붙이지 않는다. 그쪽은 자세히 쓰는 사람용이다.
"""
import logging
import random
import time

from .config import MAIN_VARIANT
from .llm import _call_json
from .llm_structured import SYSTEM_EXPAND, SCHEMA_EXPAND
from .pipeline_structured import stream_structured_pipeline, strip_weight_syntax

logger = logging.getLogger(__name__)

EXPAND_TEMPERATURE = 0.8   # 벤치에서 쓴 값. 분해·선택(0)과 달리 이 단계만 올린다
EXPAND_MAX_TOKENS = 400    # 다시 쓴 문장은 요소 12~14개, 100~150토큰 안팎


async def expand(text: str, seed: int) -> dict:
    """
    원문 → {"scene": 다시 쓴 문장(실패 시 원문), "seed", "fallback": 실패 여부, "ms": 걸린 시간}.
    온도가 0보다 크면 _call_json 은 온도를 바꿔 가며 다시 보내지 않는다(캐시 끄고 1회만 재시도).
    """
    t0 = time.monotonic()
    scene = ""
    try:
        d = await _call_json(SYSTEM_EXPAND, text, SCHEMA_EXPAND, "expand",
                             temperature=EXPAND_TEMPERATURE, seed=seed, max_tokens=EXPAND_MAX_TOKENS)
        scene = " ".join(str(d.get("scene") or "").split()).strip(" ,")
    except Exception as e:  # noqa: BLE001 — 어떤 실패든 원문으로 계속한다
        logger.warning(f"창작 확장 실패 → 원문으로 진행: {e}")
    return {"scene": scene or text, "seed": seed, "fallback": not scene,
            "ms": int((time.monotonic() - t0) * 1000)}


async def stream_creative_pipeline(
    korean_prompt: str,
    variant: str = MAIN_VARIANT,
    seed: int | None = None,
    **kwargs,
):
    """
    창작 모드를 단계별로 스트리밍. 맨 앞에 {"stage": "expand"} 하나가 더 나오고, 그 뒤는 stream_structured_pipeline 과 같다.
    kwargs 는 그대로 기본 파이프라인에 넘긴다(generate_nl, search_categories, nl_tone, nl_temperature, include_phrases).
    seed: 재현용. None 이면 요청마다 무작위.
    """
    text = strip_weight_syntax(korean_prompt)
    ex = await expand(text, seed if seed is not None else random.randrange(1, 2**31 - 1))
    logger.info(f"creative 확장(seed={ex['seed']}{', 실패→원문' if ex['fallback'] else ''}): {ex['scene']}")
    # data 는 api 가 사용자에게 보내고 생성 로그·리포트에도 남긴다. 이 요청의 입력에서 나온 것만 넣는다.
    yield {"stage": "expand", "status": "장면 구체화 완료", "data": ex}
    async for ev in stream_structured_pipeline(ex["scene"], variant=variant, **kwargs):
        yield ev

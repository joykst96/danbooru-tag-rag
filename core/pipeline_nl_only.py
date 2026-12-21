"""
자연어만 모드 파이프라인: 분해·태그 검색·선택을 건너뛰고 자연어 호출 한 번만 한다.

이미 태그를 갖고 있고 자연어 프롬프트만 필요한 입력용이다. 운영 로그(2026-11-27 ~ 12-14, 기본 모드 2,620건)에서
영어 Danbooru 태그를 그대로 나열한 입력이 8.5%였고 기본 모드 처리 시간의 20.6%를 썼다. 이런 입력은 최종 태그의 96%가
입력에 있던 태그 그대로라 태그 단계가 하는 일이 거의 없는데, 조각이 많아(중앙 34개) 분해·검색·선택에 38초(전체 44초)를 쓴다.

- 자연어 호출은 기본 모드와 같은 llm.generate_nl_prompt(같은 시스템 프롬프트·톤)다. 기본 모드가 주는 "최종 태그" 자리에
  입력을 쉼표·줄바꿈으로 나눈 조각을 준다. 태그 나열 입력이면 기본 모드가 주던 것과 거의 같은 목록이 된다.
  조각을 주지 않고 입력 문장만 주면(키워드 빔) 긴 태그 나열에서 문장이 아니라 쉼표 나열로 답하는 경우가 있었다
  (벤치 gen_test/e20_nl_only 리허설).
- 가중치 문법은 기본 모드와 같이 걷어 낸다(strip_weight_syntax. 음수 가중치 구간은 뺀다).
- 태그를 만들지 않으므로 최종 태그·키워드 이벤트가 없다. nl 이벤트 하나만 낸다.
- 단어형+(phrase) 톤은 확정된 태그가 못 담은 것만 구로 내는 톤이라 여기서는 뜻이 없다. 화면은 이 모드에서 그 톤을 숨기고,
  API 로 phrase 가 와도 llm._tone 이 묘사적(rich)으로 처리한다.
- 자연어가 유일한 결과라, 호출 실패·빈 응답은 빈 문자열로 넘기지 않고 LLMError 로 올린다(api 가 오류 이벤트로 알린다).
- 고급(분할) 모드에는 붙이지 않는다.
"""
import logging
import re

from . import llm
from .pipeline_structured import strip_weight_syntax

logger = logging.getLogger(__name__)


def split_keywords(text: str) -> list[str]:
    """입력을 쉼표·줄바꿈으로 나눈 조각(앞뒤 공백 제거, 빈 조각·중복 제외, 순서 유지). 쉼표가 없는 문장은 통째로 한 조각."""
    return list(dict.fromkeys(t for t in (s.strip() for s in re.split(r"[,\n]+", text)) if t))


async def stream_nl_only_pipeline(
    prompt: str,
    nl_tone: str | None = None,
    nl_temperature: float | None = None,
):
    """자연어만 모드를 스트리밍. {"stage": "nl", "status": "완료", "data": {"nl_prompt": ...}} 하나만 낸다."""
    text = strip_weight_syntax(prompt)
    keywords = split_keywords(text)
    logger.info(f"nl_only: 조각 {len(keywords)}개")
    nl_prompt = await llm.generate_nl_prompt(text, keywords, tone=nl_tone, temperature=nl_temperature, strict=True)
    yield {"stage": "nl", "status": "완료", "data": {"nl_prompt": nl_prompt}}

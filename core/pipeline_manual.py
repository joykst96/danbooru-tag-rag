"""
매뉴얼 모드(화면의 "태그 직접 고르기") 파이프라인: 후보에서 태그를 고르는 일을 LLM 대신 사용자가 한다.

기본 모드를 가운데에서 둘로 나눈다. 요청도 둘이다:
  1. stream_candidates : 분해 → 조각별 후보 검색까지만 하고 후보를 돌려준다. 선택·자연어 호출은 없다.
  2. stream_picked     : 사용자가 고른 것을 받아 최종 태그를 조립하고 자연어를 만든다.

요청을 나눈 이유: 생성 줄은 동시 1건이라, 고르는 동안 요청을 열어 두면 다른 사용자가 모두 멈춘다.
두 요청 사이의 상태는 브라우저만 갖고 있다. 서버는 후보를 보관하지 않는다(생성 리포트와 같은 원칙).

2026-12-22 에 정한 것:
- 영어 표기와 이름이 같은 태그도 미리 골라 두지 않는다. same_name 표시만 준다. 쓰는 말과 태그가 뜻하는 것이
  다른 경우가 많아서, 이름이 같다고 맞는 태그로 볼 수 없다(사용자 판단).
- 사용자가 고른 것은 자동 보정으로 지우지 않는다. 기본 모드의 _(cosplay) 파생 태그 제거, 내용 없는 구 제거,
  작품 태그(cat3) 제외, no_humans 자동 추가는 LLM 이 고른 것을 거르는 규칙이라 여기에는 쓰지 않는다.
  DB 에 없는 태그만 버린다(요청 본문은 브라우저가 보낸 값이라 그대로 믿지 않는다).
- 조각을 뺐거나 인원을 고쳤으면 자연어에 원문 대신 남은 조각의 한국어를 준다. 원문을 주면 뺀 것이 다시 나온다:
  벤치 gen_test/e21_manual_pick(로컬 LLM, 운영 입력 24건에서 조각 하나씩 뺌)에서 원문 13건, 남은 조각 1건.
  남은 내용의 유지는 128/132, 127/132 로 비슷했다. 빼지 않았으면 원문이 관계("소년이 소녀를 안음")를 더 잘 담으므로 원문을 쓴다.
"""
import logging

from . import llm
from . import search as search_mod
from .config import MAIN_VARIANT
from .pipeline_structured import (
    _NO_PEOPLE_RE, all_candidates, clean_units, count_tags, decompose, strip_weight_syntax, to_units,
)

logger = logging.getLogger(__name__)


async def stream_candidates(prompt: str, variant: str = MAIN_VARIANT, search_categories: set[int] | None = None):
    """
    1단계: 분해 → 후보 검색. 이벤트는 decompose(진행 표시만), candidates 두 개.
    candidates 의 data["pick"]:
      people         {"girls","boys","others"} 분해가 센 인원
      no_humans      입력에 사람이 없다는 말이 있는가(화면의 "사람 없음" 초기값)
      dropped_people 인원수로 이미 세어 조각에서 뺀 표현(안내용)
      units          [{"kind","ko","en","cands":[{"tag","category","definition","same_name"}]}]
    """
    unit_cats = set(search_categories) if search_categories else set(search_mod.GENERAL_CATS)
    text = strip_weight_syntax(prompt)
    dec = await decompose(text)
    chars = to_units(dec.get("characters"))
    units, dropped_people = clean_units(dec, text)
    yield {"stage": "decompose", "status": "문장 분해 완료", "data": {}}

    all_units = chars + units
    cats = [set(search_mod.CHARACTER_CATS)] * len(chars) + [unit_cats] * len(units)
    all_cands = all_candidates(all_units, cats, variant)
    people = {k: int(dec.get(k, 0) or 0) for k in ("girls", "boys", "others")}
    dropped = [u["ko"] + "/" + u["en"] for u in dropped_people]
    out_units = []
    for i, (u, cs, c) in enumerate(zip(all_units, all_cands, cats)):
        same = {h["tag"] for h in search_mod.lexical_lookup(u["en"], variant, c)}
        out_units.append({
            "kind": "character" if i < len(chars) else "unit", "ko": u["ko"], "en": u["en"],
            "cands": [{"tag": h["tag"], "category": h["category"], "definition": h["definition"] or "",
                       "same_name": h["tag"] in same} for h in cs],
        })
    logger.info(f"manual 후보: 조각 {len(out_units)}개")
    yield {"stage": "candidates", "status": "후보 준비 완료", "data": {
        "pick": {
            "people": people,
            "no_humans": not any(people.values()) and not chars and bool(_NO_PEOPLE_RE.search(text)),
            "dropped_people": dropped,
            "units": out_units,
        },
        # 로그용. 무엇을 골랐는지는 2단계 기록에 후보 이름과 함께 남는다.
        "trace": {"people": count_tags(dec), "dropped_people": dropped,
                  "units": [{**{k: u[k] for k in ("kind", "ko", "en")}, "cands": [c["tag"] for c in u["cands"]]}
                            for u in out_units]},
    }}


def _phrase(text: str | None) -> str:
    """영어 구 → 토큰 하나. 화면이 쉼표로 태그를 나누므로 쉼표·줄바꿈은 공백으로 바꾼다."""
    return " ".join((text or "").replace(",", " ").split())


def assemble_picked(picked: dict, variant: str = MAIN_VARIANT) -> dict:
    """
    고른 것 → {"final": 최종 태그, "basis": 자연어에 줄 키워드, "dropped": DB 에 없어 버린 태그, "trace": 로그·리포트용}.
    순서는 기본 모드와 같다: 인원 → 캐릭터 태그 → 나머지(조각 순서).
    basis 에는 고르지 않은 조각의 영어도 넣는다. 맞는 태그가 없던 내용을 자연어가 대신 담게 하려는 것이다. 뺀 조각은 넣지 않는다.
    """
    rows = search_mod.get_tag_rows(variant)
    count = count_tags(picked)
    if not count and picked.get("no_humans"):
        count = ["no_humans"]
    char_tags, body, basis_body, dropped, units = [], [], [], [], []
    for u in picked["units"]:
        tags, bad = search_mod.filter_existing_tags(list(dict.fromkeys(u["tags"])), variant)
        phrase = _phrase(u.get("phrase"))
        removed = bool(u.get("removed"))
        if removed:
            tags, phrase = [], ""
        else:
            dropped += bad
        cands, _ = search_mod.filter_existing_tags(u.get("cands") or [], variant)
        row = {"kind": u["kind"], "ko": u["ko"], "en": u["en"], "cands": cands,
               "picks": tags + (["phrase:" + phrase] if phrase else [])}
        if removed:
            row["removed"] = True
        units.append(row)
        for t in tags:
            (char_tags if rows[t]["category"] == 4 else body).append(t)
        if phrase:
            body.append(phrase)
        if not removed:
            basis_body += [t for t in tags if rows[t]["category"] != 4] + ([phrase] if phrase else [])
            if not tags and not phrase and u["en"].strip():
                basis_body.append(u["en"].strip())
    return {
        "final": list(dict.fromkeys(count + char_tags + body)),
        "basis": list(dict.fromkeys(count + char_tags + basis_body)),
        "dropped": list(dict.fromkeys(dropped)),
        "trace": {"people": count, "units": units},
    }


def picked_intent(prompt: str, picked: dict) -> str:
    """자연어에 줄 한국어. 뺀 조각이 있거나 인원을 고쳤으면 남은 조각만 잇는다(위 설명)."""
    if picked.get("people_edited") or any(u.get("removed") for u in picked["units"]):
        return ", ".join(u["ko"] for u in picked["units"] if not u.get("removed"))
    return strip_weight_syntax(prompt)


async def stream_picked(prompt: str, picked: dict, variant: str = MAIN_VARIANT,
                        nl_tone: str | None = None, nl_temperature: float | None = None):
    """
    2단계: 고른 태그 확정 → 자연어. 이벤트는 기본 모드와 같은 final, nl 이다.
    문장 톤의 자연어가 실패하면 빈 채로 끝내지 않고 LLMError 로 알린다(태그는 이미 나갔고, 화면에서 다시 누를 수 있다).
    """
    a = assemble_picked(picked, variant)
    yield {"stage": "final", "status": "태그 확정",
           "data": {"final_tags": a["final"], "hallucinated": a["dropped"], "trace": a["trace"]}}
    intent = picked_intent(prompt, picked)
    if not intent and not a["basis"]:
        nl_prompt = ""        # 전부 뺐다. 재료가 없으면 모델이 입력을 달라고 되묻는다
    elif nl_tone == "phrase":
        nl_prompt = await llm.generate_phrase(intent, a["final"], defs=search_mod.get_definitions(variant),
                                              temperature=nl_temperature)
    else:
        nl_prompt = await llm.generate_nl_prompt(intent, a["basis"], tone=nl_tone, temperature=nl_temperature, strict=True)
    yield {"stage": "nl", "status": "완료", "data": {"nl_prompt": nl_prompt}}

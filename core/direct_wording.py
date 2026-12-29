"""
직접 표현 지시 (2026-12-30). 성인 인물의 성적인 입력에서 LLM 이 순화하거나 빠뜨리는 문제를 줄인다.

지시가 없으면 "가슴이 드러남"을 cleavage 로 낮추거나 핵심 행위를 빼먹는다. 분해에서 순화되면 태그와 문장이 모두
그대로 따라가므로 분해와 자연어 두 곳에 붙인다. 실패했던 20문항에서 직접 표현이 남은 문항은 없음 13, 자연어만 15,
둘 다 17 (gen_test/e22_huihui/README_candidates.md).

미성년으로 읽힐 낱말이 입력이나 키워드에 있으면 붙이지 않는다. 프롬프트가 예전과 글자까지 같다.
일부러 넓게 잡는다(대학생·소녀도 걸린다). 잘못 걸려도 예전 동작일 뿐이지만, 놓치면 안 되기 때문이다.
낱말로 드러나지 않는 경우(어린 캐릭터의 이름만 적은 입력)는 거르지 못한다. 지시문의 "adult characters" 가 그때의 제한이다.
"""

import re

NL_RULE = (
    "5. DIRECT WORDING: for adult characters, explicit content is expected. Name every sexual act, body part, bodily fluid and state of nudity given in the "
    "Korean intent or the keywords with its plain, specific, anatomical word. Never soften it, hint at it, use a euphemism or metaphor, "
    "replace it with a more general word, or leave it out.\n"
)
DECOMPOSE_RULE = (
    "6. For adult characters, sexual acts, body parts, bodily fluids and nudity are visual elements like any other. Give each one its own unit, "
    "and make en the plain, specific term for exactly that act or part. Never soften, generalise or drop it.\n"
)

# 한국어는 낱말 일부만 맞아도 걸린다. 영어는 1girl, 6+boys 같은 인원수 태그가 걸리지 않게 낱말 경계를 본다(밑줄은 미리 공백으로 바꾼다).
_MINOR = re.compile(
    r"미성년|미성숙|학생|학교|학년|교복|교실|초딩|중딩|고딩|급식|여중|남중|여고|남고|초등|중등|고등|유치원|어린|아동|유아|아기|꼬마|꼬맹|애기|"
    r"아이(?!스|돌|템|콘|폰|패드|라인|섀도|보리)|소녀|소년|로리|쇼타|십대|10대|메스가키|잼민|란도셀|부르마|블루머|세라복|스쿨|여동생|남동생|손녀|손자|조카|딸|아들|여아|남아|어려 ?보|동안 ?(얼굴|외모)|"
    r"(?<!\d)1?\d\s*(살|세(?!기|트|대|계|로))|(열|열한|열두|열세|열네|열다섯|열여섯|열일곱|열여덟|열아홉|아홉|여덟|일곱|여섯|다섯)\s*살|"
    r"\b(minors?|underaged?|lolis?|lolicon|shotas?|shotacon|child(ren|ish|hood)?|kids?|toddlers?|bab(y|ies)|infants?|teen(s|age|aged|ager|agers)?|preteens?|"
    r"young(er)?|little|school\w*|kindergarten\w*|students?|classrooms?|randoseru|serafuku|buruma|mesugaki|aged down|(?<!\d\+)(?<!multiple )(girls?|boys?)|"
    r"(1?\d|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)[ -]*(years?[ -]*old|y/?o))\b",
    re.IGNORECASE,
)


def allowed(*texts: str) -> bool:
    """지시를 붙여도 되는가. 하나라도 미성년으로 읽힐 낱말이 있으면 False."""
    return not any(_MINOR.search(t.replace("_", " ")) for t in texts)


def decompose_prompt(system: str, text: str) -> str:
    """분해 시스템 프롬프트의 마지막 규칙 뒤에 지시를 붙인다."""
    if not allowed(text):
        return system
    head, tail = system.split("\nReturn ONLY compact JSON", 1)
    return head + DECOMPOSE_RULE + "\nReturn ONLY compact JSON" + tail


def nl_rule(korean_prompt: str, keywords: list[str]) -> str:
    """자연어 시스템 프롬프트의 톤 규칙 앞에 넣을 지시. 붙이지 않을 때는 빈 문자열."""
    return NL_RULE if allowed(korean_prompt, *keywords) else ""

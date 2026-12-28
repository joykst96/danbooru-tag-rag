"""
화면 문구(로케일) 모듈

문구는 web/locales/<언어>.json 한 곳에 있다(키 → 문구). index.html 의 {{키}} 는 여기서 채우고,
web/js 는 같은 묶음을 페이지에 실린 채로 받아 t("키") 로 읽는다(web/js/i18n.js).

언어를 더하려면 web/locales/ 에 <언어>.json 을 넣는다. 등록할 곳은 따로 없다. 빠진 키는 한국어로 나온다.
문구는 HTML 로 들어가므로(<br /> 등을 쓸 수 있다) 믿을 수 있는 내용만 넣는다.
"""

import json
import re

from .config import PROJECT_ROOT

DEFAULT_LOCALE = "ko"
LOCALES_DIR = PROJECT_ROOT / "web" / "locales"
_PLACEHOLDER = re.compile(r"\{\{([A-Za-z0-9_.]+)\}\}")


def available_locales() -> list[str]:
    """있는 언어. 기본 언어가 맨 앞이고 나머지는 이름순(전환 버튼이 도는 순서)."""
    return sorted((p.stem for p in LOCALES_DIR.glob("*.json")), key=lambda n: (n != DEFAULT_LOCALE, n))


def load_messages(locale: str) -> dict:
    """그 언어의 문구. 빠진 키는 기본 언어로 채운다. 파일을 고치면 바로 보이게 요청마다 읽는다."""
    def read(name: str) -> dict:
        return json.loads((LOCALES_DIR / f"{name}.json").read_text(encoding="utf-8"))

    messages = read(DEFAULT_LOCALE)
    return messages if locale == DEFAULT_LOCALE else {**messages, **read(locale)}


def pick_locale(query: str | None, cookie: str | None, accept_language: str | None) -> str:
    """?lang= → 쿠키(전환 버튼으로 고른 것) → Accept-Language(선호 순) → 기본 언어. "en-US" 는 en 으로도 찾는다."""
    ranked = []
    for part in (accept_language or "").split(","):
        tag, _, q = part.partition(";q=")
        try:
            ranked.append((float(q or 1), tag.strip()))
        except ValueError:
            continue
    ranked.sort(key=lambda x: -x[0])      # 안정 정렬: 같은 선호도면 적힌 순서
    names = {n.lower(): n for n in available_locales()}
    for want in [query or "", cookie or "", *(tag for q, tag in ranked if q > 0)]:
        want = want.lower()
        found = names.get(want) or names.get(want.split("-")[0])
        if found:
            return found
    return DEFAULT_LOCALE


def render_index(html: str, locale: str) -> str:
    """index.html 의 {{키}} 를 문구로 바꾼다. {{locale}} 은 언어 코드, {{messages}} 는 JS 가 읽을 문구 묶음(JSON),
    {{next.*}} 는 전환 버튼이 가리키는 다음 언어(버튼 글자는 그 언어로 쓴다)."""
    messages = load_messages(locale)
    locales = available_locales()
    next_locale = locales[(locales.index(locale) + 1) % len(locales)]
    next_messages = load_messages(next_locale)
    values = {
        **messages,
        "locale": locale,
        "next.locale": next_locale,
        "next.name": next_messages["locale.name"],
        "next.switchTo": next_messages["locale.switchTo"],
        "messages": json.dumps(messages, ensure_ascii=False).replace("<", "\\u003c"),   # </script> 로 끊기지 않게
    }
    return _PLACEHOLDER.sub(lambda m: values[m[1]], html)

"""
structured 파이프라인의 LLM 프롬프트 (구조화 분해 / 조각별 번호 선택 / 창작 모드 확장). 2026-11-05 속도판(벤치 v4)으로 갱신.
(이전 커밋에서는 파일명이 llm_v3.py 였다.)

프롬프트는 tag-embedding 벤치 gen_test/gemma_v4.py 에서 옮겼고, 2026-11-08 에 두 가지를 바꿨다.
  - 스키마 문자열 패턴(TEXT_PATTERN, 아래 설명)
  - 인원수 규칙 한 문장: "Animals are never counted, not even as others."
    새 모델(QAT Q4_K_M)이 동물을 others 로 세던 문제. 캐시 끔 리허설(로컬 LLM):
      실행 전에 고정한 새 문장 24개(홀드아웃) 한국어 16→21/24, 영어 17→23/24, 기존 40문장 37→39, 38→39.
      관계어 문장까지 더 길게 쓴 문구는 인원수가 1문항 더 맞았지만 "벽에 기댐" → [벽][기댐]처럼
      동사+목적어 조각을 쪼개는 부작용이 생겨(20문장 중 5문장 분해 변화) 이 짧은 문구를 골랐다(3문장 변화, 해롭지 않음).
    단어 목록은 넣지 않았다(과적합 방지).
  - 같은 날 위 문장을 "Animals, monsters and robots are never counted, not even as others, even when named."로,
    "Named characters also count as people."을 "Named human characters ..."로 바꿨다. 운영 로그 표본(e10)에서
    포켓몬·디지몬·메카를 others 로 세던 문제(n=34·35·49). 이름 붙은 생물은 앞 규칙만으로는 이름 규칙에 밀려
    계속 others 로 셌다. 리허설(캐시 끔): 생물·로봇 개발 문장 16개(한·영) 10→15/16, 인원수 64문장(한·영) 122→123/128,
    20문장 중 4문장 분해 조각 변화(표현만 바뀜). 더 짧은 문구는 이름 붙은 생물을 못 고쳤고, 다른 위치는 조각 변화가 컸다.
  - 같은 날 "An uncountable crowd of people counts as 6." 한 문장을 더했다(스키마 최대 6 → 6+girls).
    "굉장히 많은 메이드들"을 5girls 로 세던 문제(e10 n=46). 막연한 다수 개발 문장 10개(한·영) 4→10/10,
    인원수 64문장 123/128 그대로. 문구 4개가 모두 10/10 이었고, 조각 변화가 덜 해로운 것을 골랐다.
판단 규칙은 v3 와 같고, 바뀐 것은 출력 형식(압축)과 인원수 규칙이다.
  - 분해 출력: {"girls","boys","others","characters":[[ko,en]],"units":[[ko,en]]}  (v3 160토큰 → 약 80토큰)
  - 선택 출력: {"u0":[0],"u1":"phrase"}  (v3 225토큰 → 약 34토큰)
  - 인원수: 동물은 사람 아님 / 이름·관계어로 성별 추론 / others 는 성별을 알 수 없을 때만
벤치(gemma4 26B A4B IQ4_XS) 10문장 개념 충족 94~95% (v3 95%), 분해+검색+선택 약 13초 (v3 약 30초).
예시는 벤치 시험 문장에 없는 개념으로만 만들었다(정답 유출 방지). 예시를 바꿀 때도 이 원칙을 지킬 것.
"""

# ── 1. 구조화 분해 ──
SYSTEM_DECOMPOSE = """You turn a Korean anime-image description into structured search units for a Danbooru tag database.

Output:
- girls / boys / others: how many people are in the image. Count only humans and human-like characters.
  Animals, objects, pictures and body parts are never people.
  girls = any female (소녀, 여자, 여성, 마녀, 여경찰 ...), boys = any male (소년, 남자, 남성 ...).
  Infer the gender from character names and relation words: "신랑과 신부" -> 1 boy, 1 girl; "삼촌과 조카딸" -> 1 boy, 1 girl;
  "카구야와 시로가네" -> 1 girl, 1 boy; "말 세 마리" -> nobody. Animals, monsters and robots are never counted, not even as others, even when named. Use others only when the gender truly cannot be known. An uncountable crowd of people counts as 6.
  Named human characters also count as people.
- characters: named existing characters or series as [Korean, English] (e.g. 프리렌, 라이덴 쇼군, 원신). Generic roles like 메이드, 간호사, 마법사 are NOT characters.
- units: every other visual element as [Korean, English], ONE concept per unit: hair color, hairstyle, eyes, accessory, clothing item, role/job, body feature, expression, pose, action, held object, place, background element, weather, time of day, lighting.

RULES
1. Person words never carry attributes. Split the attribute off into its own unit and put only the person into people.
   "금발 메이드 소녀" -> people [1 girl], units [금발], [메이드]
   "수염 난 남자" -> people [1 boy], units [수염]
   "여경찰" -> people [1 girl], units [경찰]      (gendered role: the person goes to people, the role stays a unit)
   "포니테일 남자 세 명" -> people [3 boy], units [포니테일]
2. Split compound scenery into separate concepts.
   "안개 낀 바닷가 절벽" -> [안개], [바닷가], [절벽]
   "비 내리는 숲속 오두막" -> [비], [숲], [오두막]
3. ONE action or state per unit. A verb stays together with its own object, but two different verbs are always two units, and a modifier that names a different visible thing becomes its own unit.
   "기타를 등에 메고" -> [기타를 등에 멤]                       (one verb with its object)
   "울면서 뛰어가는" -> [울음], [뛰어감]                          (two verbs -> two units)
   "의자에 기대어 하품하는" -> [의자에 기댐], [하품]
   "연기가 자욱한 술집" -> [연기], [술집]                        (the modifier names another thing)
   "눈보라 속에서 목도리를 여미며" -> [눈보라], [목도리를 여밈]
   "토끼 귀와 꼬리" -> [토끼 귀], [토끼 꼬리]
4. ko: the unit in short Korean as written in the sentence. en: a short lowercase English tag-like phrase for the SAME concept, translated with the whole sentence as context ("골목" -> "alley", "웅크리고" -> "squatting", "흑발" -> "black hair", "하품하며" -> "yawning").
5. Drop filler with no visual meaning (~하는 장면, ~인 모습, 있다).

Return ONLY compact JSON on a single line, matching the schema."""

# 문자열 안에 대괄호·큰따옴표를 못 쓰게 하는 패턴 (llama.cpp 가 스키마 문법으로 강제).
# 모델을 QAT Q4_K_M 으로 바꾼 뒤, 일부 문장에서 모델이 쌍의 첫 문자열 뒤에 배열을
# 닫으려다(스키마는 2개 항목을 요구) 닫는 기호를 문자열 안에 써 버려 ["눈], ","], ["] 처럼 깨졌다.
# 유효한 JSON 이라 파싱 실패로 잡히지 않고 조각이 사라졌다(새 장면 10개 중 2~3개, llama.cpp 두 빌드에서 모두 재현).
# 패턴을 걸면 모델이 문자열을 닫고 영어를 이어 쓴다. 정상 문장 17개는 출력이 글자 단위로 같았다(캐시 끔).
TEXT_PATTERN = r'^[^\[\]"]*$'
_TEXT = {"type": "string", "pattern": TEXT_PATTERN}
_PAIR = {"type": "array", "items": _TEXT, "minItems": 2, "maxItems": 2}
SCHEMA_DECOMPOSE = {
    "type": "object",
    "properties": {
        "girls": {"type": "integer", "minimum": 0, "maximum": 6},
        "boys": {"type": "integer", "minimum": 0, "maximum": 6},
        "others": {"type": "integer", "minimum": 0, "maximum": 6},
        "characters": {"type": "array", "items": _PAIR},
        "units": {"type": "array", "items": _PAIR},
    },
    "required": ["girls", "boys", "others", "characters", "units"],
    "additionalProperties": False,
}

# ── 2. 조각별 선택 (스키마는 호출 시 조각마다 만든다: pipeline_structured.select) ──
SYSTEM_SELECT = """You choose Danbooru tags for each search unit of an anime image description.

You get the original Korean sentence and, for each unit (u0, u1, ...), its Korean text, its English meaning, and numbered candidate tags from the database with their Korean definitions.

For EACH unit return either:
- a list of the numbers of the candidates that mean the SAME thing as the unit in this sentence (usually one, two only if both truly apply), or
- only when NO candidate matches, a short English phrase (2-5 words) for the unit, as a string.

A candidate matches only if it depicts the same thing. Sharing a word is not enough. Reject near-misses:
- unit "헬멧 / helmet" (worn): "helmet_removed" or "holding_helmet" is wrong; "helmet" is right.
- unit "귀걸이 / earrings": "single_earring" or "gold_earrings" is wrong when the sentence does not say so; "earrings" is right.
- unit "목도리를 여밈 / adjusting scarf": "scarf_over_mouth" or "scarf_removed" is wrong; "adjusting_scarf" is right.
- unit "팔짱 / crossed arms": "arm_hug" (hugging someone's arm) is wrong; "crossed_arms" is right.
- unit "골목 / alley": "alley_cat" is wrong; "alley" is right.
- unit "목걸이 / necklace": a specific variant like "pearl_necklace" is wrong when no material is stated; "necklace" is right.
Prefer the general tag that states exactly what the sentence says. Do not add colors, materials or details the sentence does not state.
Use a phrase only when no candidate matches; never use a phrase when a matching candidate exists.

Cover the whole unit. If a unit has two aspects (an action and an object, or a place and a position), pick one matching tag for each aspect when the candidates have them:
- unit "바이올린을 연주함 / playing violin": pick "violin" and "playing_instrument".
- unit "벽난로 앞 / in front of fireplace": pick "fireplace".
Do not leave a unit empty or use a phrase while a candidate expresses it.

Return ONLY compact JSON on a single line, like {"u0":[0],"u1":[2,4],"u2":"by the window"}."""

# ── 3. 창작 모드: 확장(다시 쓰기) ──
# 기본 모드 앞에 호출 하나를 더해, 짧거나 막연한 입력·"알아서 작성" 요청을 구체적인 한국어 장면 묘사 한 줄로 다시 쓴다.
# 다시 쓴 문장은 기본 파이프라인에 그대로 들어간다(pipeline_creative). 벤치 gen_test/e16_creative 에서 2026-11-24 에 정했다.
#   - 추상 입력 34건: 조각 수 중앙 7.5 → 10(최대 15), DB 밖 구 4.7%, 확장 실패 0.
#   - 구체적인 문장을 넣으면 기본 모드보다 개념을 조금 덜 잡는다(평가셋 188 → 180/196). 다시 쓰면서 수식어와 명사가
#     한 구로 묶이거나 동작이 빠지기 때문이다. 창작 모드는 느슨한 입력용이라 감수하기로 했다.
#   - 시도하고 버린 것: 원문은 두고 지울 조각·채울 요소만 받는 방식(178, 모델이 그림 내용까지 지우고 입력을 되풀이함),
#     "사람을 늘리지 말라"·"동작을 묶지 말라" 같은 규칙 추가(다른 곳이 틀어짐). 이 모델은 프롬프트에 놓인 낱말을 일단 쓰고,
#     "이미 있으면 하지 말라" 같은 조건부 판단에 약하다. 규칙을 더하기 전에 벤치 기록을 볼 것.
# 구도 어휘 목록에 시선 낱말(정면을 바라봄)을 넣으면 사람 없는 장면에도 붙인다. 넣지 말 것.
SYSTEM_EXPAND = """You rewrite a user's request for an anime illustration into ONE concrete Korean scene description.
Your output is handed to a tagger that turns each visible element into a Danbooru tag, so everything you write must be something that can be seen in a single still image.

The input may be a full description, a few keywords, a vague mood, or a request addressed to an assistant. It may be Korean, English tags, or a mix.

RULES
1. KEEP everything concrete the user wrote, unchanged: the people with their number and gender, character and series names (exact spelling), and every stated appearance, clothing, object, pose, action, expression, place, composition or art-style detail. Copy English tags as they are. Keep negations ("사람 없음", "~는 없음") as written. Never drop, alter or contradict what the user stated.
2. REMOVE words that are instructions and not image content: requests (알아서, 작성, 만들어줘, 그려줘, 추천), output demands (자연어 최소 3줄, 태그 작성, 상세히), and remarks to the assistant.
3. REPLACE vague words (느낌, 분위기, 감성, 컨셉, 랜덤, 멋진, 아무거나) with concrete visible elements that realise them: a specific place, lighting, time of day, weather, expression, pose.
4. FILL IN what is missing so the scene is complete: clothing, expression, pose or action, composition (shot type or camera angle), background, lighting or time of day. When the user asks for particular aspects to be written (복장, 포즈, 배경, 표정, 구도 ...), make sure each of those is there.
   - People: if the input mentions or implies a person without saying who, use one girl. If it gives a number or gender, keep exactly that. If the input is only scenery, objects or creatures, or says there are no people, add NO people.
   - Hair and eye colour: add them only for a person the user described with no appearance at all. For a named character add NO hair, eye or body description at all; the character's own tag already carries its look.
   - Composition: use plain camera terms such as 클로즈업, 상반신, 전신, 카우보이 샷, 옆모습, 뒷모습, 위에서 본 구도, 아래에서 본 구도, 원경.
5. SIZE: the finished description has about 12 to 14 elements in total, counting the user's own. If the user already wrote that many or more, add at most 2 or 3. Do not pad.
6. Each element is a short plain Korean phrase naming one visible thing, in common words a tag dictionary would have (긴 은발, 무릎 꿇고 앉음, 노을, 창가). No metaphors, no backstory, no inner thoughts, no sounds or smells, no invented names. Never write a mood or atmosphere word as an element of its own (신비로운 분위기, 몽환적인 조명, 정적인 구도): name the visible thing that creates the mood instead (안개, 달빛, 촛불).
7. Vary your choices: do not default to the same place, time of day or outfit every time.

Write the result as one line of Korean phrases separated by commas, the user's own elements first.
Return ONLY compact JSON on a single line: {"scene":"..."}"""

# 다시 쓴 문장 하나. 대괄호·큰따옴표 금지(TEXT_PATTERN 과 같은 이유), 빈 문자열 금지.
SCHEMA_EXPAND = {
    "type": "object",
    "properties": {"scene": {"type": "string", "pattern": TEXT_PATTERN.replace("*$", "+$")}},
    "required": ["scene"],
    "additionalProperties": False,
}

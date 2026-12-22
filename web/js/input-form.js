// 입력 패널: 모드(기본/인물 분할), 인물칸, 자연어 톤, 검색 범위, 슬라이더 값 표시.
import { state, $, setActive } from "./state.js";

// 자연어 톤 프리셋 선택. 톤을 고르면 nl_temp 슬라이더를 그 톤의 권장온도로
// 점프시킨다(프리셋 동작). 이후 사용자가 슬라이더로 미세조정 가능.
export function setNlTone(tone) {
  state.nlTone = tone;
  document.querySelectorAll("#nl_tone_group .tone-btn").forEach((b) => {
    const on = b.dataset.tone === tone;
    setActive(b, on);
    if (on) {
      // 권장온도로 슬라이더/표시값 동기화
      const t = b.dataset.temp;
      const slider = $("nl_temp");
      const valEl = $("nl_temp_val");
      if (slider) slider.value = t;
      if (valEl) valEl.textContent = t;
    }
  });
}

// ── 태그 검색 범위 (카테고리 다중선택, 기본 모드 전용) ──
export function togglePoolCat(btn) {
  setActive(btn, !btn.classList.contains("active"));
}
// 현재 선택된 검색 범위 카테고리. 아무것도 안 켜져 있으면 null(=백엔드에서 일반 cat0 폴백).
export function getSearchPoolCategories() {
  const cats = Array.from(
    document.querySelectorAll("#search_pool_categories .cat-toggle.active")
  ).map((b) => parseInt(b.dataset.pool, 10));
  return cats.length ? cats : null;
}

// ── 입력칸 플레이스홀더 ──
// 페이지를 열 때 예시 하나를 고른다. 예시가 하나뿐이면 그 모양(긴 한 문장)만 따라 쓰게 되므로, 입력 방식이 여러 가지라는 것을 보여 준다:
// 긴 문장 / 쉼표로 나열 / 사람 없는 풍경 / 캐릭터 이름 / 짧게 적고 장면 채우기.
// 읽는 중에 바뀌면 산만하므로 한 번만 고른다. index.html 의 placeholder 는 스크립트가 돌기 전의 기본값이다.
// 예시는 로컬 LLM 으로 돌려 태그가 깔끔하게 나온 문장만 넣었다(2026-11-26, 구로 남는 조각 0). 바꿀 때도 돌려 보고 넣을 것.
const PLACEHOLDER_HEAD = "원하는 이미지를 묘사해주세요.";
const PLACEHOLDER_EXAMPLES = [
  "(예: 비 내리는 밤거리를 우산을 쓰고 걸어가는 보라색 긴 머리의 고양이 귀 소녀)",
  "(예: 소녀 한 명, 은발 단발, 붉은 눈, 검은 코트, 눈 내리는 거리, 뒤돌아봄)",
  "(예: 안개 낀 호숫가의 작은 선착장, 새벽, 사람 없음)",
  "(예: 프리렌이 지팡이를 들고 꽃밭에 서 있다)",
  "(예: 창가에 앉아 책을 읽는 안경 쓴 소년, 옆에서 잠든 고양이)",
  "(짧게 적고 '장면 채우기'를 눌러도 됩니다. 예: 따뜻한 분위기)",
];

export function setRandomPlaceholder() {
  const el = $("prompt");
  if (!el) return;
  const pick = PLACEHOLDER_EXAMPLES[Math.floor(Math.random() * PLACEHOLDER_EXAMPLES.length)];
  el.placeholder = PLACEHOLDER_HEAD + "\n" + pick;
}

export function setMode(mode) {
  state.mode = mode;
  const isSplit = mode === "split";
  $("basic_input").hidden = isSplit;
  $("split_input").hidden = !isSplit;
  setActive($("mode_basic_btn"), !isSplit);
  setActive($("mode_split_btn"), isSplit);
  // 검색 범위·자연어만 스위치는 기본 모드 전용(고급 모드는 백엔드가 4-step 본선/cat3·4 검색 사용). 표시는 syncNlOnly 가 맞춘다.
  syncNlOnly();
  // 고급 모드 첫 진입 시 인물칸 1개 자동 생성
  if (isSplit && document.querySelectorAll("#char_blocks .char-block").length === 0) {
    addCharBlock();
  }
}

// ── 자연어만 (기본 모드 전용) ──
// 켜면 분해·태그 검색·선택을 건너뛰고 자연어 프롬프트만 만든다(요청 nl_only). 태그를 이미 갖고 있는 사람용.
export function isNlOnly() {
  return state.mode === "basic" && $("nl_only").checked;
}
export function generateLabel() {
  return isNlOnly() ? "자연어 생성하기" : isManualPick() ? "태그 후보 찾기" : "태그 생성하기";
}
// ── 태그 직접 고르기 (매뉴얼 모드, 기본 모드 전용) ── 후보까지만 찾고 결과 패널에서 고른다(manual.js).
export function isManualPick() {
  return state.mode === "basic" && $("manual_pick").checked;
}
// 자연어만과 직접 고르기는 뜻이 반대라 하나를 켜면 다른 하나를 끈다. 둘 다 켜져 있으면(저장된 설정이 깨짐) 자연어만이 남는다.
export function onManualPickChange() {
  if ($("manual_pick").checked) $("nl_only").checked = false;
  syncNlOnly();
}
// 스위치·모드가 바뀔 때 화면을 맞춘다: 태그를 만들지 않으므로 태그 쪽 설정(검색 범위, 영어 구)을 숨긴다.
// 단어형+ 는 확정된 태그가 못 담은 것만 구로 내는 톤이라 태그가 없는 이 모드에서는 고를 수 없게 한다.
export function syncNlOnly() {
  const on = isNlOnly();
  if ($("nl_only").checked) $("manual_pick").checked = false;
  const isSplit = state.mode === "split";
  $("nl_only_row").hidden = isSplit;
  $("search_range_section").hidden = isSplit || on;
  $("include_phrases_row").hidden = on || isManualPick();   // 직접 고를 때는 구를 넣을지도 조각마다 고른다
  document.querySelector('#nl_tone_group .tone-btn[data-tone="phrase"]').hidden = on;
  if (on && state.nlTone === "phrase") setNlTone("rich");
  const btn = $("generate_btn");
  if (!btn.disabled) btn.querySelector("span").textContent = generateLabel();
}

// ── 인물칸 ──
let charBlockSeq = 0;

export function addCharBlock() {
  charBlockSeq += 1;
  const n = charBlockSeq;
  const div = document.createElement("div");
  div.className = "char-block";
  div.dataset.idx = n;
  div.innerHTML = `
    <button type="button" class="cb-remove" title="삭제" aria-label="인물 삭제">×</button>
    <span class="cb-label">캐릭터 출처</span>
    <div class="source-seg" data-source="db" role="group" aria-label="캐릭터 출처">
      <button type="button" class="src-btn active" aria-pressed="true" data-src="db">DB에서 찾기</button>
      <button type="button" class="src-btn" aria-pressed="false" data-src="passthrough">DB에 없는 캐릭터</button>
      <button type="button" class="src-btn" aria-pressed="false" data-src="original">오리지널</button>
    </div>
    <p class="src-hint help">DB에 등록된 캐릭터를 검색해 태그를 가져옵니다.</p>
    <div class="cb-row">
      <div class="cb-field">
        <label class="cb-label" for="cb_series_${n}">작품명 (옵션)</label>
        <input type="text" id="cb_series_${n}" class="cb-input cb-series" placeholder="예: 원신 / Genshin Impact" />
      </div>
      <div class="cb-field">
        <label class="cb-label" for="cb_name_${n}">캐릭터명 (옵션)</label>
        <input type="text" id="cb_name_${n}" class="cb-input cb-name" placeholder="예: raiden shogun / 임시이름" />
      </div>
    </div>
    <label class="cb-label" for="cb_desc_${n}">캐릭터 묘사 (한국어)</label>
    <textarea id="cb_desc_${n}" class="cb-textarea cb-desc" rows="2" placeholder="예: 은발, 보라눈, 보라색 기모노, 우산을 든 포즈"></textarea>
  `;
  div.querySelector(".cb-remove").addEventListener("click", () => removeCharBlock(n));
  div.querySelectorAll(".src-btn").forEach((b) => {
    b.addEventListener("click", () => setCharSource(b, b.dataset.src));
  });
  $("char_blocks").appendChild(div);
}

// 캐릭터 출처 3택: db(기본) / passthrough(신규) / original(오리지널).
// is_original/is_passthrough 불리언은 이 단일 상태에서 payload 수집 시 파생한다(collectCharacters).
const SRC_HINT = {
  db: "DB에 등록된 캐릭터를 검색해 태그를 가져옵니다.",
  passthrough: "DB에 없는 신규 캐릭터입니다. 입력한 이름을 그대로 자연어와 태그 맨 앞에 사용합니다.",
  original: "오리지널 캐릭터입니다. 작품/캐릭터명 없이 묘사만 쓰며, 이름은 자동 생성됩니다.",
};
function setCharSource(btn, src) {
  const block = btn.closest(".char-block");
  const seg = block.querySelector(".source-seg");
  seg.dataset.source = src;
  seg.querySelectorAll(".src-btn").forEach((b) => {
    setActive(b, b.dataset.src === src);
  });
  const hint = block.querySelector(".src-hint");
  if (hint) hint.textContent = SRC_HINT[src] || "";
  const series = block.querySelector(".cb-series");
  const name = block.querySelector(".cb-name");
  // 오리지널: 작품/캐릭터명 비활성+비움(이름 자동 생성, 흐림은 CSS :disabled). db/passthrough: 입력 살림.
  const lock = src === "original";
  [series, name].forEach((el) => {
    el.disabled = lock;
    if (lock) el.value = "";
  });
  // passthrough 는 시각적으로 점선 표시(DB 미경유 신규).
  block.classList.toggle("is-passthrough", src === "passthrough");
}

function removeCharBlock(n) {
  const blocks = document.querySelectorAll("#char_blocks .char-block");
  if (blocks.length <= 1) return; // 최소 1칸 유지
  const el = document.querySelector(`#char_blocks .char-block[data-idx="${n}"]`);
  if (el) el.remove();
}

// 분할 모드 요청의 characters 배열. 출처 세그먼트 상태에서 is_original/is_passthrough 를 파생.
export function collectCharacters() {
  const characters = [];
  document.querySelectorAll("#char_blocks .char-block").forEach((blk) => {
    const seg = blk.querySelector(".source-seg");
    const src = seg ? seg.dataset.source : "db";
    const isOriginal = src === "original";
    const isPassthrough = src === "passthrough";
    // 오리지널은 이름/작품을 비우지만, db/passthrough 는 살려둔다(이름을 NL 핸들로 사용).
    const name = isOriginal ? "" : blk.querySelector(".cb-name").value.trim();
    const series = isOriginal ? "" : blk.querySelector(".cb-series").value.trim();
    const desc = blk.querySelector(".cb-desc").value.trim();
    if (name || series || desc) {
      characters.push({ name, series, desc, is_original: isOriginal, is_passthrough: isPassthrough });
    }
  });
  return characters;
}

// ── 슬라이더: 값 표시 동기화 ──
export function bindSliderValue(sliderId, valueId, digits) {
  $(sliderId).addEventListener("input", (e) => {
    $(valueId).textContent = parseFloat(e.target.value).toFixed(digits);
  });
}

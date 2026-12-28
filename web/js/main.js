// 진입점: 마크업의 버튼·입력에 동작을 연결하고 초기 상태를 만든다.
// (예전 인라인 onclick/oninput 속성을 여기로 옮겼다. 마크업은 index.html 에만 있다.)
import { state, $, setActive } from "./state.js";
import { initTooltip } from "./tooltip.js";
import { acEnsureLoaded, setOnTagDataBuilt } from "./tag-data.js";
import { makeAutocomplete } from "./autocomplete.js";
import {
  setMode, addCharBlock, setNlTone, togglePoolCat, bindSliderValue, setRandomPlaceholder, syncNlOnly,
  onManualPickChange,
} from "./input-form.js";
import {
  setArtistPrefix, setFixedPos, setFixedPriority, onQualityInput, renderQualityBadges, addArtistRow,
} from "./fixed-tags.js";
import {
  displayResults, setWeightSyntax, updatePromptDisplay, onFinalEditInput, onFinalEditBlur,
  copyToClipboard, copyAll,
} from "./results.js";
import { toggleCat, setDirectClickMode, searchDirectDB, renderDirectDBResults } from "./direct-search.js";
import { generateTags, generatePicked, cancelGenerate, closeDuplicateModal } from "./generate.js";
import { expandScene, undoExpand, onPromptInput } from "./expand.js";
import { initReport, refreshReport } from "./report.js";
import { initManual } from "./manual.js";
import { initSidePanel } from "./side-panel.js";
import { initSettings } from "./settings.js";
import { initLangToggle } from "./lang-toggle.js";

const on = (el, type, fn) => el.addEventListener(type, fn);
const each = (selector, fn) => document.querySelectorAll(selector).forEach(fn);

initTooltip();

// ── 입력 패널 ──
on($("mode_basic_btn"), "click", () => setMode("basic"));
on($("mode_split_btn"), "click", () => setMode("split"));
// 장면 채우기: 입력칸의 글을 구체적인 장면으로 다시 써서 입력칸에 넣는다. 고친 뒤 생성은 따로 누른다.
on($("expand_btn"), "click", expandScene);
on($("expand_undo_btn"), "click", undoExpand);
on($("prompt"), "input", onPromptInput);
on($("add_char_btn"), "click", () => addCharBlock());
each("#nl_tone_group .tone-btn", (b) => on(b, "click", () => setNlTone(b.dataset.tone)));
each("#search_pool_categories .cat-toggle", (b) => on(b, "click", () => togglePoolCat(b)));
on($("nl_only"), "change", syncNlOnly);
on($("manual_pick"), "change", onManualPickChange);
on($("replace_underscores"), "change", updatePromptDisplay);
on($("escape_parentheses"), "change", updatePromptDisplay);
each("#weight_syntax_group .seg-btn", (b) => on(b, "click", () => setWeightSyntax(b)));

// ── 고정 태그 ──
each("#quality_pos_group .seg-btn", (b) => on(b, "click", () => setFixedPos("quality", b)));
each("#artist_pos_group .seg-btn", (b) => on(b, "click", () => setFixedPos("artist", b)));
each("#artist_prefix_group .seg-btn", (b) => on(b, "click", () => setArtistPrefix(b)));
each("#fixed_priority_group .seg-btn", (b) => on(b, "click", () => setFixedPriority(b)));
on($("fixed_quality"), "input", onQualityInput);
on($("add_artist_btn"), "click", () => addArtistRow());

// ── 슬라이더 값 표시 ──
bindSliderValue("nl_temp", "nl_temp_val", 1);
bindSliderValue("direct_threshold", "direct_threshold_val", 2);

// ── 생성 ──
on($("generate_btn"), "click", generateTags);
on($("cancel_btn"), "click", cancelGenerate);
on(document.querySelector("#dup_modal .dup-modal-btn"), "click", closeDuplicateModal);
// 버튼이 하나뿐인 안내라 Tab 은 그 버튼에 머문다
on($("dup_modal"), "keydown", (e) => {
  if (e.key === "Escape") closeDuplicateModal();
  if (e.key === "Tab") e.preventDefault();
});

// ── 직접조회 ──
on($("direct_query"), "keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing && !$("direct_search_btn").disabled) searchDirectDB();
});
each("#direct_categories .cat-toggle", (b) => on(b, "click", () => toggleCat(b)));
each("#direct_click_mode .mode-btn", (b) => on(b, "click", () => setDirectClickMode(b.dataset.clickmode)));
on($("direct_search_btn"), "click", searchDirectDB);

// ── 결과 패널 ──
// 편집칸: 상태 동기화 리스너를 자동완성보다 먼저 건다(예전 인라인 속성과 같은 순서).
const finalEdit = $("final_prompt_edit");
on(finalEdit, "input", onFinalEditInput);
on(finalEdit, "blur", onFinalEditBlur);
makeAutocomplete(finalEdit, $("ac_dropdown"), { onChoose: onFinalEditInput });
// 태그 데이터(CSV, 압축해서 약 7MB) 로드 시점: 편집칸 첫 포커스, 생성 요청, 직접조회 요청(generate.js·direct-search.js).
// 결과 뱃지 호버 설명(tagInfo)도 이 데이터를 쓴다. 예전엔 편집칸 포커스에서만 로드해서,
// 편집칸을 안 건드리면 뱃지가 전부 "설명을 찾을 수 없습니다"였다.
// 페이지 로드 때 받지 않는 건 생성하지 않는 방문자까지 그만큼을 받지 않게 하려는 것.
finalEdit.addEventListener("focus", acEnsureLoaded, { once: true });
// 데이터가 결과보다 늦게 준비되면 이미 뜬 뱃지의 설명·카테고리 색을 다시 채운다.
setOnTagDataBuilt(() => {
  displayResults();
  if (state.directResults) renderDirectDBResults();
  refreshReport();   // 열려 있는 리포트의 태그 설명
});
initReport();
initManual(generatePicked);
initLangToggle();

each(".copy-btn[data-copy]", (b) => on(b, "click", () => copyToClipboard(b.dataset.copy)));
on($("copy_all_btn"), "click", copyAll);

// ── 초기 상태 ──
each(".mode-btn, .tone-btn, .cat-toggle, .seg-btn", (b) => setActive(b, b.classList.contains("active")));   // aria-pressed 를 마크업의 켜짐 표시에 맞춘다
initSettings();   // 지난번 설정을 되살린다. 아래는 되살린 값에 화면을 맞춘다
syncNlOnly();
setRandomPlaceholder();
if (!document.querySelector("#artist_rows .artist-row")) addArtistRow();
renderQualityBadges();
initSidePanel();   // 맨 뒤: 위에서 맞춘 값을 읽어 제목 줄에 적는다

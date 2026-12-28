// 결과 패널: Danbooru 태그 뱃지(휠 가중치·클릭 삭제), 편집칸 동기화, 자연어/키워드/인물 그리드, 복사.
import { state, $, escapeHtml, setActiveIn } from "./state.js";
import {
  parseTagWeight, formatTagWeight, bumpToken, readFormatOptions, formatTagText,
  applyTagFormatting, splitTokens,
} from "./tag-format.js";
import { ac, tagInfo } from "./tag-data.js";
import {
  fixedSlots, withFixedTags, parsePassthroughNames, renderQualityBadges, syncArtistWeightMin,
} from "./fixed-tags.js";
import { renderDirectDBResults } from "./direct-search.js";
import { doCopy, flashCopied } from "./clipboard.js";
import { makeBadge, badgesIn, focusBadge } from "./badge.js";
import { t } from "./i18n.js";

const EMPTY_HTML = (text) => `<span class="empty-note">${text}</span>`;

// 가중치 표기 세그먼트(로컬/NAI)
export function setWeightSyntax(btn) {
  state.weightSyntax = btn.dataset.syntax;
  setActiveIn("#weight_syntax_group .seg-btn", (b) => b === btn);
  syncArtistWeightMin();
  renderQualityBadges();   // 퀄리티 뱃지 표기 갱신
  displayResults();
}

// 출력 형식 체크박스 변경
export function updatePromptDisplay() {
  displayResults();
  if (state.directResults) renderDirectDBResults();
}

// 단어형+ 로 만든 결과인가. 지금 고른 톤이 아니라 결과를 만든 톤으로 본다
// (생성한 뒤 톤 버튼만 바꿔도 이미 나온 결과의 모양과 복사 내용은 그대로여야 한다).
function isPhraseResult() {
  return !!state.result && state.result.nlTone === "phrase";
}

// 결과를 state.result 로 다시 그린다. 결과가 없으면 아무것도 하지 않는다.
export function displayResults() {
  if (!state.result) return;
  const data = state.result;
  const opts = readFormatOptions();

  $("empty_state").hidden = true;
  $("results_container").hidden = false;

  // 1. 자연어 프롬프트 처리
  const nlPromptBox = $("nl_prompt_box");
  // 단어형+ 는 뱃지를 모두 지워 빈 문자열이 돼도 상자를 남긴다(안내 문구가 뜬다).
  if (data.english_prompt || (isPhraseResult() && data.english_prompt !== undefined)) {
    nlPromptBox.hidden = false;
    // 단어형+(phrase)는 danbooru 그리드처럼 뱃지 + 휠 가중치로 렌더.
    // 그 외 톤(rich/plain)은 기존대로 평문 문장.
    if (isPhraseResult()) {
      renderNlPhraseBadges();
    } else {
      const nlEl = $("res_nl_prompt");
      nlEl.classList.remove("tag-list");
      nlEl.textContent = data.english_prompt;
    }
  } else {
    nlPromptBox.hidden = true;
  }
  renderUnmatchedNote(data);

  // 2. 최종 단보루 프롬프트 처리
  const finalPromptBox = $("res_final_prompt").closest(".result-box");
  // 빈 문자열(매칭 0개, 또는 사용자가 모두 지움)이면 상자를 남겨 편집칸에 다시 입력할 수 있게 한다.
  // 값이 아예 없을 때(아직 안 옴, 자연어만 모드)만 숨긴다.
  if (data.final_prompt !== undefined) {
    finalPromptBox.hidden = false;
    const finalContainer = $("res_final_prompt");
    finalContainer.innerHTML = "";
    renderedTags = data.final_prompt;

    // 고정 뱃지 (클릭 삭제 없음, 색상 토큰 1개)
    const addFixedBadge = (txt) => {
      const b = document.createElement("span");
      b.className = "tag fixed-badge";
      // 고정 태그는 언더스코어 치환/괄호 이스케이프를 받지 않고 입력 그대로 출력
      b.textContent = txt;
      b.setAttribute("data-tooltip", t("result.fixedTip"));
      finalContainer.appendChild(b);
    };
    // 앞 슬롯: 위치=맨앞으로 지정된 고정태그(우선순위순)
    const { front: fixedFront, back: fixedBack } = fixedSlots();
    fixedFront.forEach(addFixedBadge);

    // 퀄리티 뒤, DB 태그 앞: 패스스루(신규 캐릭터) 이름 배지.
    // DB를 못 뚫는 신규 캐릭터라 RAG 태그로는 안 나가므로 프론트에서 직접 끼운다.
    parsePassthroughNames().forEach((txt) => {
      const b = document.createElement("span");
      b.className = "tag passthrough-badge";
      b.textContent = formatTagText(txt, opts);
      b.setAttribute("data-tooltip", t("result.passthroughTip"));
      finalContainer.appendChild(b);
    });

    const tagsArray = splitTokens(data.final_prompt);

    tagsArray.forEach((token, idx) => {
      // 토큰은 "tag" 또는 "(tag:1.2)". 가중치를 분리해 코어 태그로 설명/색상 매칭.
      const { tag: coreTag, weight } = parseTagWeight(token);
      const info = tagInfo.get(coreTag.trim());
      const label = formatTagText(coreTag, opts);
      const el = makeBadge("tag deletable db-tag", {
        // 표시: 코어 태그에만 치환/이스케이프 적용, 가중치 표기는 그대로 감싼다.
        text: formatTagWeight(label, weight),
        name: label,
        desc: info ? info.desc || t("result.noDesc")
          : ac.ready ? t("result.descMissing") : t("result.descLoading"),
        // 위치(idx) 기반으로 정확히 그 토큰만 다룬다(중복 태그 안전).
        weight: () => tokenWeight(state.result.final_prompt, idx),
        bump: (delta) => bumpTagWeight(idx, delta),
        remove: () => {
          const toks = splitTokens(state.result.final_prompt);
          toks.splice(idx, 1);
          state.result.final_prompt = toks.join(", ");
          syncFinalEditFromData();
          displayResults();
        },
      });
      if (info) el.classList.add("tag-cat-" + info.category);
      finalContainer.appendChild(el);
    });

    // 뒤 슬롯: 위치=맨뒤로 지정된 고정태그(우선순위순)
    fixedBack.forEach(addFixedBadge);

    if (tagsArray.length === 0 && fixedFront.length === 0 && fixedBack.length === 0) {
      finalContainer.innerHTML = EMPTY_HTML(t("result.noTags"));
    }

    // textarea(편집칸)를 데이터와 동기화. 단 포커스 중이면 덮어쓰지 않음.
    syncFinalEditFromData();
  } else {
    finalPromptBox.hidden = true;
  }

  // 3. 키워드 처리 (한국어 + 영어)
  const kwBox = $("keywords_box");
  const hasKo = data.ko_units && data.ko_units.length > 0;
  const hasEn = data.keywords && data.keywords.length > 0;
  if (hasKo || hasEn) {
    kwBox.hidden = false;

    const koContainer = $("res_keywords_ko");
    koContainer.innerHTML = "";
    if (hasKo) {
      data.ko_units.forEach((kw) => {
        const el = document.createElement("span");
        el.className = "tag";
        el.textContent = kw;   // 한국어는 치환/이스케이프 불필요
        koContainer.appendChild(el);
      });
    }

    const enContainer = $("res_keywords_en");
    enContainer.innerHTML = "";
    if (hasEn) {
      data.keywords.forEach((kw) => {
        const el = document.createElement("span");
        el.className = "tag";
        el.textContent = formatTagText(kw, opts);
        enContainer.appendChild(el);
      });
    }
  } else {
    kwBox.hidden = true;
  }

  // 4. 인물 그리드 (분할 모드 전용)
  renderCharGrid(data, opts);
}

// 분할 모드: DB 에 없어 태그를 못 찾은 캐릭터 이름 안내
function renderUnmatchedNote(data) {
  const note = $("unmatched_note");
  const names = (data.characters || []).filter((ch) => ch.name_unmatched && ch.name).map((ch) => ch.name);
  note.hidden = names.length === 0;
  note.innerHTML = names.length
    ? '<span class="name-unmatched-note">' + t("result.unmatched", { names: names.map(escapeHtml).join(", ") }) + "</span>"
    : "";
}

function renderCharGrid(data, opts) {
  const gridBox = $("char_grid_box");
  const chars = data.characters || [];
  const bgTags = data.background_tags || [];
  if (!(chars.length > 0 || bgTags.length > 0)) {
    gridBox.hidden = true;
    return;
  }
  gridBox.hidden = false;
  const grid = $("res_char_grid");
  grid.innerHTML = "";
  const tagHtml = (tag) => '<span class="cc-tag">' + escapeHtml(formatTagText(tag, opts)) + "</span>";

  chars.forEach((ch, i) => {
    const card = document.createElement("div");
    card.className = "char-card";

    const head = ch.name
      ? escapeHtml(ch.name)
      : '<span class="cc-placeholder">' + t("result.charN", { n: ch.index || i + 1 }) + "</span>";
    const series = ch.series
      ? ' <span class="cc-series">[' + escapeHtml(ch.series) + "]</span>"
      : "";
    const miss = ch.name_unmatched
      ? ` <span class="cc-miss" title="${t("result.charMissTip")}">${t("result.charMiss")}</span>`
      : "";
    const pt = ch.is_passthrough
      ? ` <span class="cc-pass" title="${t("result.charPassTip")}">${t("result.passthrough")}</span>`
      : "";

    const tags = (ch.tags || []).map(tagHtml).join("");

    card.innerHTML =
      '<div class="cc-head">' + head + series + miss + pt + "</div>" +
      '<div class="cc-tags">' +
      (tags || `<span class="cc-empty">${t("result.charNoTags")}</span>`) +
      "</div>";
    grid.appendChild(card);
  });

  // 배경/공통 카드 (있을 때만)
  if (bgTags.length > 0) {
    const bg = document.createElement("div");
    bg.className = "char-card char-card-bg";
    bg.innerHTML =
      '<div class="cc-head">\u{1F310} ' + t("result.background") + "</div>" +
      '<div class="cc-tags">' + bgTags.map(tagHtml).join("") + "</div>";
    grid.appendChild(bg);
  }
}

// 지금 뱃지로 그려져 있는 final_prompt(편집칸에서 나갈 때 다시 그릴지 판단용)
let renderedTags = null;

// 토큰 문자열에서 idx 번째 토큰의 가중치(없으면 1.0)
const tokenWeight = (tokens, idx) => parseTagWeight(splitTokens(tokens)[idx]).weight;

// 특정 토큰의 가중치를 delta(±0.1)만큼 조절하고 final_prompt 갱신.
// idx 는 data.final_prompt 분해 배열에서의 위치(중복 태그 안전하게 위치 기반).
function bumpTagWeight(idx, delta) {
  if (!state.result || !state.result.final_prompt) return;
  const tokens = splitTokens(state.result.final_prompt);
  if (idx < 0 || idx >= tokens.length) return;
  // 내부 상태는 항상 로컬 표기로 저장(NAI 변환은 표시/복사 시 formatTagWeight 가).
  tokens[idx] = bumpToken(tokens[idx], delta);
  state.result.final_prompt = tokens.join(", ");
  syncFinalEditFromData();        // textarea 동기화
  displayResults();               // 뱃지 재렌더(가중치 표시 갱신)
}

// 단어형+(phrase) 출력을 danbooru 그리드처럼 뱃지로 렌더한다.
// danbooru 와 차이: 카테고리 색(tag-cat-N) 미적용(키워드 뱃지 스타일). 가중치·삭제는
// state.result.english_prompt 에 쓴다(final_prompt 와 분리). 따로 두면 다른 이유로 다시 그릴 때 고친 내용이 사라진다.
function renderNlPhraseBadges() {
  const c = $("res_nl_prompt");
  c.classList.add("tag-list");
  c.innerHTML = "";
  const tokens = splitTokens(state.result.english_prompt);
  if (tokens.length === 0) {
    c.innerHTML = EMPTY_HTML(t("result.noPhrases"));
    return;
  }
  tokens.forEach((token, idx) => {
    const { tag: core, weight } = parseTagWeight(token);
    const el = makeBadge("tag deletable nl-phrase-badge", {
      text: formatTagWeight(core, weight),   // 구는 치환/이스케이프 미적용(자연어)
      name: core,
      desc: "",
      weight: () => tokenWeight(state.result.english_prompt, idx),
      bump: (delta) => bumpNlPhraseWeight(idx, delta),
      remove: () => {
        const toks = splitTokens(state.result.english_prompt);
        toks.splice(idx, 1);
        state.result.english_prompt = toks.join(", ");
        renderNlPhraseBadges();
      },
    });
    c.appendChild(el);
  });
}

// 단어형+ 뱃지의 가중치를 delta(±0.1)만큼 조절. final_prompt 와 무관하게
// state.result.english_prompt 만 갱신 후 재렌더.
function bumpNlPhraseWeight(idx, delta) {
  const tokens = splitTokens(state.result.english_prompt);
  if (idx < 0 || idx >= tokens.length) return;
  tokens[idx] = bumpToken(tokens[idx], delta);
  state.result.english_prompt = tokens.join(", ");
  renderNlPhraseBadges();
}

// final_prompt(데이터) → textarea 표시. textarea 는 DB 태그만(고정태그 제외).
export function syncFinalEditFromData() {
  const ta = $("final_prompt_edit");
  if (!ta) return;
  // textarea 가 포커스 중이면 사용자가 타이핑 중일 수 있으니 덮어쓰지 않음.
  if (document.activeElement === ta) return;
  ta.value = (state.result && state.result.final_prompt) || "";
}

// textarea 입력 → final_prompt(데이터) 갱신. 입력 중에는 뱃지 재렌더 안 함(커서 보존).
export function onFinalEditInput() {
  const ta = $("final_prompt_edit");
  if (!ta || !state.result) return;
  // 쉼표 구분 그대로 저장(가중치 표기 (tag:1.2) 포함 가능). 빈 토큰 정리.
  const tokens = ta.value.split(",").map(t => t.trim()).filter(Boolean);
  state.result.final_prompt = tokens.join(", ");
}

// textarea blur → 정규화된 값으로 뱃지 재렌더 + textarea 재동기화.
export function onFinalEditBlur(e) {
  // 드롭다운은 autocomplete.js 가 자기 blur 리스너로 닫는다.
  // (예전 코드는 여기서 정의되지 않은 hideAc 를 불러 ReferenceError 로 멈췄고, 그래서 아래 재렌더가 안 됐다.)
  onFinalEditInput();
  // 바뀐 것이 없으면 다시 그리지 않는다. 뱃지를 새로 만들면 지금 누르거나 Tab 으로 옮겨 간 뱃지가 사라진다.
  if (state.result && state.result.final_prompt === renderedTags) {
    syncFinalEditFromData();
    return;
  }
  const list = $("res_final_prompt");
  const index = badgesIn(list).indexOf(e.relatedTarget);
  displayResults();
  if (index >= 0) setTimeout(() => focusBadge(list, index));   // 새로 그린 같은 자리의 뱃지로
}

// ── 복사 ──
// 결과의 Danbooru 태그 최종 문자열(복사용): DB 태그에만 치환/이스케이프(가중치 표기 보존),
// 고정 태그는 원형 유지.
function finalTagsForCopy() {
  return withFixedTags(applyTagFormatting(state.result.final_prompt || "", readFormatOptions()));
}

// 자연어 상자의 복사용 문자열. 단어형+ 는 뱃지에 보이는 가중치 표기(로컬/NAI)대로, 문장은 그대로.
// (구에는 치환/이스케이프를 적용하지 않는다. 뱃지 표시와 같다.)
function nlTextForCopy() {
  const text = state.result.english_prompt || "";
  return isPhraseResult()
    ? applyTagFormatting(text, { replaceUnderscores: false, escapeParentheses: false })
    : text;
}

export function copyToClipboard(elementId) {
  if (!state.result) return;
  let text = "";
  if (elementId === "res_final_prompt") {
    text = finalTagsForCopy();
  } else if (elementId === "res_nl_prompt") {
    text = nlTextForCopy();
  } else {
    text = $(elementId).textContent;
  }

  doCopy(text, () => {
    const btn = $(elementId).closest(".result-box").querySelector(".copy-btn");
    flashCopied(btn, t("result.copied"), 2000);
  });
}

export function copyAll() {
  if (!state.result) return;
  const combined = [finalTagsForCopy(), nlTextForCopy().trim()].filter(Boolean).join(". ");
  if (!combined) return;

  doCopy(combined, () => {
    flashCopied($("copy_all_btn"), t("result.copiedAll"), 2000);
  });
}


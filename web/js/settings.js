// 설정 기억: 옵션·고정 태그·표기를 이 브라우저(localStorage)에만 저장하고, 다음 방문 때 되살린다.
// 묘사 글과 인물칸은 저장하지 않는다(여럿이 쓰는 PC 에 남으면 곤란한 내용일 수 있다).
// 테마는 theme.js 가 따로 기억한다.
import { state, $, setActive } from "./state.js";
import { setMode, setNlTone } from "./input-form.js";
import { setArtistPrefix, setFixedPos, setFixedPriority, addArtistRow } from "./fixed-tags.js";
import { setWeightSyntax } from "./results.js";
import { setDirectClickMode } from "./direct-search.js";

const KEY = "danbooru-helper:settings";
const CHECKS = ["manual_pick", "nl_only", "include_phrases", "replace_underscores", "escape_parentheses"];
const SLIDERS = ["nl_temp", "direct_threshold"];

const activeValues = (selector, attr) =>
  [...document.querySelectorAll(selector + ".active")].map((b) => b.dataset[attr]);

function collect() {
  const s = {
    mode: state.mode,
    nlTone: state.nlTone,
    searchPool: activeValues("#search_pool_categories .cat-toggle", "pool"),
    weightSyntax: state.weightSyntax,
    quality: $("fixed_quality").value,
    qualityPos: state.fixedPos.quality,
    artistPos: state.fixedPos.artist,
    artistPrefix: state.artistPrefix,
    fixedPriority: state.fixedPriority,
    artists: [...document.querySelectorAll("#artist_rows .artist-row")]
      .map((r) => [r.querySelector(".artist-name").value, r.querySelector(".artist-weight").value])
      .filter(([name]) => name.trim()),
    directCats: activeValues("#direct_categories .cat-toggle", "cat"),
    directClickMode: state.directClickMode,
  };
  CHECKS.forEach((id) => { s[id] = $(id).checked; });
  SLIDERS.forEach((id) => { s[id] = $(id).value; });
  return s;
}

let lastSaved = "";
function save() {
  const json = JSON.stringify(collect());
  if (json === lastSaved) return;
  lastSaved = json;
  try { localStorage.setItem(KEY, json); } catch (e) { /* 저장이 막혀 있으면 기억만 안 된다 */ }
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    return s && typeof s === "object" ? s : null;
  } catch (e) {
    return null;
  }
}

// 저장된 값에 맞는 버튼이 지금 화면에 있을 때만 적용한다(옵션이 없어지거나 값이 깨졌으면 기본값 그대로).
function pick(selector, attr, value, apply) {
  const btn = [...document.querySelectorAll(selector)].find((b) => b.dataset[attr] === value);
  if (btn) apply(btn);
}
function restoreToggles(selector, attr, values) {
  if (!Array.isArray(values)) return;
  document.querySelectorAll(selector).forEach((b) => setActive(b, values.includes(b.dataset[attr])));
}

function restore(s) {
  CHECKS.forEach((id) => { if (typeof s[id] === "boolean") $(id).checked = s[id]; });
  pick("#nl_tone_group .tone-btn", "tone", s.nlTone, (b) => setNlTone(b.dataset.tone));
  // 톤을 고르면 온도가 권장값으로 바뀌므로 슬라이더는 그 뒤에
  SLIDERS.forEach((id) => {
    if (s[id] === undefined || Number.isNaN(parseFloat(s[id]))) return;
    $(id).value = s[id];
    $(id).dispatchEvent(new Event("input"));
  });
  restoreToggles("#search_pool_categories .cat-toggle", "pool", s.searchPool);
  restoreToggles("#direct_categories .cat-toggle", "cat", s.directCats);
  pick("#direct_click_mode .mode-btn", "clickmode", s.directClickMode, (b) => setDirectClickMode(b.dataset.clickmode));

  if (typeof s.quality === "string") $("fixed_quality").value = s.quality;
  pick("#quality_pos_group .seg-btn", "pos", s.qualityPos, (b) => setFixedPos("quality", b));
  pick("#artist_pos_group .seg-btn", "pos", s.artistPos, (b) => setFixedPos("artist", b));
  pick("#artist_prefix_group .seg-btn", "prefix", s.artistPrefix, setArtistPrefix);
  pick("#fixed_priority_group .seg-btn", "priority", s.fixedPriority, setFixedPriority);
  if (Array.isArray(s.artists)) {
    s.artists.forEach((a) => {
      if (!Array.isArray(a) || typeof a[0] !== "string") return;
      const w = parseFloat(a[1]);
      addArtistRow(a[0], Number.isNaN(w) ? "1.0" : w.toFixed(1));
    });
  }
  pick("#weight_syntax_group .seg-btn", "syntax", s.weightSyntax, setWeightSyntax);   // 작가 행의 가중치 하한도 맞춘다
  if (s.mode === "basic" || s.mode === "split") setMode(s.mode);
}

// 이벤트를 다 연결한 뒤에 부른다.
export function initSettings() {
  const s = load();
  if (s) {
    try { restore(s); } catch (e) { console.warn("저장된 설정을 되살리지 못함:", e); }
  }
  // 무엇이 바뀌었는지 따지지 않고, 조작이 멎으면 지금 값을 통째로 비교해 달라졌을 때만 쓴다.
  let timer = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 300); };
  ["click", "input", "change", "keyup", "wheel"].forEach((t) => document.addEventListener(t, later, { passive: true }));
  window.addEventListener("pagehide", save);
}

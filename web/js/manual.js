// 매뉴얼 모드("태그 직접 고르기"): 결과 패널에서 두 단계로 진행한다.
//   1단계  조각마다 후보를 펼쳐 놓고 사용자가 고른다. 후보는 /api/generate {candidates_only} 로 받는다.
//   2단계  고른 것을 {picked} 로 보내 태그를 확정하고 자연어를 만든다. 이때 1단계는 접히고, 다시 펼쳐 고칠 수 있다.
// 자동 결과의 "직접 고치기"도 같은 화면이다. 자동 생성이 태그와 함께 보내 둔 후보(data.edit)를 AI 가 고른 상태로 열고,
// 확정은 2단계와 같은 요청을 쓴다. 후보를 다시 찾지 않는다.
//
// 고르는 동안 서버에 열어 둔 요청은 없다(생성 줄이 동시 1건이라 열어 두면 다른 사용자가 멈춘다).
// 고른 내용은 state.pick(메모리)에만 있다. 새로고침하거나 새 후보를 찾으면 사라진다.
//
// 이름이 같은 태그도 미리 골라 두지 않는다. "이름 같음" 표시만 한다(쓰는 말과 태그의 뜻이 다른 경우가 많다).
import { state, $, escapeHtml as esc, announce } from "./state.js";
import { directSearch } from "./api.js";
import { t } from "./i18n.js";

const CAT_LABEL = { 1: t("cat.1"), 3: t("cat.3"), 4: t("cat.4"), 5: t("cat.5") };   // 일반(0)은 표시하지 않는다
const PEOPLE = [["girls", t("pick.girls"), "girl"], ["boys", t("pick.boys"), "boy"], ["others", t("pick.others"), "other"]];
const MAX_PEOPLE = 6;
const SEARCH_LIMIT = 10;
const SEARCH_THRESHOLD = 0.3;   // 직접 검색은 비슷한 순서로 10개까지 보여 주고 사용자가 뜻을 보고 고른다

// 태그 표시: 언더스코어→공백. ^_^ 같은 짧은 이모티콘 태그는 그대로(리포트와 같은 규칙).
const tagLabel = (tag) => (tag.length > 3 ? tag.replace(/_/g, " ") : tag);

// ── 상태 ──
// auto: 자동 결과를 고칠 자료인가. 그러면 닫아 둔 채로 시작하고, 결과의 "직접 고치기"를 눌러야 열린다.
export function startPick(pick, { id, prompt, categories, auto = false }) {
  state.pick = {
    id, prompt, categories, auto,
    done: false,     // 고른 것으로 결과를 만들었는가
    dirty: false,    // 결과에 반영하지 않은 고침이 있는가
    backup: null,    // 다시 열기 직전의 상태. "취소"가 되돌린다
    people: { ...pick.people },
    counted: { ...pick.people },   // 분해가 센 인원. 사용자가 고쳤는지 가릴 때 쓴다
    noHumans: pick.no_humans,
    countedNoHumans: pick.no_humans,
    droppedPeople: pick.dropped_people || [],
    units: pick.units.map((u) => ({
      ...u, tags: u.tags || [], phraseOn: !!u.phrase, phrase: u.phrase || u.en, removed: false, tool: null, query: "", note: "",
    })),
    open: !auto,
    onlyLeft: null,   // "안 고른 것만" 을 켠 순간에 안 고른 상태였던 조각 번호. 고르자마자 사라지지 않게 그 순간의 것을 들고 있는다
  };
  renderPick();
}

export function setPick(pick) {
  state.pick = pick;
  renderPick();
}

export function setPickOpen(open) {
  if (!state.pick) return;
  state.pick.open = open;
  renderPick();
}

// 결과를 두고 다시 연다. 취소하면 여기로 돌아온다.
function reopen() {
  state.pick.backup = structuredClone({ ...state.pick, backup: null });
  setPickOpen(true);
  announce(t("pick.sayOpened"));
  $("pick_title").focus({ preventScroll: true });
  $("pick_panel").scrollIntoView({ block: "start" });
}

function cancelReopen() {
  setPick(state.pick.backup);
  announce(t("pick.sayCancelled"));
  $(state.pick.done ? "pick_reopen_btn" : "pick_edit_btn").focus();
}

// 고른 것으로 태그가 확정됐다(2단계의 태그가 도착).
export function confirmPick() {
  Object.assign(state.pick, { done: true, dirty: false, backup: null });
  renderPick();
}

const phraseOf = (u) => (u.phraseOn ? u.phrase.replace(/[,\s]+/g, " ").trim() : "");
const isLeft = (u) => !u.removed && !u.tags.length && !phraseOf(u);
// 새로 생성하면 사라질 선택이 있는가
export const hasUnsaved = () =>
  !!state.pick && state.pick.dirty && state.pick.units.some((u) => u.removed || u.tags.length || u.phraseOn);

function peopleTags(p) {
  const out = [];
  PEOPLE.forEach(([key, , word]) => {
    const n = p.people[key];
    if (n === 1) out.push("1" + word);
    else if (n > 1) out.push((n >= MAX_PEOPLE ? "6+" : n) + word + "s");
  });
  return out.length ? out : p.noHumans ? ["no_humans"] : [];
}

// 미리보기. 순서는 서버(pipeline_manual.assemble_picked)와 같다: 인원 → 캐릭터 태그 → 나머지. 확정은 서버가 한다.
function previewTags(p) {
  const chars = [], body = [];
  p.units.filter((u) => !u.removed).forEach((u) => {
    u.tags.forEach((t) => {
      const c = u.cands.find((x) => x.tag === t);
      (c && c.category === 4 ? chars : body).push({ text: tagLabel(t) });
    });
    if (phraseOf(u)) body.push({ text: phraseOf(u), phrase: true });
  });
  const all = [...peopleTags(p).map((t) => ({ text: tagLabel(t) })), ...chars, ...body];
  return all.filter((x, i) => all.findIndex((y) => y.text === x.text) === i);
}

// 2단계 요청의 picked
export function pickedPayload() {
  const p = state.pick;
  return {
    ...p.people,
    no_humans: p.noHumans,
    people_edited: p.noHumans !== p.countedNoHumans || PEOPLE.some(([k]) => p.people[k] !== p.counted[k]),
    units: p.units.map((u) => ({
      kind: u.kind, ko: u.ko, en: u.en, cands: u.cands.map((c) => c.tag),
      tags: u.tags, phrase: phraseOf(u) || null, removed: u.removed,
    })),
  };
}

// ── 그리기 ──
function candHtml(u, c) {
  const on = !u.removed && u.tags.includes(c.tag);
  const marks =
    (c.same_name ? `<span class="rp-badge">${t("pick.sameName")}</span>` : "") +
    (CAT_LABEL[c.category] ? `<span class="rp-badge">${CAT_LABEL[c.category]}</span>` : "") +
    (c.found ? `<span class="rp-badge">${t("pick.found")}</span>` : "");
  return `<button type="button" class="pk-cand" data-act="cand" data-tag="${esc(c.tag)}" aria-pressed="${on}">
    <span class="pk-cand-head"><b>${esc(tagLabel(c.tag))}</b>${marks}</span>
    <span class="pk-cand-desc">${esc(c.definition || t("pick.noDesc"))}</span></button>`;
}

function statusHtml(u) {
  if (u.removed) return `<span class="rp-badge">${t("pick.removed")}</span>`;
  if (isLeft(u)) return `<span class="rp-badge warn">${t("pick.left")}</span>`;
  const parts = [u.tags.length && t("pick.statusTags", { n: u.tags.length }), phraseOf(u) && t("pick.statusPhrase")].filter(Boolean);
  return `<span class="rp-badge ok">${parts.join(" · ")}</span>`;
}

function toolHtml(u, i) {
  const phrase = u.phraseOn
    ? `<div class="pk-tool"><label for="pk_phrase_${i}">${t("pick.phraseInput")}</label>
        <input type="text" id="pk_phrase_${i}" data-field="phrase" maxlength="500" value="${esc(u.phrase)}" /></div>`
    : "";
  const search = u.tool === "search"
    ? `<div class="pk-tool"><label for="pk_query_${i}">${t("pick.searchInput")}</label>
        <div class="pk-search"><input type="text" id="pk_query_${i}" data-field="query" value="${esc(u.query)}" />
        <button type="button" class="btn-generate btn-secondary" data-act="find">${t("pick.find")}</button></div></div>`
    : "";
  return phrase + search + (u.note ? `<p class="help" role="status">${esc(u.note)}</p>` : "");
}

function unitHtml(u, i) {
  const act = (name, label, on) =>
    `<button type="button" class="cat-toggle${on ? " active" : ""}" data-act="${name}" aria-pressed="${on}">${label}</button>`;
  return `<div class="pk-unit-head"><h4>${esc(u.ko)}</h4><span class="rp-sub">${esc(u.en)}</span>
      ${u.kind === "character" ? `<span class="rp-badge">${CAT_LABEL[4]}</span>` : ""}<span class="pk-status">${statusHtml(u)}</span></div>
    <div class="pk-cands">${u.cands.map((c) => candHtml(u, c)).join("") || `<span class="rp-none">${t("pick.noCands")}</span>`}</div>
    <div class="chip-group">${act("phrase", t("pick.actPhrase"), u.phraseOn && !u.removed)}${act("search", t("pick.actSearch"), u.tool === "search")}${act("remove", t("pick.actRemove"), u.removed)}</div>
    ${toolHtml(u, i)}`;
}

const unitEl = (i) => document.querySelector(`#pick_units .pk-unit[data-i="${i}"]`);

// 조각 하나만 다시 그린다. 포커스와 입력 커서는 같은 자리로 되돌린다.
function renderUnit(i) {
  const u = state.pick.units[i], el = unitEl(i), a = document.activeElement;
  let back = null;
  if (el.contains(a)) {
    back = a.dataset.tag !== undefined ? `[data-tag="${CSS.escape(a.dataset.tag)}"]`
      : a.dataset.act ? `[data-act="${a.dataset.act}"]` : a.id ? "#" + a.id : null;
  }
  el.classList.toggle("is-removed", u.removed);
  el.innerHTML = unitHtml(u, i);
  const target = back && el.querySelector(back);
  if (target) target.focus({ preventScroll: true });
}

function renderPeople() {
  const p = state.pick;
  const none = PEOPLE.every(([k]) => !p.people[k]);
  $("pick_people").innerHTML =
    PEOPLE.map(([key, label]) => {
      const n = p.people[key];
      return `<span class="pk-count" role="group" aria-label="${t("pick.peopleGroup", { label })}"><span>${label}</span>
        <button type="button" class="pk-step" data-people="${key}" data-step="-1" aria-label="${t("pick.peopleLess", { label })}" ${n ? "" : "disabled"}>−</button>
        <b>${n >= MAX_PEOPLE ? "6+" : n}</b>
        <button type="button" class="pk-step" data-people="${key}" data-step="1" aria-label="${t("pick.peopleMore", { label })}" ${n < MAX_PEOPLE ? "" : "disabled"}>+</button></span>`;
    }).join("") +
    (none ? `<button type="button" class="cat-toggle${p.noHumans ? " active" : ""}" data-people="none" aria-pressed="${p.noHumans}">${t("pick.noHumans")}</button>` : "") +
    (p.droppedPeople.length ? `<span class="rp-sub">${t("pick.countedAsPeople", { words: p.droppedPeople.map((s) => esc(s.split("/")[0])).join(", ") })}</span>` : "");
}

function renderSummary() {
  const p = state.pick;
  const left = p.units.filter(isLeft).length;
  const tags = previewTags(p);
  $("pick_left").textContent = left ? t("pick.leftCount", { n: left }) : t("pick.allPicked");
  $("pick_only_left").checked = !!p.onlyLeft;
  $("pick_preview").innerHTML = tags.length
    ? tags.map((x) => `<span class="rp-chip${x.phrase ? " phrase" : ""}">${esc(x.text)}</span>`).join("")
    : `<span class="rp-none">${t("pick.nonePicked")}</span>`;
  const removed = p.units.filter((u) => u.removed).length;
  $("pick_done_text").textContent =
    [t("pick.tagCount", { n: tags.length }), left && t("pick.leftCount", { n: left }), removed && t("pick.removedCount", { n: removed })].filter(Boolean).join(" · ");
}

function applyFilter() {
  const only = state.pick.onlyLeft;
  state.pick.units.forEach((u, i) => { unitEl(i).hidden = !!only && !only.has(i); });
}

export function renderPick() {
  const p = state.pick;
  $("pick_edit_btn").hidden = !p || !p.auto || p.done || p.open;
  $("pick_panel").hidden = !p || !(p.open || p.done);
  if (!p) {
    $("pick_units").innerHTML = "";
    return;
  }
  if (p.open) $("empty_state").hidden = true;
  $("pick_body").hidden = !p.open;
  $("pick_done").hidden = p.open || !p.done;
  $("pick_title").textContent = p.auto ? t("pick.titleEdit") : t("pick.titlePick");
  $("pick_intro").textContent = p.auto
    ? t("pick.introEdit")
    : t("pick.introPick");
  $("pick_done_label").textContent = p.auto ? t("pick.doneEdit") : t("pick.donePick");
  $("pick_cancel_btn").hidden = !p.backup;
  $("pick_units").innerHTML = p.units.length
    ? p.units.map((u, i) => `<section class="pk-unit${u.removed ? " is-removed" : ""}" data-i="${i}">${unitHtml(u, i)}</section>`).join("")
    : `<p class="help">${t("pick.noUnits")}</p>`;
  renderPeople();
  renderSummary();
  applyFilter();
}

// ── 조작 ──
async function find(i) {
  const pick = state.pick, u = pick.units[i];
  const query = u.query.trim();
  if (!query) return;
  u.note = t("pick.searching");
  renderUnit(i);
  try {
    // 캐릭터 조각은 작품·캐릭터에서, 나머지는 후보를 찾을 때와 같은 검색 범위에서 찾는다
    const categories = u.kind === "character" ? [3, 4] : pick.categories || [0];
    const data = await directSearch({ query, threshold: SEARCH_THRESHOLD, categories });
    const fresh = (data.results || []).slice(0, SEARCH_LIMIT).filter((r) => !u.cands.some((c) => c.tag === r.tag));
    // 전에 찾은 것 중 고르지 않은 것은 치운다(찾을 때마다 쌓이지 않게)
    u.cands = u.cands.filter((c) => !c.found || u.tags.includes(c.tag))
      .concat(fresh.map((r) => ({ tag: r.tag, category: r.category, definition: r.definition, found: true })));
    u.note = fresh.length ? t("pick.searchAdded", { query, n: fresh.length }) : t("pick.searchNothing", { query });
  } catch (e) {
    u.note = e.message || t("pick.searchFailed");
  }
  if (state.pick === pick) renderUnit(i);   // 그 사이 새 후보를 찾았으면 화면에 없는 조각이다
}

function onUnitClick(e) {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const i = +btn.closest(".pk-unit").dataset.i;
  const u = state.pick.units[i];
  const act = btn.dataset.act;
  if (act === "find") { find(i); return; }
  if (act === "cand") {
    const tag = btn.dataset.tag;
    // 뺀 조각의 후보를 누르면 도로 넣으면서 그 태그를 고른다
    if (u.removed) { u.removed = false; if (!u.tags.includes(tag)) u.tags.push(tag); }
    else u.tags = u.tags.includes(tag) ? u.tags.filter((x) => x !== tag) : [...u.tags, tag];
  } else if (act === "phrase") {
    u.phraseOn = u.removed ? true : !u.phraseOn;
    u.removed = false;
  } else if (act === "search") {
    u.tool = u.tool === "search" ? null : "search";
    u.note = "";
  } else if (act === "remove") {
    u.removed = !u.removed;   // 골라 둔 것은 지우지 않는다. 다시 누르면 그대로 돌아온다
  }
  if (act !== "search") state.pick.dirty = true;
  renderUnit(i);
  renderSummary();
  if (act === "search" && u.tool) $("pk_query_" + i).focus();
}

function onUnitInput(e) {
  const field = e.target.dataset.field;
  if (!field) return;
  const box = e.target.closest(".pk-unit");
  const u = state.pick.units[+box.dataset.i];
  u[field] = e.target.value;
  if (field === "phrase") {
    state.pick.dirty = true;
    box.querySelector(".pk-status").innerHTML = statusHtml(u);
    renderSummary();
  }
}

function onPeopleClick(e) {
  const btn = e.target.closest("[data-people]");
  if (!btn) return;
  const p = state.pick, key = btn.dataset.people;
  if (key === "none") p.noHumans = !p.noHumans;
  else {
    p.people[key] = Math.min(MAX_PEOPLE, Math.max(0, p.people[key] + +btn.dataset.step));
    p.noHumans = false;
  }
  p.dirty = true;
  renderPeople();
  renderSummary();
  const again = $("pick_people").querySelector(`[data-people="${key}"]${btn.dataset.step ? `[data-step="${btn.dataset.step}"]` : ""}`);
  if (again && !again.disabled) again.focus({ preventScroll: true });
}

export function initManual(onGenerate) {
  $("pick_units").addEventListener("click", onUnitClick);
  $("pick_units").addEventListener("input", onUnitInput);
  $("pick_units").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.target.dataset.field !== "query") return;
    e.preventDefault();
    find(+e.target.closest(".pk-unit").dataset.i);
  });
  $("pick_people").addEventListener("click", onPeopleClick);
  $("pick_only_left").addEventListener("change", (e) => {
    const p = state.pick;
    p.onlyLeft = e.target.checked ? new Set(p.units.flatMap((u, i) => (isLeft(u) ? [i] : []))) : null;
    applyFilter();
  });
  $("pick_go_btn").addEventListener("click", onGenerate);
  $("pick_reopen_btn").addEventListener("click", reopen);
  $("pick_edit_btn").addEventListener("click", reopen);
  $("pick_cancel_btn").addEventListener("click", cancelReopen);
}

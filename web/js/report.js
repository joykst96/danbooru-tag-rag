// 생성 리포트 모달: 방금 끝난 생성 1건이 어떤 과정으로 만들어졌는지 보여준다.
// (운영자용 log_viewer.html 의 상세 화면에서 목록·검색·빌드 정보·원본 JSON 을 뺀 것)
//
// 리포트는 생성 스트림의 마지막 줄로만 온다(core/api.py _report_event). 다시 받아올 API 가 없다.
// 그래서 state.report(메모리)에만 두고, localStorage·IndexedDB·URL 어디에도 넣지 않는다.
//   - 새로고침하면 사라진다.
//   - 새 생성을 시작하면 generate.js 가 clearReport() 로 지운다.
import { state, $, escapeHtml as esc } from "./state.js";
import { tagInfo, ac } from "./tag-data.js";
import { doCopy } from "./clipboard.js";
import { hideTooltip } from "./tooltip.js";
import { t, tOr, locale } from "./i18n.js";

const STATUS_LABEL = { ok: t("report.statusOk"), error: t("report.statusError") };
const MANUAL = new Set(["candidates", "manual"]);   // 매뉴얼 모드의 두 단계
// 서버 단계 키 → 화면 이름. 분해는 한국어·영어 조각을 한 번에 내므로 english 는 길이 0 이라 표시되지 않는다.
const stageLabel = (k) => tOr("report.stage." + k, k.replace(/^character(\d+)$/, (_, n) => t("report.stageCharacter", { n })));

const sec = (ms) => (ms == null ? "–" : ms < 1000 ? ms + "ms" : t("report.seconds", { n: (ms / 1000).toFixed(ms < 10000 ? 1 : 0) }));
// 태그 표시: 언더스코어→공백. ^_^ 같은 짧은 이모티콘 태그는 그대로.
const tagLabel = (tag) => (tag.length > 3 ? tag.replace(/_/g, " ") : tag);
const NONE = `<span class="rp-none">${t("report.none")}</span>`;

// ── 태그 칩 ──
// 태그 사전(/danbooru-tags.csv → tagInfo)에 있는 태그는 호버하면 설명이 뜬다(tooltip.js 가 data-tooltip 을 읽는다).
function chip(tag, cls = "") {
  tag = String(tag);
  if (tag.startsWith("phrase:")) {
    return `<span class="rp-chip phrase" data-tooltip="${t("report.phraseTip")}">${esc(tag.slice(7))}</span>`;
  }
  const info = tagInfo.get(tag);
  const tip = info ? ` data-tooltip="${esc(info.desc || t("report.noDesc"))}"` : "";
  return `<span class="rp-chip ${cls}"${tip}>${esc(tagLabel(tag))}</span>`;
}
const chips = (arr, cls = () => "") =>
  arr && arr.length ? `<div class="rp-chips">${arr.map((tag) => chip(tag, cls(tag))).join("")}</div>` : NONE;
// 태그가 아닌 글(분해 조각 등): 사전 조회·표기 변환 없이 그대로
const plainChips = (arr, cls = "") =>
  arr && arr.length ? `<div class="rp-chips">${arr.map((s) => `<span class="rp-chip ${cls}">${esc(s)}</span>`).join("")}</div>` : NONE;

// ── 복사 버튼 ── (렌더할 때마다 버퍼를 새로 채운다)
let copyBuf = [];
function copyBtn(text) {
  copyBuf.push(String(text ?? ""));
  return `<button type="button" class="copy-btn rp-copy" data-rp-copy="${copyBuf.length - 1}">${t("report.copy")}</button>`;
}

const section = (title, body, copy = "") =>
  `<section class="rp-section"><div class="rp-section-head"><h3>${title}</h3>${copy}</div>${body}</section>`;
const kv = (rows) =>
  `<dl class="rp-kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;

function renderSettings(r) {
  const q = r.request || {};
  const rows = [
    [t("report.setTone"), esc(tOr("tone." + q.nl_tone, t("tone.rich")))],
    [t("report.setTemp"), q.nl_temperature == null ? t("report.setTempDefault") : esc(q.nl_temperature)],
  ];
  // 자연어만 모드는 태그를 만들지 않으므로 태그 쪽 설정은 적지 않는다
  if (r.mode !== "nl_only") {
    if (r.mode !== "split") {
      const cats = q.search_categories && q.search_categories.length ? q.search_categories : [0];
      rows.push([t("report.setRange"), esc(cats.map((c) => tOr("cat." + c, c)).join(", "))]);
    }
    if (!MANUAL.has(r.mode)) rows.push([t("report.setPhrases"), q.include_phrases === false ? t("report.setPhrasesOff") : t("report.setPhrasesOn")]);
  }
  return section(t("report.settings"), `<div class="rp-box">${kv(rows)}</div>`);
}

function renderTiming(tm) {
  if (!tm) return "";
  // stages 는 차례가 온 뒤부터의 누적 시각 → 앞 단계와의 차이가 그 단계에 걸린 시간
  const stages = Object.entries(tm.stages || {}).sort((a, b) => a[1] - b[1]);
  const segs = [];
  if (tm.queue) segs.push([t("report.stageQueue"), tm.queue, "wait"]);
  let prev = 0;
  stages.forEach(([k, v]) => {
    const d = Math.max(0, v - prev);
    prev = v;
    if (d > 0) segs.push([stageLabel(k), d, "s" + (segs.filter((s) => s[2] !== "wait").length % 5 + 1)]);
  });
  if (!segs.length) return "";
  const sum = segs.reduce((a, [, v]) => a + v, 0);
  const bar = segs
    .map(([k, v, c]) => `<span class="rp-seg ${c}" style="width:${(v / sum) * 100}%" data-tooltip="${esc(k)} ${sec(v)}">${v / sum > 0.16 ? esc(k) : ""}</span>`)
    .join("");
  const legend = segs.map(([k, v, c]) => `<span><i class="rp-seg ${c}"></i>${esc(k)} <b>${sec(v)}</b></span>`).join("");
  return section(t("report.time", { total: sec(tm.total) }), `<div class="rp-box"><div class="rp-bar">${bar}</div><div class="rp-legend">${legend}</div></div>`);
}

function renderBasic(r) {
  const tr = r.trace || {};
  let h = "";
  const people = tr.people || [], droppedPeople = tr.dropped_people || [];
  if (people.length || droppedPeople.length) {
    let body = chips(people);
    if (droppedPeople.length) {
      body += `<div class="rp-sub-row"><span class="rp-sub">${t("report.countedAsPeople")}</span>${plainChips(droppedPeople, "del")}</div>`;
    }
    h += section(t("report.people"), `<div class="rp-box">${body}</div>`);
  }
  if (tr.units && tr.units.length) {
    let anyWarn = false, anyPhrase = false;
    const rows = tr.units.map((u) => {
      const picks = u.picks || [], cands = u.cands || [];
      const pset = new Set(picks), cset = new Set(cands);
      // 후보 밖에서 고른 태그는 검색이 놓쳤거나 선택이 지어낸 것이라 따로 표시한다
      const pickCls = (p) => {
        if (String(p).startsWith("phrase:")) { anyPhrase = true; return ""; }
        if (cset.has(p)) return "pick";
        anyWarn = true;
        return "warn";
      };
      return `<tr><td class="rp-ko">${esc(u.ko)}${u.kind === "character" ? `<div class="rp-sub">${t("cat.4")}</div>` : ""}</td>
        <td>${esc(u.en)}</td>
        <td>${chips(cands, (c) => (pset.has(c) ? "pick" : ""))}</td>
        <td>${picks.length ? chips(picks, pickCls) : `<span class="rp-none">${u.removed ? t("report.unitRemoved") : r.mode === "candidates" ? t("report.unitPending") : t("report.unitNone")}</span>`}</td></tr>`;
    }).join("");
    const legend = [`<span><i class="rp-chip pick"></i>${t("report.legendPick")}</span>`]
      .concat(anyPhrase ? [`<span><i class="rp-chip phrase"></i>${t("report.legendPhrase")}</span>`] : [])
      .concat(anyWarn ? [`<span><i class="rp-chip warn"></i>${t("report.legendOutside")}</span>`] : [])
      .concat(`<span>${ac.ready ? t("report.legendHover") : t("report.legendLoading")}</span>`);
    h += section(t("report.units"),
      `<div class="rp-table-wrap"><table class="rp-table"><thead><tr><th>${t("report.colKo")}</th><th>${t("report.colEn")}</th><th>${t("report.colCands")}</th><th>${t("report.colPicks")}</th></tr></thead><tbody>${rows}</tbody></table></div>
       <div class="rp-legend">${legend.join("")}</div>`);
  } else if ((tr.ko_units || []).length || (tr.en_units || []).length) {
    // 오류로 분해 단계까지만 진행된 경우
    h += section(t("report.partial"), `<div class="rp-box">${kv([[t("report.colKo"), plainChips(tr.ko_units)], [t("report.colEn"), plainChips(tr.en_units)]])}</div>`);
  }
  if ((tr.select_notes || []).length) {
    h += section(t("report.notes"), `<div class="rp-box"><ul class="rp-notes">${tr.select_notes.map((n) => `<li>${esc(typeof n === "string" ? n : JSON.stringify(n))}</li>`).join("")}</ul></div>`);
  }
  return h;
}

function renderSplit(r) {
  const tr = r.trace || {};
  const reqChars = (r.request && r.request.characters) || [];
  const done = new Map((tr.characters || []).map((c) => [c.index, c]));
  const n = Math.max(reqChars.length, ...[...done.keys()].map(Number), 0);
  let cards = "";
  for (let i = 1; i <= n; i++) {
    const q = reqChars[i - 1] || {}, c = done.get(i);
    const flags = [];
    if (q.is_original) flags.push(`<span class="rp-badge">${t("report.original")}</span>`);
    if (q.is_passthrough || (c && c.is_passthrough)) flags.push(`<span class="rp-badge">${t("report.passthrough")}</span>`);
    if (c && c.name_unmatched) flags.push(`<span class="rp-badge warn">${t("report.nameUnmatched")}</span>`);
    const name = [q.name || (c && c.name), q.series || (c && c.series)].filter(Boolean).join(" · ");
    cards += `<div class="rp-box rp-char">
      <div class="rp-char-head"><span class="rp-sub">#${i}</span><b>${esc(name) || `<span class="rp-none">${t("report.noName")}</span>`}</b>${flags.join("")}</div>
      ${q.desc ? `<div class="rp-pre">${esc(q.desc)}</div>` : ""}
      ${c ? chips(c.tags) : `<span class="rp-none">${t("report.notReached")}</span>`}</div>`;
  }
  let h = section(t("report.chars"), cards || `<div class="rp-box">${NONE}</div>`);
  const bg = (r.request && r.request.background) || "";
  if (bg || tr.background_tags) {
    h += section(t("report.background"), `<div class="rp-box rp-char">${bg ? `<div class="rp-pre">${esc(bg)}</div>` : ""}${tr.background_tags ? chips(tr.background_tags) : `<span class="rp-none">${t("report.notReached")}</span>`}</div>`);
  }
  return h;
}

function render() {
  const r = state.report;
  if (!r) return;
  copyBuf = [];
  const when = r.ts ? new Date(r.ts).toLocaleString(locale) : "";
  $("report_meta").innerHTML =
    `<span class="rp-badge ${r.status === "ok" ? "ok" : "error"}">${esc(STATUS_LABEL[r.status] || r.status)}</span>` +
    `<span class="rp-badge">${esc(tOr("mode." + r.mode, r.mode))}</span>` +
    `<span>${esc(when)}</span><span>${t("report.requestId", { id: esc(r.id) })}</span>`;

  let h = "";
  if (r.status !== "ok") {
    h += `<div class="rp-box rp-error">${t("report.failed", { type: r.error && r.error.type ? ` (${esc(r.error.type)})` : "" })}</div>`;
  }
  h += section(t("report.input"), `<div class="rp-box rp-pre">${esc(r.input) || `<span class="rp-none">${t("report.emptyInput")}</span>`}</div>`, copyBtn(r.input));
  // 창작 모드: 입력을 구체적인 장면으로 다시 쓴 문장. 아래 조각·태그는 이 문장에서 나온다.
  const ex = r.trace && r.trace.expand;
  if (ex && ex.scene) {
    const title = ex.fallback ? t("report.sceneFallback") : t("report.scene");
    h += section(title, `<div class="rp-box rp-pre">${esc(ex.scene)}</div>`, copyBtn(ex.scene));
  }

  const tags = r.final_tags_raw || [];
  const dropped = (r.trace && r.trace.hallucinated) || [];
  // 사전이 준비됐는데 사전에 없는 최종 태그 = 태그 대신 들어간 영어 구
  const finalCls = (tag) => (ac.ready && !tagInfo.has(tag) ? "phrase" : "");
  let tagBody = chips(tags, finalCls);
  if (dropped.length) tagBody += `<div class="rp-sub-row"><span class="rp-sub">${t("report.droppedTags")}</span>${chips(dropped, () => "del")}</div>`;
  // 자연어만 모드는 태그 단계가 없다("최종 태그 (0) 없음"을 띄우면 실패한 것처럼 보인다)
  if (r.mode !== "nl_only") {
    h += section(t("report.finalTags", { n: tags.length }), `<div class="rp-box">${tagBody}</div>`, tags.length ? copyBtn(tags.map(tagLabel).join(", ")) : "");
  }

  if (r.nl_prompt || r.status === "ok") {
    h += section(t("report.nl"), `<div class="rp-box rp-pre">${esc(r.nl_prompt) || NONE}</div>`, r.nl_prompt ? copyBtn(r.nl_prompt) : "");
  }
  h += r.mode === "split" ? renderSplit(r) : renderBasic(r);
  h += renderTiming(r.timing_ms);
  h += renderSettings(r);
  h += `<p class="help">${t("report.footer")}</p>`;
  $("report_body").innerHTML = h;
}

// ── 외부에서 쓰는 것 ──
export function setReport(report) {
  state.report = report;
  $("report_bar").hidden = false;
}

export function clearReport() {
  closeReport();
  state.report = null;
  $("report_bar").hidden = true;
  $("report_body").innerHTML = "";
  $("report_meta").innerHTML = "";
}

// 태그 사전이 리포트보다 늦게 준비됐을 때: 열려 있으면 설명을 채워 다시 그린다(스크롤 위치 유지).
export function refreshReport() {
  if ($("report_modal").hidden || !state.report) return;
  const body = $("report_body");
  const top = body.scrollTop;
  render();
  body.scrollTop = top;
}

let lastFocus = null;
function openReport() {
  if (!state.report) return;
  render();
  lastFocus = document.activeElement;
  $("report_modal").hidden = false;
  document.body.classList.add("report-open");
  $("report_body").scrollTop = 0;
  $("report_close_btn").focus();
}

function closeReport() {
  const modal = $("report_modal");
  if (modal.hidden) return;
  modal.hidden = true;
  document.body.classList.remove("report-open");
  hideTooltip();   // 호버 중이던 칩이 사라지면 mouseout 이 오지 않는다
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  lastFocus = null;
}

export function initReport() {
  const modal = $("report_modal");
  $("report_open_btn").addEventListener("click", openReport);
  $("report_close_btn").addEventListener("click", closeReport);
  // 바깥(어두운 영역)을 누르면 닫는다
  modal.addEventListener("mousedown", (e) => { if (e.target === modal) closeReport(); });
  modal.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-rp-copy]");
    if (!btn) return;
    doCopy(copyBuf[+btn.dataset.rpCopy], () => {
      btn.textContent = t("report.copied");
      btn.classList.add("is-copied");
      setTimeout(() => { btn.textContent = t("report.copy"); btn.classList.remove("is-copied"); }, 1200);
    });
  });
  document.addEventListener("keydown", (e) => {
    if (modal.hidden) return;
    if (e.key === "Escape") { e.preventDefault(); closeReport(); return; }
    if (e.key !== "Tab") return;
    // 모달이 열린 동안 Tab 이 뒤 화면으로 나가지 않게 한다
    const items = [...modal.querySelectorAll("button, [href], [tabindex]:not([tabindex='-1'])")].filter((el) => !el.disabled);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (!modal.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

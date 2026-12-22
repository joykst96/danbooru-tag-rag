// 왼쪽 패널의 틀: 생성/태그 조회 탭, 접힌 설정의 제목 줄에 보이는 지금 값, Ctrl+Enter, 좁은 화면에서 결과로 이동.
import { state, $ } from "./state.js";

const TABS = ["generate", "lookup"];

function selectTab(name) {
  TABS.forEach((t) => {
    $("tab_" + t).hidden = t !== name;
    const btn = $("tab_btn_" + t);
    btn.setAttribute("aria-selected", String(t === name));
    btn.tabIndex = t === name ? 0 : -1;   // 탭끼리는 화살표로 옮긴다
  });
}

function optionsSummary() {
  if (state.mode === "basic" && $("nl_only").checked) return "자연어만";
  const manual = state.mode === "basic" && $("manual_pick").checked;
  const phrases = manual ? "직접 고르기" : $("include_phrases").checked ? "영어 구 포함" : "태그만";
  if (state.mode === "split") return phrases;
  const cats = [...document.querySelectorAll("#search_pool_categories .cat-toggle.active")].map((b) => b.textContent);
  return (cats.join("·") || "일반") + " · " + phrases;   // 아무것도 안 고르면 서버가 일반으로 찾는다
}

function fixedSummary() {
  const quality = $("fixed_quality").value.split(",").filter((t) => t.trim()).length;
  const artist = [...document.querySelectorAll("#artist_rows .artist-name")].filter((i) => i.value.trim()).length;
  return [quality && `퀄리티 ${quality}`, artist && `작가 ${artist}`].filter(Boolean).join(" · ") || "없음";
}

function updateSummaries() {
  $("fold_options_sum").textContent = optionsSummary();
  $("fold_fixed_sum").textContent = fixedSummary();
  $("fold_temp_sum").textContent = $("nl_temp_val").textContent;
}

export function initSidePanel() {
  TABS.forEach((t, i) => {
    const btn = $("tab_btn_" + t);
    btn.addEventListener("click", () => selectTab(t));
    btn.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const next = TABS[(i + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length];
      selectTab(next);
      $("tab_btn_" + next).focus();
    });
  });
  selectTab(TABS[0]);

  // 각 컨트롤의 처리(main.js)가 먼저 돌고, 여기로 올라왔을 때 값을 읽는다. 태그 조절 창(badge.js)은 패널 밖에 있어서 문서에서 듣는다.
  ["click", "input", "change", "keyup"].forEach((type) => document.addEventListener(type, updateSummaries));
  updateSummaries();

  // Ctrl+Enter(맥은 Cmd)로 생성. 결과 칸에서는 받지 않는다(고치던 태그가 새 생성으로 지워진다).
  // 한글 조합 중에 누르면 keydown 이 두 번 오는데, 조합이 끝난 뒤의 것만 쓴다.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.isComposing) return;
    if ($("tab_generate").hidden || !$("report_modal").hidden || !$("dup_modal").hidden) return;
    if (e.target.closest("#result_panel, .badge-menu")) return;
    e.preventDefault();
    $("generate_btn").click();   // 생성 중이면 버튼이 잠겨 있어 아무 일도 없다
  });

  // 좁은 화면에서는 결과가 묘사와 설정 사이에 있다. 생성이 시작되면(aria-busy) 그쪽을 보여준다.
  $("generate_btn").addEventListener("click", () => {
    if ($("result_panel").getAttribute("aria-busy") && matchMedia("(max-width: 900px)").matches) {
      $("result_panel").scrollIntoView({
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    }
  });
}

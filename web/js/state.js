// 화면 전역 상태와 DOM 공용 헬퍼.
// 예전 인라인 스크립트의 최상위 let 변수들을 한 객체로 모았다(모듈끼리 같은 값을 공유).

export const state = {
  // 생성 결과(NDJSON data 이벤트를 누적). null 이면 보여줄 결과가 없음(생성 전, 또는 첫 결과를 기다리는 중).
  // nlTone 은 이 결과를 만든 톤이다. 화면에서 지금 고른 톤(state.nlTone)과 다를 수 있다.
  // 뱃지로 고친 내용(가중치·삭제)도 여기(final_prompt, 단어형+ 는 english_prompt)에 바로 쓴다.
  result: null,
  // 방금 끝난 생성 1건의 리포트(스트림 마지막 줄로 받은 것). 메모리에만 둔다 — 저장소·URL 에 넣지 않는다.
  // 새 생성을 시작하면 지운다(report.js clearReport). 서버에서 다시 받아올 방법은 없다.
  report: null,
  // 매뉴얼 모드에서 고르는 중인 것(후보와 선택, manual.js startPick). null 이면 매뉴얼 모드 결과가 아님. 메모리에만 둔다.
  pick: null,
  // 직접조회 결과 배열. null 이면 조회 전.
  directResults: null,
  // 입력 모드: "basic"(한 문장) / "split"(인물 분할)
  mode: "basic",
  // 장면 채우기(expand.js)로 입력칸을 채운 기록 { source: 채우기 전 글, scene: 채워 넣은 문장, id: 그 요청 id }.
  // null 이면 채운 적 없음(또는 되돌렸거나 입력칸을 비움).
  expand: null,
  // 자연어 톤 프리셋(다음 생성에 쓸 값): "rich" / "plain" / "phrase"
  nlTone: "rich",
  // 작가 태그 접두사: "" (없음) / "@" / "artist:"
  artistPrefix: "",
  // 고정태그 위치(앞/뒤) + 우선순위. 기본: 퀄리티=앞, 작가=뒤, 우선순위=퀄리티.
  fixedPos: { quality: "front", artist: "back" },
  fixedPriority: "quality", // 같은 위치일 때 누가 먼저 ("quality"/"artist")
  // 가중치 표기: "local" => (tag:weight) / "nai" => weight::tag::
  // 내부 상태(final_prompt, 단어형+ 의 english_prompt)는 항상 로컬 표기로 저장하고,
  // 표시/복사 시 formatTagWeight 에서만 변환한다(단일 진실원천).
  weightSyntax: "local",
  // 직접조회 태그 클릭 동작: "copy" / "danbooru"
  directClickMode: "copy",
};

export const $ = (id) => document.getElementById(id);

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

// 토글 버튼의 켜짐 표시. 색(.active)과 스크린리더용 aria-pressed 를 늘 같이 바꾼다.
export function setActive(btn, on) {
  btn.classList.toggle("active", on);
  btn.setAttribute("aria-pressed", String(on));
}

// 같은 그룹 버튼 중 하나만 active 로 표시한다.
export function setActiveIn(selector, isActive) {
  document.querySelectorAll(selector).forEach((b) => setActive(b, isActive(b)));
}

// 스크린리더에 진행 상황을 읽어 준다(화면에는 보이지 않는다).
export function announce(msg) {
  $("live_status").textContent = msg;
}

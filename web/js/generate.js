// 태그 생성: 입력 수집 → /api/generate(_split) NDJSON 스트림 → 진행 상태·대기열 표시 → 결과 누적·렌더.
import { state, $, announce } from "./state.js";
import { streamNdjson } from "./api.js";
import { collectCharacters, getSearchPoolCategories, isNlOnly, generateLabel } from "./input-form.js";
import { displayResults } from "./results.js";
import { acEnsureLoaded } from "./tag-data.js";
import { setReport, clearReport } from "./report.js";

export function showDuplicateModal(msg) {
  const m = $("dup_modal");
  const t = $("dup_modal_msg");
  if (t) t.textContent = msg || "동일 IP로 처리 중인 작업이 있습니다.";
  if (m && m.hidden) {
    m.hidden = false;
    m.querySelector(".dup-modal-btn").focus();
  }
}
export function closeDuplicateModal() {
  const m = $("dup_modal");
  if (!m || m.hidden) return;
  m.hidden = true;
  $("generate_btn").focus({ preventScroll: true });
}

export function showError(msg) {
  const errorEl = $("error_msg");
  errorEl.textContent = msg;
  errorEl.hidden = false;
}

let controller = null;   // 진행 중인 생성의 AbortController. null 이면 생성 중이 아님

export function cancelGenerate() {
  if (controller) controller.abort();
}

function resetButton() {
  const btn = $("generate_btn");
  btn.disabled = false;
  $("expand_btn").disabled = false;
  $("spinner").hidden = true;
  btn.querySelector("span").textContent = generateLabel();
  $("cancel_btn").hidden = true;
  $("result_panel").removeAttribute("aria-busy");
}

// 요청 본문. 입력이 비었으면 오류 문구를 돌려준다.
function buildRequest() {
  if (state.mode === "split") {
    const characters = collectCharacters();
    const background = $("bg_desc").value.trim();
    if (characters.length === 0 && !background) {
      return { error: "인물 또는 배경을 하나 이상 입력해주세요." };
    }
    return {
      url: "/api/generate_split",
      payload: {
        characters,
        background,
        nl_temperature: parseFloat($("nl_temp").value),
        nl_tone: state.nlTone,
        include_phrases: $("include_phrases").checked,
      },
    };
  }
  const payload = {
    prompt: $("prompt").value.trim(),
    nl_temperature: parseFloat($("nl_temp").value),
    nl_tone: state.nlTone,
    search_categories: getSearchPoolCategories(),
    include_phrases: $("include_phrases").checked,
  };
  if (!payload.prompt) return { error: "이미지 묘사를 입력해주세요." };
  // 자연어만: 서버가 분해·검색·선택을 건너뛰고 자연어 이벤트 하나만 보낸다(태그·키워드 상자는 뜨지 않는다).
  if (isNlOnly()) payload.nl_only = true;
  // 장면 채우기를 거친 입력이면 그 요청 id 를 같이 보낸다(서버는 로그에만 남긴다. 직접 쓴 입력과 구분하려는 것).
  if (state.expand) payload.expand_id = state.expand.id;
  return { url: "/api/generate", payload };
}

// 대기 메시지는 결과 영역(빈 상태)에 크게 표시
function showQueueStatus(status) {
  const qm = $("queue_msg");
  if (!qm) return;
  if (status.indexOf("대기") !== -1) {
    qm.textContent = "⏳ " + status;
    qm.hidden = false;
    announce(status);
  } else {
    qm.hidden = true;
  }
}

export async function generateTags() {
  const btn = $("generate_btn");
  const btnText = btn.querySelector("span");

  // 입력부터 확인한다. 보낼 것이 없으면 이전 결과·리포트를 건드리지 않는다.
  $("error_msg").hidden = true;
  const req = buildRequest();
  if (req.error) {
    showError(req.error);
    return;
  }

  // 초기화. 서버가 요청을 받지 않거나(중복 거절·연결 실패) 태그가 나오기 전에 중단하면 이전 결과를 되살리려고 들고 있는다.
  const previous = { result: state.result, report: state.report };
  let accepted = false;   // 거절이 아닌 첫 줄을 받았는가
  let ended = false;      // 끝까지 왔는가(거절·오류 이벤트, 또는 마지막 단계인 자연어 이벤트)
  $("results_container").hidden = true;
  $("empty_state").hidden = false;
  btn.disabled = true;
  $("expand_btn").disabled = true;   // 생성 중에는 장면 채우기를 막는다(같은 IP 동시 요청은 서버가 거절한다)
  $("spinner").hidden = false;
  btnText.textContent = "생성 준비 중...";
  $("cancel_btn").hidden = false;
  $("result_panel").setAttribute("aria-busy", "true");
  controller = new AbortController();
  announce("생성을 시작했습니다.");
  let cancelled = false;

  state.result = null;
  clearReport();   // 이전 생성의 리포트는 새 요청을 누르는 순간 버린다(열려 있던 모달도 닫힌다)
  // 새 생성 시작: 편집 textarea 비움(이전 결과 잔류 방지)
  const fpEdit = $("final_prompt_edit");
  if (fpEdit) fpEdit.value = "";

  // 결과 뱃지 호버 설명용 태그 데이터. 생성(수 초)과 함께 받기 시작하고, 기다리지 않는다.
  acEnsureLoaded();

  try {
    await streamNdjson(req.url, req.payload, (chunk) => {
      if (chunk.status === "rejected" || chunk.reason === "duplicate_ip") {
        ended = true;
        showDuplicateModal(chunk.message || "동일 IP로 처리 중인 작업이 있습니다.");
        return false;   // 스트림 중단
      }
      accepted = true;
      // 이 요청의 리포트: 스트림의 마지막 줄(성공이면 따로 한 줄, 실패면 오류 이벤트)에 한 번 실려 온다.
      if (chunk.report) setReport(chunk.report);
      // 파이프라인 실패: 서버가 스트림을 끊지 않고 오류 이벤트를 보낸다(api.py _error_event)
      if (chunk.status === "error") {
        ended = true;
        showError(chunk.message || "생성 중 오류가 발생했습니다.");
        return false;
      }
      if (chunk.status) {
        btnText.textContent = chunk.status;
        showQueueStatus(chunk.status);
      }
      if (chunk.data && Object.keys(chunk.data).length > 0) {
        // 분할모드: 인물별 character 이벤트는 배열로 누적(그리드 + 미스 표시)
        const { character, ...data } = chunk.data;
        const result = { ...state.result, ...data, nlTone: req.payload.nl_tone };
        if (character) result.characters = [...(result.characters || []), character];
        state.result = result;
        displayResults();
        // 어느 모드든 자연어가 마지막 단계다(core/pipeline_*.py). 뒤에 리포트 한 줄이 더 올 수 있다.
        if (data.final_prompt !== undefined) announce("태그가 나왔습니다. 자연어를 만드는 중입니다.");
        if (data.english_prompt !== undefined) {
          ended = true;
          announce("생성이 끝났습니다.");
        }
      }
    }, controller.signal);
    // 오류 없이 스트림만 닫힌 경우(서버 재시작 등). 그때까지 온 결과는 남겨 둔다.
    if (!ended) showError("생성이 끝나기 전에 연결이 끊겼습니다. 다시 시도해 주세요.");
  } catch (err) {
    cancelled = err.name === "AbortError";
    if (cancelled) announce("생성을 중단했습니다.");
    else showError(err.message || "API 서버에 연결할 수 없습니다.");
  } finally {
    $("queue_msg").hidden = true;   // 대기 중에 끊기면 "대기 중" 문구가 남는다
    controller = null;
    // 중단했을 때 태그나 자연어가 이미 나왔으면 그것을 남기고, 아니면 이전 결과로 돌아간다.
    const got = state.result || {};
    const nothingYet = got.final_prompt === undefined && got.english_prompt === undefined;
    if (!accepted || (cancelled && nothingYet && previous.result)) {
      state.result = previous.result;
      displayResults();
      if (previous.report) setReport(previous.report);
    }
    resetButton();
  }
}

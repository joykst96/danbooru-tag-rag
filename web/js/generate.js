// 태그 생성: 입력 수집 → /api/generate(_split) NDJSON 스트림 → 진행 상태·대기열 표시 → 결과 누적·렌더.
import { state, $, escapeHtml } from "./state.js";
import { streamNdjson } from "./api.js";
import { collectCharacters, getSearchPoolCategories, isNlOnly, generateLabel } from "./input-form.js";
import { displayResults } from "./results.js";
import { acEnsureLoaded } from "./tag-data.js";
import { setReport, clearReport } from "./report.js";

export function showDuplicateModal(msg) {
  const m = $("dup_modal");
  const t = $("dup_modal_msg");
  if (t) t.textContent = msg || "동일 IP로 처리 중인 작업이 있습니다.";
  if (m) m.hidden = false;
}
export function closeDuplicateModal() {
  const m = $("dup_modal");
  if (m) m.hidden = true;
}

export function showError(msg) {
  const errorEl = $("error_msg");
  errorEl.textContent = msg;
  errorEl.hidden = false;
}

function resetButton() {
  const btn = $("generate_btn");
  btn.disabled = false;
  $("expand_btn").disabled = false;
  $("spinner").hidden = true;
  btn.querySelector("span").textContent = generateLabel();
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
  } else {
    qm.hidden = true;
  }
}

export async function generateTags() {
  const btn = $("generate_btn");
  const btnText = btn.querySelector("span");

  // 초기화
  $("error_msg").hidden = true;
  $("results_container").hidden = true;
  $("empty_state").hidden = false;
  btn.disabled = true;
  $("expand_btn").disabled = true;   // 생성 중에는 장면 채우기를 막는다(같은 IP 동시 요청은 서버가 거절한다)
  $("spinner").hidden = false;
  btnText.textContent = "생성 준비 중...";

  state.result = {};
  clearReport();   // 이전 생성의 리포트는 새 요청을 누르는 순간 버린다(열려 있던 모달도 닫힌다)
  // 새 생성 시작: 편집 textarea 비움(이전 결과 잔류 방지)
  const fpEdit = $("final_prompt_edit");
  if (fpEdit) fpEdit.value = "";

  const splitUnmatchedNames = [];
  const note = $("unmatched_note");
  if (note) { note.hidden = true; note.innerHTML = ""; }
  const grid = $("char_grid_box");
  if (grid) grid.hidden = true;

  const req = buildRequest();
  if (req.error) {
    showError(req.error);
    resetButton();
    return;
  }
  // 결과 뱃지 호버 설명용 태그 데이터. 생성(수 초)과 함께 받기 시작하고, 기다리지 않는다.
  acEnsureLoaded();

  try {
    await streamNdjson(req.url, req.payload, (chunk) => {
      if (chunk.status === "rejected" || chunk.reason === "duplicate_ip") {
        showDuplicateModal(chunk.message || "동일 IP로 처리 중인 작업이 있습니다.");
        return false;   // 스트림 중단
      }
      // 이 요청의 리포트: 스트림의 마지막 줄(성공이면 따로 한 줄, 실패면 오류 이벤트)에 한 번 실려 온다.
      if (chunk.report) setReport(chunk.report);
      // 파이프라인 실패: 서버가 스트림을 끊지 않고 오류 이벤트를 보낸다(api.py _error_event)
      if (chunk.status === "error") {
        showError(chunk.message || "생성 중 오류가 발생했습니다.");
        return false;
      }
      if (chunk.status) {
        btnText.textContent = chunk.status;
        showQueueStatus(chunk.status);
      }
      if (chunk.data && Object.keys(chunk.data).length > 0) {
        // 분할모드: 인물별 character 이벤트는 배열로 누적(그리드 + 미스 표시)
        if (chunk.data.character) {
          const ch = chunk.data.character;
          if (!state.result) state.result = {};
          if (!state.result.characters) state.result.characters = [];
          state.result.characters.push(ch);
          if (ch.name_unmatched && ch.name) {
            splitUnmatchedNames.push(ch.name);
            note.hidden = false;
            note.innerHTML =
              '<span class="name-unmatched-note">⚠ DB에 없는 캐릭터(태그 미검색, 자연어에만 이름 사용): ' +
              splitUnmatchedNames.map(escapeHtml).join(", ") + "</span>";
          }
          delete chunk.data.character; // spread 대상에서 제외(이미 배열에 넣음)
        }
        state.result = { ...state.result, ...chunk.data };
        displayResults();
      }
    });
  } catch (err) {
    showError(err.message || "API 서버에 연결할 수 없습니다.");
  } finally {
    resetButton();
  }
}

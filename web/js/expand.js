// 장면 채우기: 입력칸의 글을 구체적인 한국어 장면 묘사로 다시 써서 입력칸에 넣는다 (POST /api/expand, NDJSON).
// 태그는 만들지 않는다. 사용자가 문장을 보고 고친 뒤 "태그 생성하기"를 누른다(기본 모드 그대로).
// 예전 "창작" 모드(생성 요청에 creative 플래그)를 이 버튼으로 바꿨다(2026-11-26). 다시 쓴 문장을 먼저 보고
// 마음에 안 드는 부분을 지우거나 몇 초 만에 다시 뽑을 수 있게 하려는 것.
import { state, $ } from "./state.js";
import { streamNdjson } from "./api.js";
import { showError, showDuplicateModal } from "./generate.js";

const LABEL_FILL = "장면 채우기";
const LABEL_REROLL = "다시 뽑기";

// 입력칸이 방금 채워 넣은 문장 그대로인가.
// 그대로면 버튼은 "다시 뽑기"(채우기 전 글로 새 장면), 고쳤거나 채운 적 없으면 "장면 채우기"(지금 글을 바탕으로 채움).
function isUntouched() {
  return !!state.expand && $("prompt").value === state.expand.scene;
}

function syncUi() {
  $("expand_btn").querySelector("span").textContent = isUntouched() ? LABEL_REROLL : LABEL_FILL;
  $("expand_undo_btn").hidden = !state.expand;
}

// 입력칸을 직접 고칠 때마다 버튼 문구를 맞춘다. 입력칸을 비우면 채우기 기록을 잊는다(새로 쓰는 글은 채우기와 무관하다).
export function onPromptInput() {
  if (state.expand && !$("prompt").value.trim()) state.expand = null;
  syncUi();
}

// 채우기 전 글로 되돌린다.
export function undoExpand() {
  if (!state.expand) return;
  $("prompt").value = state.expand.source;
  state.expand = null;
  syncUi();
  $("prompt").focus();
}

function setBusy(busy) {
  $("expand_btn").disabled = busy;
  $("expand_undo_btn").disabled = busy;
  $("generate_btn").disabled = busy;   // 같은 IP 의 동시 요청은 서버가 거절한다
  $("prompt").readOnly = busy;         // 기다리는 동안 친 글이 결과로 덮이지 않게
  $("expand_spinner").hidden = !busy;
}

export async function expandScene() {
  const prompt = $("prompt");
  const label = $("expand_btn").querySelector("span");
  // 다시 뽑기는 채우기 전 글로 한다. 채운 문장을 다시 넣으면 서버 프롬프트가 "쓴 것은 전부 유지,
  // 이미 많으면 두세 개만 추가"라서 새 장면이 나오지 않는다.
  const source = isUntouched() ? state.expand.source : prompt.value.trim();

  $("error_msg").hidden = true;
  setBusy(true);
  label.textContent = "장면 만드는 중...";
  let ended = false;   // 거절·오류·문장 중 하나라도 받았는가
  try {
    await streamNdjson("/api/expand", { prompt: source }, (chunk) => {
      if (chunk.status === "rejected" || chunk.reason === "duplicate_ip") {
        ended = true;
        showDuplicateModal(chunk.message || "동일 IP로 처리 중인 작업이 있습니다.");
        return false;
      }
      if (chunk.status === "error") {
        ended = true;
        showError(chunk.message || "장면을 만들지 못했습니다.");
        return false;
      }
      const scene = chunk.data && chunk.data.expanded_prompt;
      if (scene) {
        ended = true;
        prompt.value = scene;
        state.expand = { source, scene, id: chunk.data.expand_id };
      } else if (chunk.status) {
        label.textContent = chunk.status;   // "대기 중... 앞에 N명"
      }
    });
    if (!ended) showError("장면을 받기 전에 연결이 끊겼습니다. 다시 시도해 주세요.");
  } catch (err) {
    showError(err.message || "API 서버에 연결할 수 없습니다.");
  } finally {
    setBusy(false);
    syncUi();
  }
}

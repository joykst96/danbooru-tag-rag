// 서버 API 호출. 요청 본문·응답 해석은 예전 인라인 스크립트와 같다.
//   POST /api/generate, /api/generate_split → NDJSON 스트림 (줄마다 {status?, code?, params?, data?, ...}. 화면 문구는 code 로 고른다, i18n.js serverText)
//   POST /api/direct_search → JSON { results: [{tag, score}, ...] }

import { t } from "./i18n.js";

async function errorFrom(response) {
  const errData = await response.json().catch(() => ({}));
  return new Error(errData.detail || t("network.httpError", { status: response.status }));
}

// fetch·read 는 연결이 끊기면 브라우저마다 다른 영어 TypeError 를 낸다. 화면에 띄울 문구로 바꾼다.
// 사용자가 중단한 것(AbortError)은 오류가 아니므로 그대로 넘긴다.
async function network(promise, message) {
  try {
    return await promise;
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error(message);
  }
}

// NDJSON 스트림을 읽어 줄마다 onEvent(chunk) 를 부른다.
// onEvent 가 false 를 돌려주면 스트림을 끊고 멈춘다(중복요청 거절 등).
// 마지막 줄바꿈 뒤에 남은 조각은 버린다(서버는 줄마다 \n 으로 끝낸다).
// signal 로 중단하면 연결이 끊기고, 서버는 그 요청의 LLM 호출을 취소하고 대기열에서 뺀다(api.py stream 의 finally).
export async function streamNdjson(url, payload, onEvent, signal) {
  const response = await network(fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  }), t("network.unreachable"));
  if (!response.ok) throw await errorFrom(response);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await network(reader.read(), t("network.lost"));
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();

    for (const line of lines) {
      if (!line.trim()) continue;
      const chunk = JSON.parse(line);
      if (onEvent(chunk) === false) {
        await reader.cancel();
        return;
      }
    }
  }
}

export async function directSearch({ query, threshold, categories }) {
  const response = await fetch("/api/direct_search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: query,
      threshold: threshold,
      top_k: 20,
      categories: categories.length ? categories : null,
    }),
  });
  if (!response.ok) throw await errorFrom(response);
  return response.json();
}

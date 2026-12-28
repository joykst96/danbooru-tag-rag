// 화면 문구. 원본은 web/locales/<언어>.json 이고, 서버(core/i18n.py)가 고른 언어의 묶음을 페이지에 실어 보낸다.
// 그래서 모듈을 불러오는 시점에 이미 다 있다(상수로 만들어 두어도 된다).
export const locale = document.documentElement.lang;
const messages = JSON.parse(document.getElementById("i18n_messages").textContent);

// 키에 맞는 문구. 없는 키는 키 이름을 그대로 보여 준다.
//   params: 문구 안의 {이름} 자리에 넣을 값. innerHTML 에 쓸 문구라면 값은 부르는 쪽이 escapeHtml 한다.
//   단수·복수가 다른 언어는 문구 대신 { "one": "...", "other": "..." } 를 두면 params.n 으로 고른다.
//   배열 문구(입력칸 예시)는 배열 그대로 돌려준다.
export function t(key, params = {}) {
  let msg = messages[key];
  if (msg === undefined) return key;
  if (Array.isArray(msg)) return msg;
  if (typeof msg === "object") msg = msg[new Intl.PluralRules(locale).select(params.n)] ?? msg.other;
  return msg.replace(/\{(\w+)\}/g, (all, name) => (name in params ? params[name] : all));
}

// 정해진 목록의 값(카테고리·모드 등) → 문구. 목록에 없는 값은 값 그대로.
export const tOr = (key, fallback) => (key in messages ? t(key) : fallback);

// 서버 이벤트(NDJSON 한 줄)의 문구. 서버는 code 와 params 를 보내고 문구는 여기서 고른다.
// 모르는 code 면 서버가 같이 보낸 한국어 문구(message, status)를 쓴다.
export function serverText(chunk) {
  const key = "server." + chunk.code;
  return key in messages ? t(key, chunk.params) : chunk.message || chunk.status;
}

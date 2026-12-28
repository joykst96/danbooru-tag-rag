import { announce } from "./state.js";
import { t } from "./i18n.js";

// 복사 성공 표시: 문구와 색(CSS .is-copied)을 잠깐 바꿨다가 되돌린다.
// 표시 중에 다시 누르면 원래 문구는 처음 것을 그대로 쓰고 시간만 다시 잰다
// (바뀐 문구를 원래 문구로 저장하면 "복사 완료!"로 굳는다).
const flashing = new WeakMap();   // 요소 → { original, timer }

export function flashCopied(el, text, ms, onRestore) {
  const prev = flashing.get(el);
  if (prev) clearTimeout(prev.timer);
  const original = prev ? prev.original : el.textContent;
  el.textContent = text;
  el.classList.add("is-copied");
  announce(t("copy.sayCopied"));
  const timer = setTimeout(() => {
    flashing.delete(el);
    el.textContent = original;
    el.classList.remove("is-copied");
    if (onRestore) onRestore();
  }, ms);
  flashing.set(el, { original, timer });
}

// 복사 공통 헬퍼: HTTPS/localhost 가 아니면 navigator.clipboard 가 없으므로
// execCommand 폴백을 쓴다. 성공 시 onOk 콜백 실행.
export function doCopy(text, onOk) {
  if (!text) return;
  const fallback = () => {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok && onOk) onOk();
      else if (!ok) alert(t("copy.failed"));
    } catch (e) {
      alert(t("copy.failed"));
    }
  };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(() => onOk && onOk()).catch(fallback);
  } else {
    fallback();
  }
}

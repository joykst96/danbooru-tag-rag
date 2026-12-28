// 언어 전환 버튼. 고른 언어를 쿠키로 기억하고 페이지를 다시 연다(문구는 서버가 채운다, core/i18n.py).
// 버튼의 글자와 data-lang 은 서버가 "다음 언어"로 채워 둔다. 언어가 셋 이상이면 누를 때마다 차례로 넘어간다.
import { state, $ } from "./state.js";
import { collectCharacters } from "./input-form.js";
import { t } from "./i18n.js";

// 다시 열면 사라질 것이 있는가. 옵션·고정 태그는 settings.js 가 기억하므로 세지 않는다.
const hasWork = () =>
  !!state.result || !!state.pick || !!$("prompt").value.trim() || !!$("bg_desc").value.trim() || collectCharacters().length > 0;

export function initLangToggle() {
  $("lang_toggle").addEventListener("click", (e) => {
    if (hasWork() && !confirm(t("locale.confirmLeave"))) return;
    document.cookie = `lang=${e.currentTarget.dataset.lang}; path=/; max-age=31536000; samesite=lax`;
    location.assign(location.pathname);   // 주소의 ?lang= 은 쿠키보다 앞서므로 떼고 연다
  });
}

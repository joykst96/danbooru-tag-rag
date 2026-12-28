// 가중치를 바꾸고 지울 수 있는 태그 뱃지(결과 태그, 단어형+ 구, 퀄리티 태그 공용).
//   마우스   : 휠 = 가중치 ±0.1, 클릭 = 삭제
//   터치     : 누르면 조절 창(설명, − 값 +, 삭제). 터치에는 휠이 없고, 누르자마자 지워지면 되돌릴 수 없다.
//   키보드   : ↑↓ = 가중치, Delete = 삭제, Enter·Space = 조절 창
import { announce } from "./state.js";
import { t } from "./i18n.js";
import { isTouch, placeNear, hideTooltip } from "./tooltip.js";

export const BADGE_HINT = t("badge.hint");

export const badgesIn = (list) => [...list.querySelectorAll("[data-badge]")];

// 뱃지 요소를 만든다. bump·remove 는 값을 바꾸고 목록을 다시 그린다(그래서 이 요소는 새것으로 바뀐다).
//   text: 표시 문구, name: 조절 창 제목, desc: 설명(없으면 ""), weight(): 지금 가중치, bump(delta), remove()
export function makeBadge(className, { text, name, desc, weight, bump, remove }) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.dataset.badge = "";
  el.textContent = text;
  el.setAttribute("data-tooltip", (desc ? desc + "\n\n" : "") + BADGE_HINT);
  if (Math.abs(weight() - 1.0) > 1e-9) el.classList.add("weighted");

  // 다시 그린 뒤 같은 자리의 뱃지로 포커스를 옮긴다(키보드로 이어서 조절할 수 있게).
  const keepFocus = (action) => {
    const list = el.parentElement;
    const i = badgesIn(list).indexOf(el);
    action();
    focusBadge(list, i);
  };
  el.addEventListener("click", (e) => {
    const byKeyboard = e.detail === 0;
    if (byKeyboard || isTouch()) openMenu(el, { name, desc, weight, bump, remove });
    else { hideTooltip(); remove(); }
  });
  el.addEventListener("keydown", (e) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      keepFocus(() => bump(e.key === "ArrowUp" ? 0.1 : -0.1));
      announce(t("badge.sayWeight", { name, weight: weight().toFixed(1) }));
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      keepFocus(remove);
      announce(t("badge.sayRemoved", { name }));
    }
  });
  el.addEventListener("wheel", (e) => {
    e.preventDefault();   // 페이지 스크롤 방지
    bump(e.deltaY < 0 ? 0.1 : -0.1);
  }, { passive: false });
  return el;
}

export function focusBadge(list, i) {
  const items = badgesIn(list);
  if (items.length) items[Math.min(i, items.length - 1)].focus({ preventScroll: true });
}

// ── 조절 창 ── (하나를 만들어 돌려 쓴다)
let menu = null;
let target = null;   // { list, index, badge }

function buildMenu() {
  menu = document.createElement("div");
  menu.className = "badge-menu";
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-labelledby", "badge_menu_name");
  menu.hidden = true;
  menu.innerHTML = `
    <p class="badge-menu-name" id="badge_menu_name"></p>
    <p class="badge-menu-desc"></p>
    <div class="badge-menu-row">
      <button type="button" class="badge-menu-btn" data-act="down" aria-label="${t("badge.down")}">−</button>
      <output class="badge-menu-value" aria-live="polite"></output>
      <button type="button" class="badge-menu-btn" data-act="up" aria-label="${t("badge.up")}">+</button>
      <button type="button" class="badge-menu-btn badge-menu-remove" data-act="remove">${t("badge.remove")}</button>
    </div>`;
  document.body.appendChild(menu);

  menu.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn || !target) return;
    const { badge } = target;
    if (btn.dataset.act === "remove") { badge.remove(); closeMenu(true); return; }
    badge.bump(btn.dataset.act === "up" ? 0.1 : -0.1);
    showValue();
  });
  menu.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.stopPropagation(); closeMenu(true); }
  });
  menu.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !menu.contains(e.relatedTarget)) closeMenu(false);
  });
  document.addEventListener("pointerdown", (e) => { if (!menu.contains(e.target)) closeMenu(false); }, true);
  document.addEventListener("scroll", (e) => { if (!menu.contains(e.target)) closeMenu(false); }, true);
  window.addEventListener("resize", () => closeMenu(false));
}

function showValue() {
  menu.querySelector(".badge-menu-value").textContent = target.badge.weight().toFixed(1);
}

function openMenu(el, badge) {
  if (!menu) buildMenu();
  hideTooltip();
  target = { list: el.parentElement, index: badgesIn(el.parentElement).indexOf(el), badge };
  menu.querySelector(".badge-menu-name").textContent = badge.name;
  const desc = menu.querySelector(".badge-menu-desc");
  desc.textContent = badge.desc;
  desc.hidden = !badge.desc;
  showValue();
  menu.hidden = false;
  placeNear(menu, el.getBoundingClientRect());
  menu.querySelector('[data-act="up"]').focus({ preventScroll: true });
}

function closeMenu(restoreFocus) {
  if (!target) return;
  const { list, index } = target;
  target = null;
  menu.hidden = true;
  if (restoreFocus) focusBadge(list, index);
}

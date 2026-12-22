// 글로벌 툴팁: data-tooltip 속성이 있는 요소에 마우스를 올리거나 키보드로 고르면 설명을 띄운다.
let tip = null;
let owner = null;         // 지금 설명이 떠 있는 요소
let pointer = "mouse";    // 마지막으로 누른 도구: "mouse" / "touch" / "pen"

// 손가락·펜으로 누른 것인가. 터치에는 휠도 호버도 없어서 뱃지가 조절 창(badge.js)을 띄운다.
export const isTouch = () => pointer !== "mouse";

// el 을 rect 위(자리가 없으면 아래)에, 화면 밖으로 나가지 않게 놓는다. el 은 보이는 상태의 position: fixed 요소.
const EDGE = 8;
export function placeNear(el, rect) {
  el.style.left = "0px";   // 앞 위치 때문에 폭이 눌리지 않은 상태로 잰다
  el.style.top = "0px";
  const w = el.offsetWidth, h = el.offsetHeight;
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const clamp = (v, max) => Math.max(EDGE, Math.min(v, max));
  const above = rect.top - EDGE - h;
  el.style.left = clamp(rect.left + rect.width / 2 - w / 2, vw - w - EDGE) + "px";
  el.style.top = (above >= EDGE ? above : clamp(rect.bottom + EDGE, vh - h - EDGE)) + "px";
}

// 호버 중인 요소를 화면에서 치울 때도 부른다(요소가 사라지면 mouseout 이 오지 않아 툴팁이 남는다).
export function hideTooltip() {
  if (tip) tip.style.display = "none";
  if (owner) owner.removeAttribute("aria-describedby");
  owner = null;
}

function show(el) {
  hideTooltip();
  owner = el;
  el.setAttribute("aria-describedby", tip.id);
  tip.textContent = el.getAttribute("data-tooltip");
  tip.style.display = "block";
  placeNear(tip, el.getBoundingClientRect());
}

export function initTooltip() {
  tip = document.createElement("div");
  tip.id = "tooltip";
  tip.className = "custom-tooltip";
  tip.setAttribute("role", "tooltip");
  document.body.appendChild(tip);

  document.addEventListener("pointerdown", (e) => { pointer = e.pointerType || "mouse"; }, true);

  document.addEventListener("mouseover", (e) => {
    const el = e.target.closest("[data-tooltip]");
    if (!el) return;
    // 터치로 누르면 브라우저가 mouseover 를 흉내 낸다. 조절 창이 뜨는 뱃지는 설명이 창 안에 있으므로 겹쳐 띄우지 않는다.
    if (isTouch() && el.dataset.badge !== undefined) return;
    show(el);
  });
  document.addEventListener("mouseout", (e) => {
    if (e.target.closest("[data-tooltip]")) hideTooltip();
  });
  document.addEventListener("focusin", (e) => {
    const el = e.target.closest("[data-tooltip]");
    if (el && el.matches(":focus-visible")) show(el);
  });
  document.addEventListener("focusout", hideTooltip);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideTooltip(); });
  // 스크롤 시 툴팁 숨기기 (위치 어긋남 방지)
  document.addEventListener("scroll", hideTooltip, true);
}

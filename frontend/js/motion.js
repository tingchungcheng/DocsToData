// GSAP-powered motion with graceful fallback.
//
// Local-first means the app must work with no internet. GSAP loads from a
// CDN, so every helper here checks for it and simply skips the animation
// (leaving elements in their final state) when it isn't there, when the
// user turned animations off in Settings, or when the OS asks for reduced
// motion.

let enabled = true;
const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

export function setMotionEnabled(value) {
  enabled = Boolean(value);
}

function gsap() {
  if (!enabled || reducedQuery.matches) return null;
  return window.gsap || null;
}

/** A view slides up and fades in; its cards follow in a short stagger. */
export function viewIn(view) {
  const g = gsap();
  if (!g || !view) return;
  g.fromTo(view, { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: 0.45, ease: "power3.out", clearProps: "transform,opacity,visibility" });
  const items = view.querySelectorAll(".view-header > *, .card, .starter, .library-toolbar");
  if (items.length) {
    g.fromTo(
      items,
      { autoAlpha: 0, y: 18 },
      { autoAlpha: 1, y: 0, duration: 0.5, ease: "power3.out", stagger: 0.035, delay: 0.05, clearProps: "transform,opacity,visibility" }
    );
  }
}

/** The sliding pill behind the active sidebar link. */
export function moveIndicator(indicator, link) {
  if (!indicator || !link) return;
  const y = link.offsetTop;
  const h = link.offsetHeight;
  const g = gsap();
  if (!g) {
    indicator.style.transform = `translateY(${y}px)`;
    indicator.style.height = `${h}px`;
    return;
  }
  g.to(indicator, { y, height: h, duration: 0.45, ease: "expo.out" });
}

export function messageIn(el, fromUser = false) {
  const g = gsap();
  if (!g || !el) return;
  g.fromTo(
    el,
    { autoAlpha: 0, y: 12, x: fromUser ? 12 : 0, scale: 0.985 },
    { autoAlpha: 1, y: 0, x: 0, scale: 1, duration: 0.42, ease: "power3.out", clearProps: "transform,opacity,visibility" }
  );
}

export function popIn(el) {
  const g = gsap();
  if (!g || !el) return;
  g.fromTo(
    el,
    { autoAlpha: 0, y: 8, scale: 0.97 },
    { autoAlpha: 1, y: 0, scale: 1, duration: 0.25, ease: "back.out(1.6)", clearProps: "transform,opacity,visibility" }
  );
}

export function staggerIn(nodes, { y = 10, stagger = 0.02 } = {}) {
  const g = gsap();
  if (!g || !nodes || !nodes.length) return;
  g.fromTo(
    nodes,
    { autoAlpha: 0, y },
    { autoAlpha: 1, y: 0, duration: 0.35, ease: "power2.out", stagger, clearProps: "transform,opacity,visibility" }
  );
}

/** Hero headline: words rise in one by one. */
export function heroIn(heading) {
  const g = gsap();
  if (!heading) return;
  const text = heading.textContent;
  if (!g) return;
  heading.replaceChildren();
  // Chinese has no spaces: split per character there, per word elsewhere.
  const parts = /\s/.test(text) ? text.split(/(\s+)/) : Array.from(text);
  for (const part of parts) {
    if (/^\s+$/.test(part)) {
      heading.appendChild(document.createTextNode(part));
      continue;
    }
    const span = document.createElement("span");
    span.className = "hero-word";
    span.textContent = part;
    heading.appendChild(span);
  }
  g.fromTo(
    heading.querySelectorAll(".hero-word"),
    { yPercent: 110, autoAlpha: 0, rotate: 2 },
    { yPercent: 0, autoAlpha: 1, rotate: 0, duration: 0.8, ease: "expo.out", stagger: 0.05 }
  );
}

/** First paint: sidebar items cascade in. */
export function introSequence() {
  const g = gsap();
  if (!g) return;
  g.from(".sidebar .brand, .sidebar .new-chat-btn, .sidebar .nav-link, .sidebar-section, .sidebar-footer > *", {
    autoAlpha: 0,
    x: -14,
    duration: 0.5,
    ease: "power3.out",
    stagger: 0.04,
    clearProps: "transform,opacity,visibility",
  });
}

/** Number ticker for figures in result cards. */
export function countUp(el, to, format) {
  const g = gsap();
  if (!g || !Number.isFinite(to)) {
    el.textContent = format(to);
    return;
  }
  const state = { v: 0 };
  g.to(state, {
    v: to,
    duration: 0.9,
    ease: "power2.out",
    onUpdate: () => {
      el.textContent = format(state.v);
    },
    onComplete: () => {
      el.textContent = format(to);
    },
  });
}

/** GSAP when animations are allowed, else null (Teach mode builds its own timelines). */
export function getGsap() {
  return gsap();
}

// ---------------------------------------------------------------------------
// Web Animations helpers. These don't need GSAP, so pagination, the Projects
// card expand and the Library report zoom still animate offline. Each one
// checks the same switches (Settings toggle, OS reduced motion) and falls
// back to the final state at once.
// ---------------------------------------------------------------------------

/** True when animations are allowed (Settings on, no OS reduced-motion request). */
export function motionAllowed() {
  return enabled && !reducedQuery.matches && typeof Element.prototype.animate === "function";
}

function finished(animation) {
  return animation.finished.catch(() => {});
}

/**
 * Page change: the current items slide out away from the direction of travel,
 * `render()` swaps in the next page, and the new items slide in after them.
 * `dir` is 1 for next, -1 for previous.
 */
export async function pageSwap(container, dir, render) {
  if (!container || !motionAllowed()) {
    render();
    return;
  }
  const shift = 18 * (dir || 1);
  const old = [...container.children];
  container.style.pointerEvents = "none";
  await Promise.all(
    old.map((node) =>
      finished(
        node.animate(
          [
            { opacity: 1, transform: "none" },
            { opacity: 0, transform: `translateX(${-shift}px)` },
          ],
          { duration: 140, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" }
        )
      )
    )
  );
  render();
  container.style.pointerEvents = "";
  [...container.children].forEach((node, i) => {
    node.animate(
      [
        { opacity: 0, transform: `translateX(${shift}px)` },
        { opacity: 1, transform: "none" },
      ],
      { duration: 280, delay: Math.min(i, 12) * 28, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" }
    );
  });
}

/** Grow a freshly inserted block from zero height to its natural height. */
export function expandIn(el) {
  if (!el || !motionAllowed()) return Promise.resolve();
  const height = el.scrollHeight;
  el.style.overflow = "hidden";
  const anim = el.animate(
    [
      { height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px" },
      { height: `${height}px`, opacity: 1 },
    ],
    { duration: 300, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
  );
  return finished(anim).then(() => {
    el.style.overflow = "";
  });
}

/** Shrink a block to zero height; resolves when done so the caller can remove it. */
export function collapseOut(el) {
  if (!el || !motionAllowed()) return Promise.resolve();
  el.style.overflow = "hidden";
  return finished(
    el.animate(
      [
        { height: `${el.offsetHeight}px`, opacity: 1 },
        { height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px" },
      ],
      { duration: 200, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" }
    )
  );
}

/**
 * Zoom `el` out of (or back into, with `reverse`) the rectangle `from`, such as
 * the Library card that was clicked. `backdrop` fades in or out alongside.
 */
export function zoomFromRect(el, from, { backdrop = null, reverse = false } = {}) {
  if (!el || !motionAllowed()) return Promise.resolve();
  const to = el.getBoundingClientRect();
  const anims = [];
  if (from && to.width && to.height) {
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const sx = from.width / to.width;
    const sy = from.height / to.height;
    const frames = [
      { transformOrigin: "top left", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.35, borderRadius: "28px" },
      { transformOrigin: "top left", transform: "none", opacity: 1 },
    ];
    anims.push(
      el.animate(reverse ? frames.reverse() : frames, {
        duration: reverse ? 260 : 420,
        easing: reverse ? "cubic-bezier(0.4, 0, 0.6, 1)" : "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: reverse ? "forwards" : "none",
      })
    );
  } else {
    const frames = [
      { opacity: 0, transform: "scale(0.94)" },
      { opacity: 1, transform: "none" },
    ];
    anims.push(el.animate(reverse ? frames.reverse() : frames, { duration: 220, easing: "ease-out", fill: reverse ? "forwards" : "none" }));
  }
  if (backdrop) {
    const fade = [{ opacity: 0 }, { opacity: 1 }];
    anims.push(backdrop.animate(reverse ? fade.reverse() : fade, { duration: reverse ? 260 : 320, easing: "ease-out", fill: reverse ? "forwards" : "none" }));
  }
  return Promise.all(anims.map(finished));
}

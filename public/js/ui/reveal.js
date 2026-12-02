// Sections below the first screen ease in as they scroll into view. Only content that
// starts outside the viewport is ever held back, a visitor who asks for reduced motion
// sees everything at once, and a timer reveals anything the observer has not reached, so
// no content can stay hidden.
const SETTLE_MS = 6000;

export function installReveal(root = document) {
  if (typeof window === 'undefined' || !('IntersectionObserver' in window)) return;
  if (document.documentElement.dataset.motion === 'reduce' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const below = [...root.querySelectorAll('[data-reveal]')]
    .filter((element) => !element.closest('[hidden]') && element.getBoundingClientRect().top > window.innerHeight);
  if (!below.length) return;
  const show = (element) => { element.classList.add('is-revealed'); element.classList.remove('reveal-pending'); };
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      show(entry.target);
      observer.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -6% 0px', threshold: 0.06 });
  for (const element of below) { element.classList.add('reveal-pending'); observer.observe(element); }
  setTimeout(() => { observer.disconnect(); below.forEach(show); }, SETTLE_MS);
}

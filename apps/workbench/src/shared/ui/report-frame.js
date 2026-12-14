// This asset is loaded by the nonce-authorized script in the opaque, static report frame.
const channel = document.currentScript.nonce;

addEventListener("DOMContentLoaded", () => {
  const measure = () => {
    const body = document.body;
    const bottom = body.getBoundingClientRect().top + Math.max(body.offsetHeight, body.scrollHeight);
    const height = Math.ceil(Math.max(bottom, document.documentElement.getBoundingClientRect().bottom));
    parent.postMessage({ type: "evoloop-report-height", channel, height }, "*");
  };
  const observer = new ResizeObserver(measure);
  observer.observe(document.body);
  observer.observe(document.documentElement);
  addEventListener("load", measure, true);
  addEventListener("resize", measure);
  measure();
});

// A fragment inside the frame used to scroll the frame itself. Move the page to that content position instead.
document.addEventListener("click", event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  const href = link?.getAttribute("href");
  const prefix = "about:srcdoc#";
  if (!href?.startsWith(prefix)) return;
  let fragment = href.slice(prefix.length);
  try { fragment = decodeURIComponent(fragment); } catch { /* use the literal fragment */ }
  const destination = document.getElementById(fragment) ?? document.getElementsByName(fragment)[0];
  if (!destination) return;
  event.preventDefault();
  const offset = destination.getBoundingClientRect().top;
  if (destination instanceof HTMLElement) {
    if (destination.tabIndex < 0) destination.tabIndex = -1;
    destination.focus({ preventScroll: true });
  }
  parent.postMessage({ type: "evoloop-report-anchor", channel, offset }, "*");
});

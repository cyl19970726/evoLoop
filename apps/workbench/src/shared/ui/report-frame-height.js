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

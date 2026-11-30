/* Applies the stored colour theme before the first paint (task d4a19e72; default changed by DEC-058). A separate file, not an inline script: the page's CSP only
   allows scripts from its own origin. The same rule lives in src/shared/theme.ts; a test keeps the storage key and the values equal. A browser that never chose,
   and storage that cannot be read, get 深色. */
(function () {
  var preference = "dark";
  try { var saved = window.localStorage.getItem("evoloop.theme"); if (saved === "light" || saved === "dark" || saved === "system") preference = saved; } catch (e) { /* unreadable: the default */ }
  var dark = preference === "dark" || (preference === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  if (dark) root.setAttribute("data-theme", "dark"); else root.removeAttribute("data-theme");
  root.style.colorScheme = dark ? "dark" : "light";
})();

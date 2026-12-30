// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* The theme, before the first paint. The class on <html> in index.html is the
 * product default (dark); this restores an explicit choice made earlier, from
 * the localStorage key the UI store writes (src/store/ui.ts). It runs in <head>
 * and holds the page until it did: when the store loads, the page is painted
 * already, and a light theme would flash the dark ground on every reload.
 *
 * Not a module, and no part of a bundle: see `firstTheme` in vite.config.ts. */
(function () {
  try {
    const theme = localStorage.getItem("basalt.theme");
    if (theme !== "light" && theme !== "dark") return;
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    root.style.colorScheme = theme;
  } catch {
    /* storage disabled: the default in the class attribute stands */
  }
})();

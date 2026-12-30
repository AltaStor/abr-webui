// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/** Calls `run` after `ms`, or as soon as the tab is shown when it is hidden
 *  then: nobody looks at what a hidden tab reads. The answer cancels it. */
export function laterWhenShown(ms: number, run: () => void): () => void {
  const onShown = () => {
    if (document.hidden) return;
    cancel();
    run();
  };
  const timer = setTimeout(() => {
    if (document.hidden) document.addEventListener("visibilitychange", onShown);
    else run();
  }, ms);
  const cancel = () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onShown);
  };
  return cancel;
}

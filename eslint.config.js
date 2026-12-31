// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import { reactRefresh } from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

/* The rules here find mistakes, not style. A place that breaks one on purpose
 * says why next to its `eslint-disable`; one that nothing breaks any more is
 * reported too. */
export default defineConfig([
  globalIgnores(["dist"]),
  {
    files: ["**/*.{ts,tsx,js,mjs}"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      // A file with a component exports nothing else but plain constants: the
      // dev server then puts a change in without reloading the page.
      reactRefresh.configs.vite(),
    ],
    linterOptions: { reportUnusedDisableDirectives: "error" },
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    rules: {
      // An effect or a memo that leaves out what it reads works with old values.
      "react-hooks/exhaustive-deps": "error",
      // A name with an underscore is one that is not used on purpose.
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      // Advice for the React Compiler, which the console is not built with:
      // resetting a dialog when it opens, or keeping the last value of a prop
      // in a ref, is fine without it.
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/incompatible-library": "off",
    },
  },
]);

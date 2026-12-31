// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/**
 * i18next bootstrap. Import this once for its side effect (see `src/main.tsx`);
 * everything else uses the `useTranslation` hook (react-i18next) or the default
 * export's `i18n.t(...)` for the handful of call sites outside React.
 *
 * The texts are in `locales/<lng>/<namespace>.json`. Those every page needs are
 * in the first load; the others come with the pages that use them, which name
 * them in `src/app/router.tsx` (checked by texts.test.ts). Shared code can only
 * use the first ones: `domain` is the place for what it says. Language selection
 * is driven by the settings store (see `src/i18n/apply.ts`), not a
 * browser-detector plugin.
 */
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES } from "./languages";
import { readInitialLanguage } from "./storage";

/* Only the languages the console actually offers are bundled: English.
 *
 * `locales/` also holds de, fr and es, which are not complete: they lack
 * hundreds of the English keys, and no native speaker has checked them. Offering
 * one, once it is, takes its entry in `languages.ts` and its folder in the
 * patterns below. Vite needs them to be literals, so they cannot derive
 * themselves from LANGUAGES. */
type Texts = Record<string, unknown>;
const first = import.meta.glob<Texts>("./locales/en/{auth,common,components,domain,layout,nav}.json", {
  eager: true,
  import: "default",
});
const ofPages = import.meta.glob<Texts>(
  ["./locales/en/*.json", "!./locales/en/{auth,common,components,domain,layout,nav}.json"],
  { import: "default" },
);

/** The namespaces that only come with a page. */
export type PageTexts =
  | "activity"
  | "dashboard"
  | "inventory"
  | "inventoryBackups"
  | "jobs"
  | "logs"
  | "repositories"
  | "restore"
  | "settings";

/** "./locales/en/jobs.json" → ["en", "jobs"] */
const placeOf = (path: string) => path.replace(/^.*\/locales\/|\.json$/g, "").split("/") as [string, string];

// { en: { common: {...}, nav: {...} }, de: {...}, … }
const resources: Record<string, Record<string, Texts>> = {};
for (const [path, texts] of Object.entries(first)) {
  const [language, namespace] = placeOf(path);
  (resources[language] ??= {})[namespace] = texts;
}

/** Loads the texts of a page, in every bundled language. */
export async function loadTexts(namespaces: readonly PageTexts[]): Promise<void> {
  await Promise.all(
    Object.entries(ofPages).map(async ([path, load]) => {
      const [language, namespace] = placeOf(path);
      if (!namespaces.includes(namespace as PageTexts) || i18n.hasResourceBundle(language, namespace)) return;
      i18n.addResourceBundle(language, namespace, await load());
    }),
  );
}

const namespaces = Object.keys(resources[DEFAULT_LANGUAGE] ?? { common: {} });

void i18n.use(initReactI18next).init({
  resources,
  lng: readInitialLanguage(),
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: SUPPORTED_LANGUAGES,
  ns: namespaces,
  defaultNS: "common",
  interpolation: { escapeValue: false }, // React already escapes.
  returnNull: false,
  // Surface untranslated keys during development so verification catches gaps.
  saveMissing: import.meta.env.DEV,
  missingKeyHandler: import.meta.env.DEV
    ? (lngs, ns, key) => console.warn(`[i18n] missing key: ${ns}:${key} (lng=${lngs.join(",")})`)
    : undefined,
});

export default i18n;

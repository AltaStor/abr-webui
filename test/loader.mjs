// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* Lets Node run the console's own modules in a test, as Vite would build them:
 * the "@/" paths, TypeScript and JSX, `import.meta.env`, JSON and pictures.
 * Used by `npm test` (`node --import ./test/loader.mjs`). */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");
const ENDINGS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

function moduleFile(base) {
  return ENDINGS.map((ending) => base + ending).find((file) => existsSync(file) && statSync(file).isFile());
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const from = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : "";
    const base = specifier.startsWith("@/")
      ? path.join(SRC, specifier.slice(2))
      : specifier.startsWith(".") && from.startsWith(ROOT) && !from.includes("node_modules")
        ? path.resolve(path.dirname(from), specifier)
        : null;
    const file = base && moduleFile(base);
    return file ? { url: pathToFileURL(file).href, shortCircuit: true } : nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || url.includes("/node_modules/")) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const module = (source) => ({ format: "module", source, shortCircuit: true });
    if (/\.tsx?$/.test(file)) {
      const { outputText } = ts.transpileModule(readFileSync(file, "utf-8"), {
        fileName: file,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          inlineSourceMap: true,
        },
      });
      return module(
        outputText
          .replaceAll("import.meta.env", "globalThis.__VITE_ENV__")
          .replaceAll("import.meta.glob(", "globalThis.__VITE_GLOB__(import.meta.url, "),
      );
    }
    if (file.endsWith(".json")) return module(`export default ${readFileSync(file, "utf-8")}`);
    if (/\.(svg|png|css)$/.test(file)) return module(`export default ${JSON.stringify(path.basename(file))}`);
    return nextLoad(url, context);
  },
});

/* What Vite puts into a build. */
const version = Object.fromEntries(
  readFileSync(path.join(ROOT, "APIVER"), "utf-8")
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => line.split("=").map((part) => part.trim())),
);
globalThis.__ABR_API_MAJOR__ = Number(version.ABR_API_MAJOR);
globalThis.__ABR_API_MINOR__ = Number(version.ABR_API_MINOR);
globalThis.__ABR_WEBUI_BUILD__ = "test";
globalThis.__DEMO_WORLD__ = false;
globalThis.__VITE_ENV__ = { DEV: false, PROD: true, MODE: "test" };
globalThis.__VITE_GLOB__ = (from, patterns, { eager = false } = {}) => {
  const directory = path.dirname(fileURLToPath(from));
  const matches = (file, pattern) => {
    const source = pattern.replace(/[.*{},]/g, (c) => ({ ".": "\\.", "*": "[^/]*", "{": "(", "}": ")", ",": "|" })[c]);
    return new RegExp(`^${source}$`).test(file);
  };
  const [wanted, unwanted] = [[], []];
  for (const pattern of [patterns].flat()) (pattern.startsWith("!") ? unwanted : wanted).push(pattern.replace(/^!/, ""));
  const files = wanted.flatMap((pattern) =>
    readdirSync(path.join(directory, path.dirname(pattern)))
      .map((name) => `${path.dirname(pattern)}/${name}`)
      .filter((file) => matches(file, pattern) && !unwanted.some((other) => matches(file, other))),
  );
  const read = (file) => JSON.parse(readFileSync(path.join(directory, file), "utf-8"));
  return Object.fromEntries(files.map((file) => [file, eager ? read(file) : async () => read(file)]));
};

/* The little of a browser the stores touch when they load. */
function storage() {
  const items = new Map();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
    removeItem: (key) => void items.delete(key),
    clear: () => items.clear(),
  };
}
const eventsOf = (target) => ({
  addEventListener: target.addEventListener.bind(target),
  removeEventListener: target.removeEventListener.bind(target),
  dispatchEvent: target.dispatchEvent.bind(target),
});
const events = eventsOf(new EventTarget());
const element = () => ({
  ...events,
  style: {},
  dataset: {},
  classList: { add() {}, remove() {}, toggle() {} },
  setAttribute() {},
  appendChild() {},
});
const browser = {
  localStorage: storage(),
  sessionStorage: storage(),
  location: { search: "", pathname: "/", origin: "https://backup.example", href: "https://backup.example/" },
  matchMedia: () => ({ matches: false, ...events }),
  document: {
    ...eventsOf(new EventTarget()),
    visibilityState: "visible",
    hidden: false,
    documentElement: element(),
    head: element(),
    body: element(),
    createElement: element,
    createTextNode: element,
    querySelector: () => null,
    getElementsByTagName: () => [element()],
  },
};
for (const [name, value] of Object.entries({ ...events, ...browser })) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
globalThis.window = globalThis;

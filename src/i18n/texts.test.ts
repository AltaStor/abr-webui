// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

/* A text whose namespace is not loaded shows as its key. This follows the
 * imports from the first load and from each page, and compares the namespaces
 * the code names with those that are loaded with it. */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const SRC = path.resolve(import.meta.dirname, "..");
const ROUTER = path.join(SRC, "app/router.tsx");
const FIRST = ["auth", "common", "components", "domain", "layout", "nav"];
const ALL = readdirSync(path.join(SRC, "i18n/locales/en")).map((name) => path.basename(name, ".json"));

function sourceOf(file: string): string {
  return readFileSync(file, "utf-8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
}

function moduleOf(from: string, name: string): string | undefined {
  if (!/^(@\/|\.)/.test(name)) return undefined;
  const base = name.startsWith("@/") ? path.join(SRC, name.slice(2)) : path.resolve(path.dirname(from), name);
  return ["", ".ts", ".tsx", "/index.ts"].map((end) => base + end).find((f) => existsSync(f) && statSync(f).isFile());
}

/** Every module that is loaded with this one. A page's own `import()` counts, the router's do not. */
function modulesOf(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry) || !/\.tsx?$/.test(entry)) return seen;
  seen.add(entry);
  const source = sourceOf(entry);
  const names = [...source.matchAll(/^\s*(?:import|export) (?!type )(?:[^;"']*? from )?["']([^"']+)["']/gm)];
  if (entry !== ROUTER) names.push(...source.matchAll(/\bimport\(\s*["']([^"']+)["']/g));
  for (const [, name] of names) {
    const file = moduleOf(entry, name);
    if (file) modulesOf(file, seen);
  }
  return seen;
}

/** The namespaces the modules name: "jobs:…", useTranslation("jobs"), ns="jobs". */
function textsOf(modules: Iterable<string>): Set<string> {
  const sources = [...modules].map(sourceOf);
  return new Set(
    ALL.filter((ns) => {
      const used = new RegExp(`["'\`]${ns}:[a-zA-Z]|(?:useTranslation\\(|ns=\\{?|ns: ?)\\[?(?:"\\w+", ?)*"${ns}"`);
      return sources.some((source) => used.test(source));
    }),
  );
}

const firstLoad = modulesOf(path.join(SRC, "main.tsx"));

test("the first load has the texts of its code", () => {
  assert.ok(firstLoad.size > 50);
  assert.deepEqual([...textsOf(firstLoad)].filter((ns) => !FIRST.includes(ns)), []);
});

const pages = [...sourceOf(ROUTER).matchAll(/lazyRoute\(\s*\(\) => import\("([^"]+)"\),?\s*(\[[^\]]*\])?/g)];

test("every page is loaded with the texts of its code", () => {
  assert.ok(pages.length > 10);
  for (const [, name, texts] of pages) {
    const own = [...modulesOf(moduleOf(ROUTER, name)!)].filter((file) => !firstLoad.has(file));
    const needed = [...textsOf(own)].filter((ns) => !FIRST.includes(ns)).sort();
    assert.deepEqual((JSON.parse(texts ?? "[]") as string[]).sort(), needed, name);
  }
});

// SPDX-License-Identifier: Apache-2.0
// Copyright © 2026 Norvitex OÜ (AltaStor.com)

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { ServerOptions as HttpsServerOptions } from "node:https";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// The AltaStor console is a pure client of the Python
// FastAPI orchestrator. In dev it talks to it same-origin via this proxy, so
// `api.http.ts` can use relative `/api/v1/*` URLs and avoid CORS entirely.
const API_TARGET = process.env.VITE_API_PROXY ?? "https://127.0.0.1";
const apiverText = readFileSync(path.resolve(__dirname, "APIVER"), "utf-8");
const apiverValues = Object.fromEntries(
  apiverText
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => line.split("=").map((part) => part.trim())),
);

// The console's own build, shown in Settings → About next to the server's
// version (ABR-691): the packaging may name it in ABR_WEBUI_VERSION; else the
// checkout says which commit it is; else the package's version.
function webuiBuild(): string {
  if (process.env.ABR_WEBUI_VERSION) return process.env.ABR_WEBUI_VERSION;
  try {
    const described = execFileSync("git", ["describe", "--tags", "--always", "--dirty"], {
      cwd: __dirname,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (described) return described.replace(/^v/, "");
  } catch {
    // No git, or no checkout: the package's version below.
  }
  return JSON.parse(readFileSync(path.resolve(__dirname, "package.json"), "utf-8")).version as string;
}

// The backend used to sit one directory up, back when this console lived at
// `BR/web/`. It is its own repository now, so the module is looked for instead
// of assumed: an explicit ABR_CORE_ROOT first, then a sibling `abr-core`
// checkout, then the old in-repo layout so a pre-split tree still works.
const CORE_MODULE = path.join("python", "srv", "core", "tls_bootstrap.py");

const CORE_ROOT_CANDIDATES = [
  process.env.ABR_CORE_ROOT,
  path.resolve(__dirname, "..", "abr-core"),
  path.resolve(__dirname, ".."),
].filter((candidate): candidate is string => Boolean(candidate));

function resolveCoreRoot(): string | undefined {
  return CORE_ROOT_CANDIDATES.find((root) => existsSync(path.join(root, CORE_MODULE)));
}

// The script that sets the theme before the first paint. It must not wait for
// the bundle, and the server's Content-Security-Policy allows no script inside
// the page, so it is a file of its own. Like the bundle's, its name goes with
// its content, and browsers keep it. It takes the place of the comment
// `first-theme` in index.html.
function firstTheme(): Plugin {
  const source = readFileSync(path.resolve(__dirname, "src/first-theme.js"), "utf-8");
  const fileName = `assets/first-theme-${createHash("sha256").update(source).digest("hex").slice(0, 8)}.js`;
  let building = false;
  return {
    name: "first-theme",
    configResolved: (config) => {
      building = config.command === "build";
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName, source });
    },
    transformIndexHtml: (html) =>
      html.replace("<!-- first-theme -->", `<script src="/${building ? fileName : "src/first-theme.js"}"></script>`),
  };
}

// Reuse the backend's self-signed certificate (python/srv/core/tls_bootstrap.py)
// instead of minting a separate one for the web UI: this generates it on first
// run / renews it when it's close to expiry, exactly like the API server does
// on startup, and prints the resulting cert/key paths.
function resolveDevTls(): HttpsServerOptions | undefined {
  const coreRoot = resolveCoreRoot();
  if (!coreRoot) {
    warnPlainHttp(
      `no AltaStor core checkout containing ${CORE_MODULE} was found (looked in ` +
        `${CORE_ROOT_CANDIDATES.join(", ")}); set ABR_CORE_ROOT to the abr-core checkout`,
    );
    return undefined;
  }

  try {
    const output = execFileSync(
      process.env.PYTHON_BIN ?? "python3",
      ["-m", "python.srv.core.tls_bootstrap"],
      { cwd: coreRoot, encoding: "utf-8" },
    );
    const [certPath, keyPath] = output.trim().split("\n");
    if (!certPath || !keyPath) {
      throw new Error("tls_bootstrap did not print both a cert and a key path");
    }
    return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
  } catch (err) {
    warnPlainHttp(
      `\`python -m python.srv.core.tls_bootstrap\` failed in ${coreRoot}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return undefined;
  }
}

/** One loud, self-explaining line — the fallback silently halves the dev setup
 *  (http://, and a browser that then refuses the https API proxy), so it has to
 *  say what went wrong and where it looked. */
function warnPlainHttp(reason: string): void {
  console.warn(
    `[vite] Serving dev/preview over plain HTTP: could not load the backend's ` +
      `self-signed TLS certificate — ${reason}.`,
  );
}

export default defineConfig(({ command }) => {
  // Only dev (`vite`) and preview (`vite preview`) run a server; `vite build`
  // has no use for a certificate and shouldn't need Python available to run.
  const https = command === "serve" ? resolveDevTls() : undefined;

  return {
    plugins: [react(), firstTheme()],
    define: {
      __ABR_API_MAJOR__: JSON.stringify(Number(apiverValues.ABR_API_MAJOR)),
      __ABR_API_MINOR__: JSON.stringify(Number(apiverValues.ABR_API_MINOR)),
      __ABR_WEBUI_BUILD__: JSON.stringify(webuiBuild()),
      __DEMO_WORLD__: JSON.stringify(command === "serve" || process.env.ABR_DEMO_WORLD === "1"),
    },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      // This machine only: a dev server hands out the source and forwards /api.
      // `npm run dev -- --host` opens it to the network for one run.
      host: "localhost",
      // Project convention: dev server on 3000, proxying the API to the
      // orchestrator on 443 (override the target with VITE_API_PROXY; a
      // core that fell back to a high port needs https://127.0.0.1:8443).
      port: process.env.PORT ? Number(process.env.PORT) : 3000,
      strictPort: false,
      https,
      proxy: {
        "/api": {
          target: API_TARGET,
          changeOrigin: true,
          secure: false,
        },
      },
    },
    preview: {
      host: "localhost",
      port: process.env.PORT ? Number(process.env.PORT) : 3000,
      strictPort: false,
      https,
      proxy: {
        "/api": {
          target: API_TARGET,
          changeOrigin: true,
          secure: false,
        },
      },
    },
    build: {
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          manualChunks: {
            "react-vendor": ["react", "react-dom", "react-router-dom"],
            // recharts needs clsx too, and its chunk would take it along: every page would load the charts then.
            "ui-utils": ["clsx", "tailwind-merge", "class-variance-authority"],
            charts: ["recharts"],
            motion: ["framer-motion"],
            query: ["@tanstack/react-query", "@tanstack/react-table"],
          },
        },
      },
    },
  };
});

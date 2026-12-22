import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineNuxtConfig } from "nuxt/config";
import {
  parseAppManifestV2,
  projectShellBootstrapFromManifest,
  serializeSafeJsonForScript,
} from "@nimiplatform/app-tools/vite";

const FRONTEND_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(FRONTEND_DIR, "..");
const NIMI_MANIFEST = parseAppManifestV2(readFileSync(path.join(REPO_ROOT, "nimi.app.yaml"), "utf8"));
const IS_PRODUCTION = process.env.NODE_ENV === "production" || process.env.NIMI_APP_PRODUCTION === "true";
const NIMI_SHELL_BOOTSTRAP = projectShellBootstrapFromManifest(NIMI_MANIFEST, {
  carrier: "native",
  ...(IS_PRODUCTION ? {} : { shellVersion: "dev" }),
});

// https://v3.nuxtjs.org/api/configuration/nuxt.config
export default defineNuxtConfig({
  ssr: false,
  buildDir: "node_modules/.cache/nuxt",

  devServer: {
    host: "127.0.0.1",
    port: 4429,
  },

  components: {
    dirs: [],
  },

  vue: {
    compilerOptions: {
      isCustomElement: (tag: string) => tag === "nimi-shell" || tag === "nimi-model-pill",
    },
  },

  vite: {
    cacheDir: path.join(REPO_ROOT, ".vite"),
    define: {
      __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(NIMI_SHELL_BOOTSTRAP),
    },
  },

  build: {
    transpile: ["vue-i18n"],
  },

  modules: [
    "@nuxtjs/tailwindcss",
    "@pinia/nuxt",
    "@vueuse/nuxt",
    "unplugin-icons/nuxt",
    "shadcn-nuxt",
    "@nuxt/eslint",
  ],

  eslint: {
    config: {},
  },

  runtimeConfig: {
    public: {
      otelServiceName: process.env.NUXT_PUBLIC_OTEL_SERVICE_NAME || "homebox-frontend",
      otelServiceVersion: process.env.NUXT_PUBLIC_OTEL_SERVICE_VERSION || "1.0.0",
      otelSampleRate: process.env.NUXT_PUBLIC_OTEL_SAMPLE_RATE || "1.0",
      otelDebug: process.env.NUXT_PUBLIC_OTEL_DEBUG || "false",
    },
  },

  app: {
    baseURL: "/",
    cdnURL: "./",
    head: {
      base: { href: "/" },
      script: [
        { innerHTML: 'window.__HOMEBOX_BASE__="/";' },
        {
          id: "nimi-shell-bootstrap",
          type: "application/json",
          innerHTML: serializeSafeJsonForScript(NIMI_SHELL_BOOTSTRAP),
        },
        { src: "./set-theme.js" },
      ],
    },
  },

  css: ["@/assets/css/main.css"],

  postcss: {
    plugins: {
      tailwindcss: {},
      autoprefixer: {},
    },
  },

  compatibilityDate: "2024-11-29",
});

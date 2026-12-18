import { initNimiShellForNativeRenderer } from "~~/nimi/shell-bootstrap";
import { ensureLocalHomeboxSession } from "~~/nimi/local-session";

export default defineNuxtPlugin({
  name: "nimi-shell",
  order: -30,
  async setup() {
    initNimiShellForNativeRenderer();

    // Provision a frictionless local household session on cold launch unless the user
    // explicitly signed out on the current visit.
    const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    if (params?.get("logged_out") !== "1") {
      await ensureLocalHomeboxSession();
    }
  },
});

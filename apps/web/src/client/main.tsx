import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { PublicClientAcceptanceView } from "./components/PublicClientAcceptanceView.js";
import { PublicIntakeGatekeeperView } from "./components/PublicIntakeGatekeeperView.js";
import "./styles.css";
import "./styles/cli-memory.css";
import "./styles/task-post-intent.css";
import "./styles/commercial-wedge.css";
import "./styles/a2a-hub.css";
import "./styles/chat-theme.css";
import "./styles/plaza-theme.css";
import "./styles/workspace-theme.css";
import "./styles/dialog-theme.css";
import "./styles/public-theme.css";

const searchParams =
  typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
const intakeSlug = searchParams?.get("intake")?.trim() || null;
const acceptToken =
  searchParams?.get("deal")?.trim() ||
  searchParams?.get("accept")?.trim() ||
  null;

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(
    <StrictMode>
      {intakeSlug ? (
        <PublicIntakeGatekeeperView slug={intakeSlug} />
      ) : acceptToken ? (
        <PublicClientAcceptanceView token={acceptToken} />
      ) : (
        <App />
      )}
    </StrictMode>,
  );
}

if (typeof window !== "undefined" && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Ignore service worker registration failures in unsupported or test environments
    });
  });
}

import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { loadLocalePack, normalizeLocale } from "./lib/i18nMessages";
import "./styles/app.css";

async function mountApp(): Promise<void> {
  try {
    const cachedLocale =
      typeof localStorage !== "undefined" ? localStorage.getItem("arcshell.locale") : null;
    await loadLocalePack(normalizeLocale(cachedLocale));
  } catch {
    // Fallback to synchronously loaded default packs
  }
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

void mountApp();

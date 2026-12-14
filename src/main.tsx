import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import "./styles/site.css";
import "./styles/mobile.css";
import { initMobileShell } from "./lib/offline/runtime";

// Safe areas and the Android back button, only inside the native shell.
initMobileShell();

createRoot(document.getElementById("root")!).render(<App />);

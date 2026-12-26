import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./style.css";

// Never navigate away from the unsaved project when no editor can accept a file.
for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, event => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  });
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode><App /></React.StrictMode>
);
import "./studio.css";

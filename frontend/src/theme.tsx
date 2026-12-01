// Colour theme: follow the system (default), or always light / dark. The choice is kept in this browser
// (localStorage "aj.theme", also read by index.html, privacy.html and terms.html before the page is painted)
// and applied as <html data-theme="light|dark">; styles.css defines the colours of each theme.
import { useEffect, useState } from "react";

export type ThemeChoice = "system" | "light" | "dark";
const KEY = "aj.theme";
const ORDER: ThemeChoice[] = ["system", "light", "dark"];

export function storedTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch { return "system"; }
}

export function applyTheme(choice: ThemeChoice) {
  if (choice === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = choice;
  try {
    if (choice === "system") localStorage.removeItem(KEY); else localStorage.setItem(KEY, choice);
  } catch { /* storage blocked: the choice lasts until the page is closed */ }
}

const LABEL: Record<ThemeChoice, string> = { system: "Theme: as the system", light: "Theme: light", dark: "Theme: dark" };
const ICON: Record<ThemeChoice, string> = { system: "◐", light: "☀", dark: "☾" };

/** Button of the top bar: system → light → dark. */
export function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>(storedTheme);
  useEffect(() => applyTheme(choice), [choice]);
  const next = ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length];
  return (
    <button type="button" className="ghost theme-toggle" onClick={() => setChoice(next)}
      title={`${LABEL[choice]} (click for ${LABEL[next].slice(7)})`} aria-label={`${LABEL[choice]}. Change to ${LABEL[next].slice(7)}`}>
      <span aria-hidden>{ICON[choice]}</span>
    </button>
  );
}

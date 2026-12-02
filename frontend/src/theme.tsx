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
/** Icons as SVG: the Unicode symbols (◐ ☀ ☾) are missing or tiny in some system fonts. */
const ICON: Record<ThemeChoice, JSX.Element> = {
  system: <><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none" /></>,
  light: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" /></>,
  dark: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
};

/** Button of the top bar: system → light → dark. */
export function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>(storedTheme);
  useEffect(() => applyTheme(choice), [choice]);
  const next = ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length];
  return (
    <button type="button" className="ghost theme-toggle" onClick={() => setChoice(next)}
      title={`${LABEL[choice]} (click for ${LABEL[next].slice(7)})`} aria-label={`${LABEL[choice]}. Change to ${LABEL[next].slice(7)}`}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{ICON[choice]}</svg>
    </button>
  );
}

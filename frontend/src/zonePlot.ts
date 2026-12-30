// Figure of the "Compare groups" page: one dot per biological replicate, with the mean and its 95 % confidence interval.
// Pure functions that return the SVG as text: the same drawing is shown (components/ZonePlot.tsx) and exported, and node
// checks it (scripts/test-zone-plot.mts). There is no DOM to measure the text, so its width comes from the Arial metrics.
//  * Groups are columns while their labels and dots fit; otherwise they are rows, which can be as tall as needed.
//  * The width is always 17 cm (two columns of a journal), so the text is printed at the size chosen here.
import type { PlotColumn } from "./compareTypes";

export interface PlotInput { title: string; columns: PlotColumn[]; diskMm: number | null }
/** CSS colours. ``surface`` is the background, also inside the hollow dots. */
export interface PlotTheme { text: string; muted: string; grid: string; data: string; surface: string }

/** Always light: a figure for a paper does not depend on the theme of the screen. */
export const EXPORT_THEME: PlotTheme = { text: "#17202a", muted: "#5f6b78", grid: "#dde3e9", data: "#0f766e", surface: "#ffffff" };
export const SCREEN_THEME: PlotTheme = { text: "var(--text)", muted: "var(--muted)", grid: "var(--border)", data: "var(--accent)", surface: "var(--surface)" };

export const PLOT_CAPTION = "One dot per biological replicate; line, mean; bar, its 95% confidence interval.";
/** 17 cm in CSS pixels (96 per inch). */
export const PLOT_WIDTH = 643;
const FONT = "Arial, 'Liberation Sans', Helvetica, sans-serif";
const AXIS = "Inhibition zone diameter (mm)", DISK = "disk (no zone)";

const SIZE = 11, LINE = 14, TITLE = 13, TITLE_LINE = 17, EDGE = 10;
const DOT = 4, /** Between centres of dots: their diameter, the stroke and a gap. */ APART = 2 * DOT + 2.5;
const GAP = 8, MEAN = 14, CAP = 8;
/** Between the ends of the axis and the plot area, so that a dot on the first or last tick is whole. */
const INSET = 8;
const PLOT_HEIGHT = 290, MAX_PITCH = 170, MAX_COLUMN_LINES = 5, MAX_ROW_LABEL = 210;

// ------------------------------------------------------------------ text

/** The labels are written by the user. Characters that XML forbids (controls, lone surrogates) make the whole file unreadable. */
export const escapeXml = (s: string): string => s
  .replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Arial widths, in thousandths of the size, of the characters from space to "~". */
const WIDTHS = ("278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 " +
  "1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 " +
  "333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584").split(" ").map(Number);
export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const c of s.normalize("NFD").replace(/\p{M}/gu, "")) {
    const code = c.codePointAt(0)!;
    w += WIDTHS[code - 32] ?? (c === "·" ? 333 : code < 0x1100 ? 700 : 1000); // Greek, Cyrillic...: about 700; CJK and emoji: a full em
  }
  return (w * size * (bold ? 1.08 : 1)) / 1000;
}

/** Lines of at most ``width``. The parts of a label ("species · strain · condition") are kept whole when they fit. */
export function wrapText(text: string, width: number, size = SIZE, bold = false): string[] {
  const fits = (s: string) => textWidth(s, size, bold) <= width;
  const lines: string[] = [];
  let line = "";
  const push = () => { if (line) lines.push(line); line = ""; };
  for (const part of text.replace(/\s+/g, " ").trim().split(" · ")) {
    if (line && fits(`${line} · ${part}`)) { line += ` · ${part}`; continue; }
    push();
    for (const word of part.split(" ")) {
      if (line && fits(`${line} ${word}`)) { line += ` ${word}`; continue; }
      push();
      for (const c of word) { if (line && !fits(line + c)) push(); line += c; } // A word longer than the line is cut
    }
  }
  push();
  return lines;
}
const wordsFit = (text: string, width: number) => text.split(/\s+/).every((w) => textWidth(w, SIZE) <= width);

// ----------------------------------------------------------------- scale

export interface Scale { lo: number; hi: number; ticks: number[] }

/** Axis for these columns. It does not start at 0: the dots are read by position, not by length. */
export function zoneScale(given: PlotColumn[]): Scale {
  const columns = given.map(clean);
  const data = columns.flatMap((c) => [...c.points.map((p) => p.value), ...(c.mean === null ? [] : [c.mean])]);
  if (!data.length) data.push(5, 35);
  const min = data.reduce((a, b) => Math.min(a, b)), max = data.reduce((a, b) => Math.max(a, b));
  // With two replicates the interval can be ten times wider than the data. It is cut there, or the dots would be a single blot.
  const reach = Math.max(max - min, 10);
  const ends = columns.flatMap((c) => c.ci ?? []);
  let lo = Math.max(ends.reduce((a, b) => Math.min(a, b), min), min - reach, Math.min(0, min));
  let hi = Math.min(ends.reduce((a, b) => Math.max(a, b), max), max + reach);
  if (hi - lo < 4) { const mid = (lo + hi) / 2; lo = Math.max(mid - 2, Math.min(0, min)); hi = mid + 2; } // Identical values
  const raw = (hi - lo) / 6, power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((k) => k * power).find((s) => s >= raw * 0.999) ?? 10 * power);
  const first = Math.floor(lo / step + 1e-9), last = Math.ceil(hi / step - 1e-9);
  return { lo: first * step, hi: last * step, ticks: Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step) };
}

// ------------------------------------------------------------------ dots

/**
 * Sideways offset of each dot so that none hides another: each one goes as near the centre as the dots already placed
 * allow. Without randomness, so the same data always gives the same figure.
 */
export function swarm(along: number[], apart = APART): number[] {
  const out = along.map(() => 0), placed: number[] = [];
  for (const i of along.map((_, k) => k).sort((a, b) => along[a] - along[b] || a - b)) {
    const near = placed.filter((k) => Math.abs(along[k] - along[i]) < apart);
    // The nearest free place is the centre or touches one of the neighbours.
    const free = [0, ...near.flatMap((k) => { const d = Math.sqrt(apart ** 2 - (along[k] - along[i]) ** 2); return [out[k] + d, out[k] - d]; })]
      .filter((x) => near.every((k) => Math.hypot(out[k] - x, along[k] - along[i]) >= apart - 1e-6));
    out[i] = free.reduce((a, b) => (Math.abs(b) < Math.abs(a) - 1e-6 ? b : a));
    placed.push(i);
  }
  return out;
}

// ---------------------------------------------------------------- figure

const mm = (v: number) => v.toFixed(1);
const finite = (v: number | null): v is number => typeof v === "number" && Number.isFinite(v);
/** Only what can be drawn: a value that is not a number is left out instead of breaking the figure. */
const clean = (c: PlotColumn): PlotColumn => ({
  ...c, points: c.points.filter((p) => finite(p.value)), mean: finite(c.mean) ? c.mean : null,
  ci: c.ci && finite(c.ci[0]) && finite(c.ci[1]) ? c.ci : null,
});

/** The figure in words, for screen readers. */
export function zonePlotAlt({ title, columns }: Pick<PlotInput, "title" | "columns">): string {
  const groups = columns.map(clean).map((c) => {
    const none = c.points.filter((p) => p.no_zone).length;
    return `${c.label}: n = ${c.points.length}`
      + (c.mean === null ? ", no mean" : `, mean ${mm(c.mean)} mm`)
      + (c.ci ? `, 95% CI ${mm(c.ci[0])} to ${mm(c.ci[1])} mm` : ", no confidence interval")
      + (none ? `, ${none} without inhibition zone` : "");
  });
  return `${title ? `${title}. ` : ""}Dot plot of inhibition zone diameters. ${groups.length ? `${groups.join("; ")}.` : "No groups."}`;
}

const n2 = (v: number) => String(Math.round(v * 100) / 100 || 0); // "|| 0": also turns -0 into 0

export function zonePlotSvg(input: PlotInput, theme: PlotTheme = EXPORT_THEME): string {
  const columns = input.columns.map(clean), scale = zoneScale(input.columns);
  const disk = finite(input.diskMm) && input.diskMm >= scale.lo && input.diskMm <= scale.hi ? input.diskMm : null;
  const count = Math.max(columns.length, 1);
  const out: string[] = [];
  const line = (x1: number, y1: number, x2: number, y2: number, stroke: string, width: number, more = "") =>
    out.push(`<line x1="${n2(x1)}" y1="${n2(y1)}" x2="${n2(x2)}" y2="${n2(y2)}" stroke="${stroke}" stroke-width="${width}"${more}/>`);
  const text = (x: number, y: number, s: string, anchor: "start" | "middle" | "end", fill = theme.text, more = "") =>
    out.push(`<text x="${n2(x)}" y="${n2(y)}" text-anchor="${anchor}" fill="${fill}"${more}>${escapeXml(s)}</text>`);

  const titleLines = wrapText(input.title, PLOT_WIDTH - 2 * EDGE, TITLE, true);
  titleLines.forEach((l, i) => text(EDGE, EDGE + TITLE + i * TITLE_LINE, l, "start", theme.text, ` font-size="${TITLE}" font-weight="700"`));
  let top = EDGE + titleLines.length * TITLE_LINE + 8;

  /** Distance of each dot along the axis from its start, and the offset to the sides. */
  const place = (length: number) => {
    const k = (length - 2 * INSET) / (scale.hi - scale.lo);
    const pos = (v: number) => INSET + (v - scale.lo) * k;
    const offsets = columns.map((c) => swarm(c.points.map((p) => pos(p.value))));
    return { pos, offsets, half: offsets.map((o) => o.reduce((a, x) => Math.max(a, Math.abs(x)), 0) + DOT + 1) };
  };

  // Columns, if the labels fit under them without cutting words and the dots fit in their width.
  const colLeft = 58, colRight = PLOT_WIDTH - (disk === null ? EDGE : 60);
  const pitch = Math.min((colRight - colLeft) / count, MAX_PITCH), side = (GAP + MEAN) / 2;
  let labels = columns.map((c) => wrapText(c.label, pitch - 8));
  let layout = place(PLOT_HEIGHT);
  const vertical = columns.every((c, i) => wordsFit(c.label, pitch - 8) && labels[i].length <= MAX_COLUMN_LINES && layout.half[i] + side <= pitch / 2 - 2);

  let left: number, right: number, bottom: number, centres: number[];
  if (vertical) {
    [left, right, bottom] = [colLeft, colRight, top + PLOT_HEIGHT];
    centres = columns.map((_, i) => (left + right) / 2 + (i - (count - 1) / 2) * pitch);
  } else {
    labels = columns.map((c) => wrapText(c.label, MAX_ROW_LABEL));
    const widest = labels.flat().reduce((a, l) => Math.max(a, textWidth(l, SIZE)), 40);
    [left, right] = [EDGE + Math.ceil(widest) + 12, PLOT_WIDTH - EDGE];
    layout = place(right - left);
    if (disk !== null) top += LINE; // Its label goes over the plot
    let y = top;
    centres = columns.map((_, i) => {
      const height = Math.max((labels[i].length + 1) * LINE, 2 * (layout.half[i] + side)) + 12;
      y += height;
      return y - height / 2;
    });
    bottom = Math.max(y, top + 40);
  }
  /** Point of the page from a distance along the axis of values and a place along the axis of groups. */
  const at = (along: number, across: number): [number, number] => (vertical ? [across, bottom - along] : [left + along, across]);
  /** Straight mark at a fixed value (gridline, cap, mean). */
  const across = (along: number, from: number, to: number, stroke: string, width: number, more = "") =>
    line(...at(along, from), ...at(along, to), stroke, width, more);
  const [start, end] = vertical ? [left, right] : [top, bottom];

  for (const t of scale.ticks) {
    const p = layout.pos(t);
    across(p, start, end, theme.grid, 1);
    if (vertical) text(left - 7, bottom - p + 4, String(t), "end", theme.muted);
    else text(left + p, bottom + 16, String(t), "middle", theme.muted);
  }
  if (vertical) {
    line(left, top, left, bottom, theme.muted, 1);
    const [x, y] = [EDGE + 11, (top + bottom) / 2];
    text(x, y, AXIS, "middle", theme.text, ` transform="rotate(-90 ${n2(x)} ${n2(y)})"`);
  } else {
    line(left, bottom, right, bottom, theme.muted, 1);
    text((left + right) / 2, bottom + 34, AXIS, "middle");
  }
  if (disk !== null) {
    const p = layout.pos(disk);
    across(p, start, end, theme.muted, 1, ` stroke-dasharray="4 3"`);
    if (vertical) DISK.split(/ (?=\()/).forEach((l, i) => text(right + 6, bottom - p - 2 + i * 12, l, "start", theme.muted));
    else {
      const half = textWidth(DISK, SIZE) / 2;
      text(Math.min(Math.max(left + p, left + half), right - half), top - 5, DISK, "middle", theme.muted);
    }
  }

  let cut = false;
  columns.forEach((c, i) => {
    const dots = centres[i] - side, stat = dots + layout.half[i] + GAP + MEAN / 2;
    c.points.forEach((p, k) => {
      const [x, y] = at(layout.pos(p.value), dots + layout.offsets[i][k]);
      out.push(`<circle cx="${n2(x)}" cy="${n2(y)}" r="${DOT}" fill="${p.no_zone ? theme.surface : theme.data}" stroke="${theme.data}" stroke-width="1.5">`
        + `<title>${escapeXml(`${p.label ? `Replicate ${p.label}: ` : ""}${p.no_zone ? `no zone (${mm(p.value)} mm)` : `${mm(p.value)} mm`}`)}</title></circle>`);
    });
    if (c.ci) {
      const ends = c.ci.map((v) => Math.min(Math.max(v, scale.lo), scale.hi));
      line(...at(layout.pos(ends[0]), stat), ...at(layout.pos(ends[1]), stat), theme.text, 1.5);
      c.ci.forEach((v, k) => {
        const p = layout.pos(ends[k]);
        if (Math.abs(v - ends[k]) < 1e-9) return across(p, stat - CAP / 2, stat + CAP / 2, theme.text, 1.5);
        cut = true; // An arrowhead instead of the cap: the interval does not end here
        const tip = p + (k ? 6 : -6);
        out.push(`<path d="M${at(tip, stat).map(n2).join(" ")}L${at(p, stat - CAP / 2).map(n2).join(" ")}L${at(p, stat + CAP / 2).map(n2).join(" ")}Z" fill="${theme.text}"/>`);
      });
    }
    if (c.mean !== null) across(layout.pos(c.mean), stat - MEAN / 2, stat + MEAN / 2, theme.text, 2.5);
    const rows = [...labels[i], `n = ${c.points.length}`];
    const [x, y] = vertical ? [centres[i], bottom + 17] : [left - 10, centres[i] - (rows.length * LINE) / 2 + 11];
    rows.forEach((l, k) => text(x, y + k * LINE, l, vertical ? "middle" : "end", k === rows.length - 1 ? theme.muted : theme.text));
  });

  let height = vertical ? bottom + 17 + labels.reduce((a, l) => Math.max(a, l.length), 0) * LINE : bottom + 34;
  const legend = (s: string, mark: (y: number) => string) => {
    height += height === legendTop ? 24 : 17;
    out.push(mark(height - 4));
    text(left + 14, height, s, "start", theme.muted);
  };
  const legendTop = height;
  if (columns.some((c) => c.points.some((p) => p.no_zone)))
    legend("Hollow dot: no inhibition zone, shown at the diameter of the disk", (y) => `<circle cx="${n2(left + 4)}" cy="${n2(y)}" r="${DOT}" fill="none" stroke="${theme.data}" stroke-width="1.5"/>`);
  if (cut) legend("Arrowhead: the confidence interval goes on beyond the axis", (y) => `<path d="M${n2(left + 4)} ${n2(y - 4)}l4 7h-8Z" fill="${theme.text}"/>`);
  height = Math.ceil(height + EDGE);

  const alt = escapeXml(zonePlotAlt(input));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PLOT_WIDTH}" height="${height}" viewBox="0 0 ${PLOT_WIDTH} ${height}" role="img" aria-label="${alt}" font-family="${FONT}" font-size="${SIZE}">`
    + `<desc>${alt} ${escapeXml(PLOT_CAPTION)}</desc>`
    + `<rect width="${PLOT_WIDTH}" height="${height}" fill="${theme.surface}"/>`
    + `${out.join("")}</svg>`;
}

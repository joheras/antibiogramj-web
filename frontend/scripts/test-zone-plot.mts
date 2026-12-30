// Figure of the comparison of groups (src/zonePlot.ts): node --experimental-strip-types scripts/test-zone-plot.mts [folder for the samples]
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PlotColumn } from "../src/compareTypes.ts";
import { escapeXml, PLOT_WIDTH, SCREEN_THEME, swarm, textWidth, wrapText, zonePlotAlt, zonePlotSvg, zoneScale } from "../src/zonePlot.ts";

const column = (label: string, values: number[], more: Partial<PlotColumn> = {}): PlotColumn => {
  const mean = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const sd = values.length > 1 ? Math.sqrt(values.reduce((a, v) => a + (v - mean!) ** 2, 0) / (values.length - 1)) : null;
  const half = sd === null ? 0 : ([0, 0, 12.706, 4.303, 3.182, 2.776][values.length] ?? 2.2) * sd / Math.sqrt(values.length);
  return { key: label, label, points: values.map((value, i) => ({ label: String(i + 1), value, no_zone: value === 6 })), mean, ci: sd === null ? null : [mean! - half, mean! + half], ...more };
};

/** Minimal XML check: tags are balanced, attributes are quoted and not repeated, and there is no stray "&" or "<". */
function parse(svg: string) {
  const tags: { name: string; attrs: Record<string, string>; text: string }[] = [], open: typeof tags = [];
  let end = 0;
  for (const m of svg.matchAll(/<(\/?)([a-z]+)((?: [\w:-]+="[^"<]*")*)(\/?)>/g)) {
    const between = svg.slice(end, m.index);
    assert.ok(!/[<>]/.test(between), `stray markup: ${between.slice(0, 80)}`);
    if (open.length) open.at(-1)!.text += between; else assert.equal(between, "");
    end = m.index + m[0].length;
    if (m[1]) { assert.equal(open.pop()?.name, m[2]); continue; }
    const pairs = [...m[3].matchAll(/([\w:-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]);
    const tag = { name: m[2], attrs: Object.fromEntries(pairs), text: "" };
    assert.equal(Object.keys(tag.attrs).length, pairs.length, "repeated attribute");
    tags.push(tag);
    if (!m[4]) open.push(tag);
  }
  assert.equal(end, svg.length);
  assert.equal(open.length, 0);
  assert.ok(!/&(?!(amp|lt|gt|quot|#39);)/.test(svg), "stray &");
  return tags;
}
const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

type Box = { x0: number; x1: number; y0: number; y1: number; what: string };
const cross = (a: Box, b: Box) => a.x0 < b.x1 - 0.01 && b.x0 < a.x1 - 0.01 && a.y0 < b.y1 - 0.01 && b.y0 < a.y1 - 0.01;

function check(name: string, columns: PlotColumn[], diskMm: number | null = 6, title = "Cefoxitin 30") {
  const svg = zonePlotSvg({ title, columns, diskMm }), tags = parse(svg);
  assert.ok(!/NaN|Infinity|undefined|null|var\(/.test(svg.replace(/<(title|text|desc)[^>]*>[^<]*/g, "").replace(/aria-label="[^"]*"/, "")), name);
  const root = tags[0], height = Number(root.attrs.height);
  assert.equal(root.attrs.role, "img");
  assert.equal(root.attrs["aria-label"], escapeXml(zonePlotAlt({ title, columns })));

  // The plot area is that of the gridlines.
  const lines = tags.filter((t) => t.name === "line").map((t) => ["x1", "y1", "x2", "y2"].map((k) => Number(t.attrs[k])));
  const grid = lines.slice(0, zoneScale(columns).ticks.length), xs = grid.flatMap((l) => [l[0], l[2]]), ys = grid.flatMap((l) => [l[1], l[3]]);
  const area = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  for (const l of lines) assert.ok(l[0] >= 0 && l[2] <= PLOT_WIDTH && l[1] >= 0 && l[3] <= height, name);

  // Dots: all there, whole inside the plot, with their <title>, and apart. (The one of the legend has no title.)
  const dots = tags.flatMap((t, i) => (t.name === "circle" && tags[i + 1]?.name === "title" ? [t] : []))
    .map((t) => ({ x: Number(t.attrs.cx), y: Number(t.attrs.cy), r: Number(t.attrs.r) + 0.75 }));
  assert.equal(dots.length, columns.flatMap((c) => c.points).filter((p) => Number.isFinite(p.value)).length, name);
  const slack = 9; // INSET: the first and last gridlines are inside the plot area
  for (const d of dots) assert.ok(d.x - d.r >= area.x0 - slack && d.x + d.r <= area.x1 + slack && d.y - d.r >= area.y0 - slack && d.y + d.r <= area.y1 + slack, `${name}: dot out of the plot`);
  dots.forEach((a, i) => dots.slice(i + 1).forEach((b) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.r + b.r, `${name}: dots overlap`)));

  // Texts: whole inside the figure and apart from each other and from the dots.
  const boxes: Box[] = tags.filter((t) => t.name === "text").map((t) => {
    const size = Number(t.attrs["font-size"] ?? 11), what = unescape(t.text), w = textWidth(what, size, "font-weight" in t.attrs), x = Number(t.attrs.x), y = Number(t.attrs.y);
    if (t.attrs.transform) return { x0: x - size * 0.75, x1: x + size * 0.2, y0: y - w / 2, y1: y + w / 2, what };
    const x0 = x - { start: 0, middle: w / 2, end: w }[t.attrs["text-anchor"]]!;
    return { x0, x1: x0 + w, y0: y - size * 0.75, y1: y + size * 0.2, what };
  });
  boxes.forEach((a, i) => {
    assert.ok(a.x0 >= 0 && a.x1 <= PLOT_WIDTH && a.y0 >= 0 && a.y1 <= height, `${name}: "${a.what}" is cut`);
    for (const b of boxes.slice(i + 1)) assert.ok(!cross(a, b), `${name}: "${a.what}" on "${b.what}"`);
    for (const d of dots) assert.ok(!cross(a, { x0: d.x - d.r, x1: d.x + d.r, y0: d.y - d.r, y1: d.y + d.r, what: "" }), `${name}: dot on "${a.what}"`);
  });
  if (process.argv[2]) writeFileSync(join(process.argv[2], `${name}.svg`), svg);
  return { svg, tags, texts: boxes.map((b) => b.what) };
}

// Escaping: the labels are written by the user.
assert.equal(escapeXml(`<a b="c" d='e'>&\u0000\u0007\ud800é`), "&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;é");
const evil = check("escaping", [column(`<script>alert("1")</script> & 'x' ]]>`, [20, 21]), column("\u0001a\ud800 <b>", [22])], 6, `A & <b> "t"`);
assert.ok(!/<script|<b>/.test(evil.svg));

// Text and scale.
assert.deepEqual(wrapText("Staphylococcus epidermidis · ATCC 12228 · 2% NaCl", 150), ["Staphylococcus epidermidis", "ATCC 12228 · 2% NaCl"]);
assert.ok(wrapText("x".repeat(200), 100).every((l) => textWidth(l, 11) <= 100));
assert.deepEqual(wrapText("", 100), []);
assert.deepEqual(zoneScale([column("a", [20, 20, 20])]).ticks, [18, 19, 20, 21, 22]);
for (const values of [[6, 6], [0, 0.5], [6, 40], [20, 21.3], [100, 900], [21.7]]) {
  const s = zoneScale([column("a", values)]);
  assert.ok(s.lo >= 0 && s.lo <= Math.min(...values) && s.hi >= Math.max(...values), values.join());
  assert.ok(s.ticks.length >= 4 && s.ticks.length <= 9, `${values}: ${s.ticks}`);
}
assert.deepEqual(swarm([0, 50, 100]), [0, 0, 0]);
assert.deepEqual(swarm([5, 5, 5], 10), [0, 10, -10]);

// Samples.
const long = (i: number) => `Staphylococcus epidermidis · ATCC ${12228 + i} · ${i}% NaCl`;
const around = (m: number, n: number) => Array.from({ length: n }, (_, i) => Math.round((m + Math.sin(i * 7 + m) * 1.6) * 10) / 10);
const two = check("two-groups", [column("Control", [24.1, 25, 24.6, 25.3]), column("2% NaCl", [20.2, 21.1, 20.4, 19.6])]);
assert.ok(!two.texts.some((t) => /disk|Hollow/.test(t)), "the disk is out of the axis");
check("one-group", [column("Escherichia coli · ATCC 25922", [24.1, 25, 24.6])]);
check("five-long", Array.from({ length: 5 }, (_, i) => column(long(i), around(20 + i, 5))));
check("twelve-long", Array.from({ length: 12 }, (_, i) => column(long(i), around(15 + i, 5))));
const none = check("no-zone", [column("Wild type", [22.3, 23.1, 21.9]), column("mecA", [6, 6, 6]), column("mecA · 2% NaCl", [6, 9.4, 6, 8.1])]);
assert.ok(none.texts.includes("disk") && none.texts.includes("(no zone)") && none.texts.some((t) => t.startsWith("Hollow dot")));
check("no-zone-rows", Array.from({ length: 8 }, (_, i) => column(long(i), i % 3 ? around(15 + i, 4) : [6, 6, 6])));
check("identical", [column("A", Array(5).fill(20)), column("B", Array(12).fill(20)), column("C", [20])]);
check("many", [column("A", around(20, 60)), column("B", Array(60).fill(21))]);
const wide = check("wide-interval", [column("Two replicates", [18, 22]), column("Three replicates", [19, 20, 21])]);
assert.ok(wide.texts.some((t) => t.startsWith("Arrowhead")));
check("empty", [column("No data", []), column("One", [21]), column("Not a number", [NaN, 20], { mean: NaN, ci: [NaN, Infinity] })], NaN);
check("no-groups", [], null, "");
check("only-empty", [column("", []), column("", [])], null);
check("long-word", [column("x".repeat(180), [20, 21]), column("耐甲氧西林金黄色葡萄球菌 ".repeat(5), [20])], 6, "Title ".repeat(40));
for (let n = 1; n <= 14; n++) check(`n${n}`, Array.from({ length: n }, (_, i) => column(i % 2 ? long(i) : `G${i}`, i % 4 ? around(12 + i, 6) : [6, 6])));

assert.equal(zonePlotAlt({ title: "T", columns: [column("A", [20, 20]), column("B", [6])] }),
  "T. Dot plot of inhibition zone diameters. A: n = 2, mean 20.0 mm, 95% CI 20.0 to 20.0 mm; B: n = 1, mean 6.0 mm, no confidence interval, 1 without inhibition zone.");
const screen = zonePlotSvg({ title: "T", columns: [column("A", [6, 20])], diskMm: 6 }, SCREEN_THEME);
parse(screen);
assert.ok(/var\(--accent\)/.test(screen) && !/#[0-9a-f]{6}/.test(screen), "on screen, only the colours of the theme");
console.log("zone plot: ok");

import { useMemo, useState } from "react";
import { download } from "../api";
import type { PlotColumn } from "../compareTypes";
import { PLOT_CAPTION, PLOT_WIDTH, SCREEN_THEME, zonePlotSvg } from "../zonePlot";

/** 17 cm at 300 dpi. */
const PNG_WIDTH = Math.round((17 / 2.54) * 300);

async function pngOf(svg: string): Promise<Blob> {
  const scale = PNG_WIDTH / PLOT_WIDTH;
  // The size is changed in the file itself: Safari draws an SVG at its own size and then enlarges the pixels.
  const large = svg.replace(/ width="(\d+)" height="(\d+)"/, (_, w, h) => ` width="${Math.round(w * scale)}" height="${Math.round(h * scale)}"`);
  const url = URL.createObjectURL(new Blob([large], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d")!.drawImage(img, 0, 0);
    return await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Empty image"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Dot plot of the zone diameters of each group, with its downloads. ``filename``: without extension. */
export default function ZonePlot({ title, columns, diskMm, filename }: { title: string; columns: PlotColumn[]; diskMm: number | null; filename: string }) {
  const [error, setError] = useState("");
  const svg = useMemo(() => zonePlotSvg({ title, columns, diskMm }, SCREEN_THEME), [title, columns, diskMm]);
  const save = async (type: "svg" | "png") => {
    setError("");
    try {
      const file = zonePlotSvg({ title, columns, diskMm });
      const blob = type === "svg" ? new Blob([file], { type: "image/svg+xml" }) : await pngOf(file);
      const url = URL.createObjectURL(blob);
      download({ url, filename: `${filename.replace(/[^\p{L}\p{N} ._-]+/gu, "_").trim() || "figure"}.${type}` });
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setError(`The ${type.toUpperCase()} file could not be created.`);
    }
  };
  return (
    <figure className="figure">
      {/* On a phone the figure keeps its size and scrolls here, not the page. zonePlotSvg escapes every text. */}
      <div style={{ overflowX: "auto" }} tabIndex={0} role="group" aria-label="Figure" dangerouslySetInnerHTML={{ __html: svg }} />
      <figcaption>{PLOT_CAPTION}</figcaption>
      <div className="actions" style={{ marginTop: 10 }}>
        <button className="small" onClick={() => save("svg")}>Download SVG</button>
        <button className="small" onClick={() => save("png")}>Download PNG</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </figure>
  );
}

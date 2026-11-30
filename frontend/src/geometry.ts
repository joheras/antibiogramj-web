// Circle geometry of the analysis wizard: rotating the plate circles with the photo, and placing the crop of the
// next plate when one photo holds several plates.
import type { Circle } from "./api";

/** The circle `c` of a `width` x `height` image after rotating the image by `turns` quarter turns clockwise
 * (negative: anticlockwise), with the pixel mapping of cv2.rotate / cv.ts rotateQuarter. */
export function rotateCircle(c: Circle, turns: number, width: number, height: number): Circle {
  const t = ((turns % 4) + 4) % 4;
  if (t === 1) return { cx: height - 1 - c.cy, cy: c.cx, r: c.r };
  if (t === 2) return { cx: width - 1 - c.cx, cy: height - 1 - c.cy, r: c.r };
  if (t === 3) return { cx: c.cy, cy: width - 1 - c.cx, r: c.r };
  return c;
}

/** True when the two circles overlap by more than a sliver (two plates side by side do not). */
export function overlaps(a: Circle, b: Circle): boolean {
  return Math.hypot(a.cx - b.cx, a.cy - b.cy) < 0.8 * (a.r + b.r);
}

/** Crop circle for the next plate of a photo: the detected plate if it is not one already analysed, otherwise a
 * circle of the size of the last plate in the first free place (left to right, top to bottom). */
export function nextPlateCircle(detected: Circle | null, done: Circle[], width: number, height: number): Circle {
  if (detected && !done.some((d) => overlaps(d, detected))) return detected;
  const r = Math.min(done.length ? done[done.length - 1].r : Math.min(width, height) / 2, width / 2, height / 2);
  const step = Math.max(1, r / 4);
  for (let cy = r; cy <= height - r; cy += step) {
    for (let cx = r; cx <= width - r; cx += step) {
      const c = { cx, cy, r };
      if (!done.some((d) => overlaps(d, c))) return c;
    }
  }
  return { cx: width / 2, cy: height / 2, r };
}

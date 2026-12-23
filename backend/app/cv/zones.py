"""Inhibition-zone measurement (same algorithm as frontend/src/browser/zones.ts).

Two readings are taken on the brightness around every disk, sampled along ``ANGLES`` rays with a step of 1 px:

* the *step*: the radius where the mean brightness rises most from the inside to the outside (clear agar to lawn),
  leaving out the other disks and the rim of the plate;
* the *votes*: the share of the rays that are clear up to a radius and reach the level of the lawn just outside it.

The step gives the zone. When its edge is weak, or the two readings disagree, or "no zone" is read without lawn
around the disk, the zone is marked for review: it must be checked by eye (reflections, merged zones, thin lawn).
Lengths are in disk radii, so the result does not depend on the resolution. The thresholds were tuned with the
Dryad set 10.5061/dryad.5dv41nsfj and with phone photos measured by hand.
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from .processing import Circle

ANGLES = 120
MAX_RADIUS = 8.0        # farthest edge searched
PLATE_FRACTION = 0.45   # radius of the area measured / side of the cropped plate (leaves out the rim)
NO_ZONE_RADIUS = 1.75   # smaller zones with lawn-like brightness are "no zone"
SMALL_ZONE_EDGE = 0.25  # edge of a small zone on a bright background that deserves a review
MIN_EDGE = 0.25         # weaker edges are marked for review
MAX_DISAGREEMENT = 0.5  # between both readings (3 mm of diameter with 6 mm disks)
MIN_LAWN_SHARE = 0.8    # rays with lawn next to the disk needed to trust "no zone"


@dataclass
class Zone:
    r: float
    review: bool


def _cumulative(values: np.ndarray) -> np.ndarray:
    return np.concatenate([np.zeros((ANGLES, 1)), np.cumsum(values, axis=1, dtype=np.float64)], axis=1)


def _rays(image: np.ndarray, mask: np.ndarray, x: float, y: float, length: int) -> tuple[np.ndarray, np.ndarray]:
    """Brightness (bilinear) and validity of the pixels along the rays that leave (x, y)."""
    h, w = image.shape
    t = np.arange(ANGLES) * 2 * np.pi / ANGLES
    rr = np.arange(length)
    px, py = x + rr * np.cos(t)[:, None], y + rr * np.sin(t)[:, None]
    x0, y0 = np.floor(px).astype(int), np.floor(py).astype(int)
    inside = (x0 >= 0) & (y0 >= 0) & (x0 < w - 1) & (y0 < h - 1)
    x0, y0 = np.where(inside, x0, 0), np.where(inside, y0, 0)
    fx, fy = px - x0, py - y0
    img = image.astype(np.float64)
    values = ((img[y0, x0] * (1 - fx) + img[y0, x0 + 1] * fx) * (1 - fy)
              + (img[y0 + 1, x0] * (1 - fx) + img[y0 + 1, x0 + 1] * fx) * fy)
    valid = inside & mask[y0 + (fy >= 0.5), x0 + (fx >= 0.5)]
    return np.where(valid, values, 0.0), valid


def measure_zones(brightness: np.ndarray, disks: list[Circle]) -> list[Zone]:
    """Zone radius (px) of every disk; the radius of the disk itself when there is no zone."""
    if not disks:
        return []
    h, w = brightness.shape
    R = float(np.median([d.r for d in disks]))
    yy, xx = np.ogrid[:h, :w]
    plate = (xx - w / 2) ** 2 + (yy - h / 2) ** 2 <= (PLATE_FRACTION * min(h, w)) ** 2
    near_disk = [(xx - d.cx) ** 2 + (yy - d.cy) ** 2 <= (1.35 * R) ** 2 for d in disks]
    free = plate & (np.sum(near_disk, axis=0) == 0)
    smooth = cv2.GaussianBlur(brightness, (0, 0), 0.12 * R)
    if not free.any():
        return [Zone(d.r, True) for d in disks]
    dark, mid, bright = (float(v) for v in np.percentile(smooth[free], [5, 75, 90]))
    zones = []
    for i, d in enumerate(disks):
        others = np.zeros((h, w), bool)
        for j, m in enumerate(near_disk):
            if j != i:
                others |= m
        zones.append(_measure(*_rays(smooth, plate & ~others, d.cx, d.cy, int(MAX_RADIUS * R) + 1), d.r, R, dark, mid, bright))
    return zones


def _measure(P: np.ndarray, M: np.ndarray, disk_r: float, R: float, dark: float, mid: float, bright: float) -> Zone:
    n = P.shape[1]
    start, window, side, tol = int(np.ceil(1.15 * R)), int(round(1.2 * R)), max(3, int(0.6 * R)), max(1, int(0.18 * R))
    near = P[:, start:int(1.7 * R)][M[:, start:int(1.7 * R)]]
    if near.size <= 20:
        return Zone(disk_r, True)  # the disk is outside the area that can be measured
    clear, median = float(np.percentile(near, 30)), float(np.median(near))
    around = P[:, start:int(6 * R)][M[:, start:int(6 * R)]]
    lawn = 0.5 * float(np.percentile(around, 90)) + 0.5 * bright
    # Brightness is limited around the level next to the disk, so scratches and reflections do not dominate.
    limit = max(35.0, 0.8 * (mid - dark))
    c = _cumulative(np.where(M, np.clip(P, clear - limit, clear + limit), 0))
    k = _cumulative(M)
    base = min(clear, dark + 0.5 * (lawn - dark))
    g = _cumulative((P > base + 0.4 * (lawn - base)) & M)

    step, votes = np.zeros(n), np.zeros(n)
    for r in range(start + 2, n - side):
        a, o = max(start, r - window), min(n - 1, r + window)
        ki, ko = k[:, r] - k[:, a], k[:, o] - k[:, r]
        ok = (ki >= 0.8 * (r - a)) & (ko >= 0.8 * (o - r)) & (o - r >= 0.6 * window)
        if ok.sum() >= 0.2 * ANGLES:
            step[r] = ((c[ok, o] - c[ok, r]) / ko[ok] - (c[ok, r] - c[ok, a]) / ki[ok]).mean() / limit
        if r - tol > start:
            seen, grown = k[:, r - tol] - k[:, start], g[:, r - tol] - g[:, start]
        else:
            seen, grown = np.ones(ANGLES), np.zeros(ANGLES)
        o0, o1 = r + tol, min(n - 1, r + tol + side)
        out, lawn_out = k[:, o1] - k[:, o0], g[:, o1] - g[:, o0]
        votes[r] = ((out >= 0.7 * (o1 - o0)) & (lawn_out >= 0.75 * out) & (seen > 0)
                    & (grown <= 0.12 * np.maximum(seen, 1))).mean()

    r, voted = int(step.argmax()), int(votes.argmax())
    edge, agreed = float(step[r]), float(votes[r])
    span = max(mid - dark, 1.0)
    level = (median - dark) / span
    if r <= R or (edge < 0.2 and (clear - dark) / span > 0.6 and agreed < 0.4):
        return Zone(disk_r, float(votes[voted]) < MIN_LAWN_SHARE)
    if r < NO_ZONE_RADIUS * R and level > 0.5:
        # Usually the shadow of the disk on the lawn; with a clear edge it can be a small zone.
        if edge >= SMALL_ZONE_EDGE:
            return Zone(float(r), True)
        return Zone(disk_r, float(votes[voted]) < MIN_LAWN_SHARE)
    review = edge < MIN_EDGE or abs(r - voted) > MAX_DISAGREEMENT * R or (level > 0.45 and r < 2 * R)
    return Zone(float(r), review)

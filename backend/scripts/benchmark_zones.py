"""Error of the inhibition-zone measurement against known diameters.

    python scripts/benchmark_zones.py                    # synthetic plates (the true diameter is known)
    python scripts/benchmark_zones.py --csv zones.csv    # real plates measured by a reference method

The CSV has a row per disk: image,cx,cy,r,diameter_mm (disk centre and radius in pixels of the image; the path is
relative to the CSV). The disks are given, so only the measurement of the zone is evaluated, not the disk detection.
Synthetic plates are only a check of the algorithm: they say nothing of the accuracy with photos.
"""

from __future__ import annotations

import argparse
import csv
import statistics
import sys
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.cv import processing as cvp  # noqa: E402
from app.cv.zones import measure_zones  # noqa: E402

DISK_MM, PLATE_MM = 6.0, 90.0
LARGE = [28.0, 32.0, 36.0, 40.0, 44.0]  # mm
SPOTS = [(0, 0)] + [(27 * np.cos(a), 27 * np.sin(a)) for a in np.arange(6) * np.pi / 3]  # mm from the centre


def synthetic(zones: list[float], lawn: int, agar: int, seed: int, shade: int = 0, blur_mm: float = 0.4,
              size: int = 1600):
    """A plate with a disk per zone. ``shade``: brightness difference between both sides of the plate."""
    rng, px = np.random.default_rng(seed), size / PLATE_MM
    yy, xx = np.mgrid[:size, :size].astype(np.float32)
    disks = [cvp.Circle(size / 2 + x * px, size / 2 + y * px, DISK_MM / 2 * px) for (x, y), _ in zip(SPOTS, zones)]
    image = np.full((size, size), float(lawn), np.float32)
    for d, mm in zip(disks, zones):
        if mm > DISK_MM:
            image[(xx - d.cx) ** 2 + (yy - d.cy) ** 2 < (mm / 2 * px) ** 2] = agar
    image = cv2.GaussianBlur(image, (0, 0), blur_mm * px)
    image += shade * (xx / size - 0.5)
    for d in disks:
        image[(xx - d.cx) ** 2 + (yy - d.cy) ** 2 < d.r ** 2] = 235
    image = cv2.GaussianBlur(image, (0, 0), 1.2) + rng.normal(0, 3, image.shape)
    image[(xx - size / 2) ** 2 + (yy - size / 2) ** 2 > (size / 2) ** 2] = 15
    return cv2.merge([np.clip(image, 0, 255).astype(np.uint8)] * 3), disks


def measure(image: np.ndarray, disks: list[cvp.Circle]) -> list[float]:
    """Diameters in mm, with the steps of the application (contrast, brightness, scale from the disks)."""
    brightness = cvp.brightness_channel(cvp.enhance_contrast(image))
    scale = 2 * statistics.median(d.r for d in disks) / DISK_MM
    return [2 * z.r / scale for z in measure_zones(brightness, disks)]


def report(title: str, pairs: list[tuple[float, float]]) -> None:
    errors = [m - t for t, m in pairs]
    within = lambda mm: 100 * sum(abs(e) <= mm for e in errors) / len(errors)  # noqa: E731
    missed = sum(m < 7 and t >= 10 for t, m in pairs)
    print(f"{title:34} n={len(pairs):4}  bias {statistics.mean(errors):+6.2f}  MAE {statistics.mean(map(abs, errors)):5.2f}  "
          f"±2 mm {within(2):5.1f} %  ±3 mm {within(3):5.1f} %  read as no zone {missed}")


def run_synthetic(seeds: int, size: int) -> None:
    looks = {"clear (lawn 170, agar 90)": (170, 90, 0), "faint (lawn 130, agar 105)": (130, 105, 0),
             "bright agar (lawn 210, agar 160)": (210, 160, 0), "uneven light (170/90, 60 levels)": (170, 90, 60)}
    everything, by_size = [], defaultdict(list)
    for title, (lawn, agar, shade) in looks.items():
        pairs = []
        for seed in range(seeds):
            rng = np.random.default_rng(1000 + seed)
            # Zones that do not touch each other (27 mm between centres), and plates with one large zone in the centre.
            zones = list(rng.uniform(8, 25, 7).round(1)) if seed % 2 else [LARGE[seed // 2 % len(LARGE)]]
            image, disks = synthetic([*zones], lawn, agar, seed, shade, size=size)
            pairs += zip(zones, measure(image, disks))
        report(title, pairs)
        everything += pairs
    for t, m in everything:
        by_size["8-15 mm" if t < 15 else "15-25 mm" if t < 25.5 else "28-32 mm" if t < 33 else "36-44 mm"].append((t, m))
    print()
    for group in ("8-15 mm", "15-25 mm", "28-32 mm", "36-44 mm"):
        report(group, by_size[group])
    report("all", everything)


def run_csv(path: Path) -> None:
    plates = defaultdict(list)
    for row in csv.DictReader(path.open(newline="", encoding="utf-8")):
        plates[row["image"]].append(row)
    pairs = []
    for name, rows in plates.items():
        image = cv2.imread(str(path.parent / name))
        if image is None:
            print(f"not read: {name}", file=sys.stderr)
            continue
        disks = [cvp.Circle(float(r["cx"]), float(r["cy"]), float(r["r"])) for r in rows]
        pairs += zip([float(r["diameter_mm"]) for r in rows], measure(image, disks))
    report(path.name, pairs)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--csv", type=Path)
    parser.add_argument("--seeds", type=int, default=20, help="synthetic plates per lighting")
    parser.add_argument("--size", type=int, default=1600, 
                        help="synthetic plates: side of the image in pixels (the application works at 1600 or less)")
    args = parser.parse_args()
    run_csv(args.csv) if args.csv else run_synthetic(args.seeds, args.size)

"""Inhibition zones of synthetic plates: size, absence of zone and marks for review."""
import cv2
import numpy as np
import pytest

from app.cv.processing import Circle
from app.cv.zones import measure_zones

SIZE, PX = 900, 10.0  # px, px/mm


def plate(zones, lawn=170, agar=70, noise=3):
    """A plate with a disk in the centre and up to four around it; ``zones`` in mm (6: no zone)."""
    spots = [(0, 0), (-22, -22), (22, -22), (-22, 22), (22, 22)]
    disks = [Circle(SIZE / 2 + x * PX, SIZE / 2 + y * PX, 3 * PX) for (x, y), _ in zip(spots, zones)]
    image = np.full((SIZE, SIZE), lawn, np.uint8)
    for d, mm in zip(disks, zones):
        if mm > 6:
            cv2.circle(image, (int(d.cx), int(d.cy)), int(mm / 2 * PX), agar, -1)
    for d in disks:
        cv2.circle(image, (int(d.cx), int(d.cy)), int(d.r), 235, -1)
    image = cv2.GaussianBlur(image, (0, 0), 3) + np.random.default_rng(1).normal(0, noise, image.shape)
    return np.clip(image, 0, 255).astype(np.uint8), disks


def mm(zone):
    return 2 * zone.r / PX


def test_sizes():
    sizes = [24, 12, 18, 20, 6]
    zones = measure_zones(*plate(sizes))
    assert [mm(z) for z in zones] == pytest.approx(sizes, abs=1)
    assert not any(z.review for z in zones)


@pytest.mark.parametrize("size", [30, 36, 42])
def test_large_zones(size):
    """The former algorithm stopped at about 34 mm."""
    zone = measure_zones(*plate([size]))[0]
    assert mm(zone) == pytest.approx(size, abs=1) and not zone.review


def test_faint_edge_is_reviewed():
    assert measure_zones(*plate([24], lawn=76, agar=70, noise=1))[0].review


def test_disk_outside_the_measurable_area_is_reviewed():
    image, _ = plate([20])
    zone = measure_zones(image, [Circle(20, 20, 30)])[0]
    assert zone.r == 30 and zone.review


def test_no_disks():
    assert measure_zones(np.zeros((50, 50), np.uint8), []) == []

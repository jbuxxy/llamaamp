#!/usr/bin/env python3
"""LlamaAmp app icon: DJ Llama's llama head rebuilt as an equalizer.

The head silhouette is traced column-by-column from DJ Llama's own icon
(assets/brand/dj-llama-icon.png), then re-drawn as rounded EQ bars — the ears
become the two tallest bars. Each bar is solid green; DJ Llama's headphones are layered back on top so
it reads as the same character without any face detail.

    python3 -I scripts/make-icon.py            # writes public/icons/*
"""
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'assets', 'brand', 'dj-llama-icon.png')
OUT = os.path.join(ROOT, 'public', 'icons')

CREAM = (240, 234, 218, 255)
CREAM_SHADE = (222, 213, 190, 255)
DARK = (18, 22, 18, 255)
LIME = (74, 222, 128, 255)
# Llama head: near-white with a green hue (the headphones keep PHONES)
HEAD = (220, 252, 231, 255)
BG = (9, 10, 11, 255)

src = Image.open(SRC).convert('RGBA')
a = np.asarray(src).astype(int)
r, g, b, al = a[..., 0], a[..., 1], a[..., 2], a[..., 3]
opaque = al > 128
green = opaque & (g > r + 60) & (g > b + 40)
dark = opaque & (np.maximum(np.maximum(r, g), b) < 80)
light = opaque & (r > 170) & (g > 160) & ~green  # cream fur + tan snout
tan = light & (r - b > 35) & (r < 236)
H, W = light.shape

# --- trace the head silhouette per column (cream only; headphones are green) ---
cols = [x for x in range(W) if light[:, x].sum() > 4]
x_min, x_max = min(cols), max(cols)
top = {x: int(np.argmax(light[:, x])) for x in cols}
bottom = {x: int(H - 1 - np.argmax(light[::-1, x])) for x in cols}

# --- bars ---
N = 7
span = x_max - x_min + 1
pitch = span / N
bar_w = pitch * 0.8
bars = []
for i in range(N):
    c0 = int(x_min + i * pitch)
    c1 = int(x_min + (i + 1) * pitch)
    xs = [x for x in range(c0, c1) if x in top]
    if not xs:
        continue
    t = min(top[x] for x in xs)
    btm = max(bottom[x] for x in xs)
    cx = (c0 + c1) / 2
    bars.append((cx - bar_w / 2, t, cx + bar_w / 2, btm))

# Face features (eyes, nose, mouth, snout) live inside the head, below the ears
head_mid_top = int(np.median([top[x] for x in cols if abs(x - (x_min + x_max) / 2) < span * 0.12]))
yy, xx = np.mgrid[0:H, 0:W]
inside = np.zeros_like(light)
for x in cols:
    inside[top[x] + 10 : bottom[x] - 10, x] = True
cx_head = (x_min + x_max) / 2
face_zone = inside & (yy > head_mid_top + 55) & (np.abs(xx - cx_head) < span * 0.36)
features = face_zone & (dark | tan)
# Grow the snout so it reads as a solid patch across the bar gaps
snout = Image.fromarray((features * 255).astype('uint8')).filter(ImageFilter.MaxFilter(3))
features = np.asarray(snout) > 0
features &= face_zone

# Headphones = green plus their dark outline ring
ring = np.asarray(Image.fromarray((green * 255).astype('uint8')).filter(ImageFilter.MaxFilter(9))) > 0
phones = green | (ring & dark)

# --- headphone bars ---
# Same EQ language as the head, laid where DJ Llama's headphones actually sit:
# ear cups = bars right beside the ears, headband = broken bars arcing over the head.
PHONES = (22, 163, 74, 255)


def runs(col):
    ys = np.where(col)[0]
    out = []
    if len(ys):
        s0 = p0 = ys[0]
        for y in ys[1:]:
            if y != p0 + 1:
                out.append((s0, p0))
                s0 = y
            p0 = y
        out.append((s0, p0))
    return out


def col_runs(cx):
    xs = range(int(cx - bar_w / 2), int(cx + bar_w / 2) + 1)
    rs = [r for x in xs if 0 <= x < W for r in runs(phones[:, x]) if r[1] - r[0] > 6]
    return rs


centers = [(b[0] + b[2]) / 2 for b in bars]
left = [centers[0] - n * pitch for n in (1, 2)]
right = [centers[-1] + n * pitch for n in (1, 2)]

# Cups: two bars each side, one empty bar-slot away from the head, at the
# height DJ Llama's ear cups sit (vertical extent traced from the original).
GAP = 1  # empty bar slots between head and cups
cup_rs = [r for cx in left for r in col_runs(cx) if r[1] > 175]
cup_top = max(min(r[0] for r in cup_rs), 175)
cup_btm = max(r[1] for r in cup_rs)
cup_bars = []
for side, edge in ((-1, centers[0]), (1, centers[-1])):
    for n, inset in ((1 + GAP, 0), (2 + GAP, 14)):  # outer bar a touch shorter, like the cup's curve
        cx = edge + side * n * pitch
        cup_bars.append((cx - bar_w / 2, cup_top + inset, cx + bar_w / 2, cup_btm - inset))

# Band: broken bars on an elliptical arch over the head, from cup to cup.
BAND_H = 30
mid = (centers[0] + centers[-1]) / 2
band_top = min(r[0] for cx in centers for r in col_runs(cx) if r[0] < 165)
reach = 3 + GAP - 1  # slots beyond the head: ends one slot short of the outer cup bar, above the inner one
end_dx = centers[-1] + reach * pitch - mid
end_top = cup_top - 14 - BAND_H  # last segment sits just above the cups
R = end_dx * 1.07
drop = (end_top - band_top) / (1 - (1 - (end_dx / R) ** 2) ** 0.5)
band_caps = []
for n in range(-(3 + reach), 4 + reach):
    cx = mid + n * pitch
    dx = abs(cx - mid)
    t = band_top + drop * (1 - (1 - (dx / R) ** 2) ** 0.5)
    band_caps.append((cx - bar_w / 2, t, cx + bar_w / 2, t + BAND_H))


def render(content_scale: float, rounded: bool, size: int = 512) -> Image.Image:
    S = 4  # supersample
    big = size * S
    img = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    radius = int(big * 0.22) if rounded else 0
    d.rounded_rectangle([0, 0, big - 1, big - 1], radius=radius, fill=BG)
    # soft green glow behind the head
    glow = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([big * 0.12, big * 0.28, big * 0.88, big * 1.04], fill=(34, 197, 94, 70))
    glow = glow.filter(ImageFilter.GaussianBlur(big * 0.08))
    mask = Image.new('L', (big, big), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, big - 1, big - 1], radius=radius, fill=255)
    img.paste(glow, (0, 0), Image.composite(glow, Image.new('RGBA', (big, big)), mask))

    k = content_scale * S * size / W
    off = (big - W * k) / 2
    oy = (big - H * k) / 2 + big * 0.015
    T = lambda x, y: (off + x * k, oy + y * k)  # noqa: E731

    def bar(x0, y0, x1, y1, fill, o=2.5):
        p0, p1 = T(x0, y0), T(x1, y1)
        w = p1[0] - p0[0]
        o *= k
        d.rounded_rectangle([p0[0] - o, p0[1] - o, p1[0] + o, p1[1] + o], radius=w * 0.3 + o, fill=DARK)
        d.rounded_rectangle([p0[0], p0[1], p1[0], p1[1]], radius=w * 0.3, fill=fill)

    # Head: one solid pale-mint bar per vertical slice
    for (x0, y0, x1, y1) in bars:
        bar(x0, y0, x1, y1, HEAD)
    # Headphones, also as EQ bars, all inside the head bars' vertical span:
    # cups = bars either side of the head on the same baseline,
    # headband = peak-hold caps arcing between the ears.
    for (x0, y0, x1, y1) in cup_bars:
        bar(x0, y0, x1, y1, PHONES)
    for (x0, y0, x1, y1) in band_caps:
        bar(x0, y0, x1, y1, PHONES)
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    any_icon = render(0.86, rounded=True)
    any_icon.save(os.path.join(OUT, 'icon-512.png'))
    any_icon.resize((192, 192), Image.LANCZOS).save(os.path.join(OUT, 'icon-192.png'))
    maskable = render(0.74, rounded=False)  # content inside the 80% safe zone
    maskable.save(os.path.join(OUT, 'maskable-512.png'))
    maskable.resize((192, 192), Image.LANCZOS).save(os.path.join(OUT, 'maskable-192.png'))
    render(0.80, rounded=False, size=180).save(os.path.join(OUT, 'apple-touch-icon.png'))  # iOS rounds it itself
    render(0.92, rounded=True, size=64).save(os.path.join(OUT, 'favicon-64.png'))
    print(f'bars: {len(bars)}, head x {x_min}-{x_max}, mid-top y {head_mid_top}', file=sys.stderr)


if __name__ == '__main__':
    main()

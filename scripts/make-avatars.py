#!/usr/bin/env python3
"""Profile avatars: DJ Llama (assets/brand/dj-llama-icon.png) recoloured, each with a prop.

Every variant gets a fur colour, a headphone colour and a prop picked to stand out from both (sunglasses on
mint, a mustache on purple, a crown on pink, …). Props are drawn in the logo's own style: flat colour with the
same near-black outline. Output: public/avatars/<id>.png (256 px, on a dark disc).

    python3 -I scripts/make-avatars.py
"""
import math
import os

import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'assets', 'brand', 'dj-llama-icon.png')
OUT = os.path.join(ROOT, 'public', 'avatars')
S = 2  # supersample: draw at 1024, scale down for smooth edges
INK = (18, 22, 18, 255)
LW = 9 * S  # outline width, matching the logo's line weight


def hexrgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


# id, label, fur, headphones, prop, prop colours
VARIANTS = [
    ('classic', 'Classic', '#F0EADA', '#4ADE80', None, {}),
    ('shades', 'Shades', '#A7EBC0', '#FF8A3D', 'sunglasses', {'c': '#111418'}),
    ('stache', 'Mustache', '#B9A0F2', '#F7D51D', 'mustache', {'c': '#4A2E1B'}),
    ('royal', 'Royal', '#F7AECD', '#0F8F86', 'crown', {'c': '#F5C542', 'gem': '#E5484D'}),
    ('beanie', 'Beanie', '#A6D1F7', '#4B2FD1', 'beanie', {'c': '#E5484D', 'pom': '#FFFFFF'}),
    ('dapper', 'Dapper', '#F9BE94', '#D90F24', 'bowtie', {'c': '#2F6BFF'}),
    ('starry', 'Starry', '#F6E383', '#9A3FE0', 'starglasses', {'c': '#FF3D9A'}),
    ('cap', 'Ball Cap', '#7FE0DA', '#F03FB5', 'cap', {'c': '#E5484D'}),
    ('tophat', 'Top Hat', '#CDD1DA', '#1F8A4C', 'tophat', {'c': '#15171B', 'band': '#E5484D'}),
    ('party', 'Party', '#F8988A', '#F5F5F5', 'partyhat', {'c': '#2F6BFF', 'stripe': '#FFD43B'}),
    ('lovestruck', 'Lovestruck', '#A87C5A', '#22E0FF', 'heartglasses', {'c': '#FF4F8B'}),
    ('pirate', 'Pirate', '#7F98B8', '#8A5A2B', 'pirate', {'c': '#E5484D', 'patch': '#111418'}),
    ('wizard', 'Wizard', '#DB86EA', '#A3F03C', 'wizard', {'c': '#5B2BD9', 'star': '#FFD43B'}),
    ('cowboy', 'Cowboy', '#9FB36E', '#B9C2FF', 'cowboy', {'c': '#B5763A', 'band': '#2B1A0C'}),
    ('grad', 'Graduate', '#F2A04E', '#2F7BFF', 'grad', {'c': '#15171B', 'tassel': '#FFD43B'}),
    ('nerd', 'Nerd', '#D2F060', '#7A828F', 'nerd', {'c': '#111418', 'tape': '#FFFFFF'}),
]


def lab(h):
    """CIE Lab, for checking colours look different (not just have different hex values)."""
    c = [v / 255 for v in hexrgb(h)]
    c = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c]
    x = (0.4124 * c[0] + 0.3576 * c[1] + 0.1805 * c[2]) / 0.9505
    y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    z = (0.0193 * c[0] + 0.1192 * c[1] + 0.9505 * c[2]) / 1.089
    f = lambda t: t ** (1 / 3) if t > 0.008856 else 7.787 * t + 16 / 116  # noqa: E731
    return 116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))


def closest(colours):
    """The nearest pair of colours and how far apart they are."""
    return min((math.dist(lab(a[1]), lab(b[1])), a[0], b[0]) for i, a in enumerate(colours) for b in colours[i + 1:])


# No two llamas share a fur colour or a headphone colour
MIN_APART = 14
for what, col in (('fur', 2), ('headphones', 3)):
    d, a, b = closest([(v[0], v[col]) for v in VARIANTS])
    print(f'closest {what}: {a} / {b} ({d:.0f})')
    assert d >= MIN_APART, f'{a} and {b} have {what} colours too alike'

src = Image.open(SRC).convert('RGBA')
A = np.asarray(src).astype(float)
R, G, B, AL = A[..., 0], A[..., 1], A[..., 2], A[..., 3]
DARK = np.array([18, 22, 18], float)
CREAM = np.array([240, 234, 218], float)
TAN = np.array([216, 199, 170], float)
GREEN = np.array([34, 197, 94], float)
greenish = (G - np.maximum(R, B)) > 25
tanish = ~greenish & (R - B > 30) & (R > 150)


def recolor(fur, phones):
    fur = np.array(hexrgb(fur), float)
    phones = np.array(hexrgb(phones), float)
    tan = fur * 0.8 + np.array([10, 0, -10])  # snout: a deeper shade of the fur
    out = A.copy()
    px = A[..., :3]
    lum = lambda c: c[..., 0] * 0.299 + c[..., 1] * 0.587 + c[..., 2] * 0.114  # noqa: E731
    for mask, base, tgt in ((greenish, GREEN, phones), (tanish, TAN, tan), (~greenish & ~tanish, CREAM, fur)):
        # Shade by brightness, measured from the outline colour: a pixel as bright as the original colour becomes
        # the new colour, darker shading (and anti-aliased edges into the outline) slide toward the outline
        k = np.clip((lum(px) - lum(DARK)) / max(lum(base) - lum(DARK), 1), 0, 1.15)[..., None]
        mapped = DARK + (tgt - DARK) * k
        out[..., :3] = np.where(mask[..., None], np.clip(mapped, 0, 255), out[..., :3])
    return Image.fromarray(out.astype(np.uint8), 'RGBA').resize((512 * S, 512 * S), Image.LANCZOS)


# ---------- props (coordinates in the 512 px logo space) ----------
def P(*pts):
    return [(x * S, y * S) for x, y in pts]


def outline_poly(d, pts, fill):
    d.polygon(P(*pts), fill=fill, outline=INK, width=LW)


def sunglasses(d, c):
    for cx in (205, 307):
        d.rounded_rectangle(P((cx - 44, 218), (cx + 44, 262)), radius=18 * S, fill=hexrgb(c['c']), outline=INK, width=LW)
        d.line(P((cx - 26, 230), (cx - 10, 230)), fill=(255, 255, 255, 230), width=5 * S)  # glint
    d.line(P((249, 232), (263, 232)), fill=INK, width=LW)


def mustache(d, c):
    col = hexrgb(c['c'])
    for sgn in (-1, 1):
        pts = []
        for i in range(0, 25):
            t = i / 24
            x = 256 + sgn * (4 + 66 * t)
            y = 300 - 18 * math.sin(math.pi * t) + 12 * t * t
            pts.append((x, y))
        # curl up at the tip
        tip = pts[-1]
        pts += [(tip[0] + sgn * 12, tip[1] - 14), (tip[0] + sgn * 2, tip[1] - 22)]
        lower = [(256 + sgn * (4 + 62 * (1 - i / 24)), 316 - 2 * math.sin(math.pi * (1 - i / 24))) for i in range(25)]
        outline_poly(d, pts + lower, col)


def crown(d, c):
    col = hexrgb(c['c'])
    outline_poly(d, [(190, 168), (184, 78), (222, 118), (256, 62), (290, 118), (328, 78), (322, 168)], col)
    for cx, cy, r in ((256, 140, 12), (214, 146, 8), (298, 146, 8)):
        d.ellipse(P((cx - r, cy - r), (cx + r, cy + r)), fill=hexrgb(c['gem']), outline=INK, width=4 * S)


def beanie(d, c):
    col = hexrgb(c['c'])
    d.chord(P((160, 70), (352, 250)), 180, 360, fill=col, outline=INK, width=LW)
    d.rounded_rectangle(P((154, 146), (358, 176)), radius=10 * S, fill=tuple(int(v * 0.8) for v in col), outline=INK, width=LW)
    for x in range(176, 344, 16):  # ribbing
        d.line(P((x, 152), (x, 170)), fill=INK, width=3 * S)
    d.ellipse(P((238, 54), (274, 90)), fill=hexrgb(c['pom']), outline=INK, width=LW)


def bowtie(d, c):
    col = hexrgb(c['c'])
    outline_poly(d, [(256, 432), (180, 396), (180, 468)], col)
    outline_poly(d, [(256, 432), (332, 396), (332, 468)], col)
    d.rounded_rectangle(P((238, 412), (274, 452)), radius=8 * S, fill=col, outline=INK, width=LW)


def star(cx, cy, r):
    pts = []
    for i in range(10):
        a = -math.pi / 2 + i * math.pi / 5
        rr = r if i % 2 == 0 else r * 0.48
        pts.append((cx + rr * math.cos(a), cy + rr * math.sin(a)))
    return pts


def starglasses(d, c):
    for cx in (205, 307):
        outline_poly(d, star(cx, 242, 46), hexrgb(c['c']))
    d.line(P((246, 236), (266, 236)), fill=INK, width=LW)


def cap(d, c):
    col = hexrgb(c['c'])
    d.chord(P((168, 92), (344, 236)), 180, 360, fill=col, outline=INK, width=LW)
    # brim, pointing forward-left
    outline_poly(d, [(176, 160), (96, 168), (92, 182), (186, 178)], tuple(int(v * 0.82) for v in col))
    d.ellipse(P((248, 86), (264, 102)), fill=col, outline=INK, width=4 * S)  # button
    d.line(P((256, 100), (256, 162)), fill=INK, width=3 * S)


def tophat(d, c):
    col = hexrgb(c['c'])
    d.rounded_rectangle(P((178, 146), (334, 166)), radius=8 * S, fill=col, outline=(235, 235, 235, 255), width=5 * S)
    d.rectangle(P((206, 58), (306, 150)), fill=col, outline=(235, 235, 235, 255), width=5 * S)
    d.rectangle(P((208, 120), (304, 140)), fill=hexrgb(c['band']))


def partyhat(d, c):
    col = hexrgb(c['c'])
    base_l, base_r, tip = (204, 156), (308, 156), (256, 42)
    outline_poly(d, [base_l, tip, base_r], col)
    stripe = hexrgb(c['stripe'])
    for f in (0.3, 0.6):
        y = 156 - (156 - 42) * f
        half = 52 * (1 - f)
        d.line(P((256 - half + 4, y + 8), (256 + half - 4, y - 8)), fill=stripe, width=10 * S)
    d.ellipse(P((244, 28), (268, 52)), fill=stripe, outline=INK, width=4 * S)


def heart(cx, cy, r):
    pts = []
    for i in range(60):
        t = 2 * math.pi * i / 60
        x = 16 * math.sin(t) ** 3
        y = -(13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t))
        pts.append((cx + x * r / 16, cy + y * r / 16))
    return pts


def heartglasses(d, c):
    for cx in (205, 307):
        outline_poly(d, heart(cx, 240, 44), hexrgb(c['c']))
    d.line(P((248, 232), (264, 232)), fill=INK, width=LW)


def pirate(d, c):
    col = hexrgb(c['c'])
    # eye patch and its strap first, so the strap runs up under the bandana
    d.line(P((284, 222), (236, 160)), fill=INK, width=6 * S)
    d.line(P((332, 226), (346, 200)), fill=INK, width=6 * S)
    d.ellipse(P((275, 212), (339, 268)), fill=hexrgb(c['patch']), outline=INK, width=LW)
    d.chord(P((160, 76), (352, 256)), 180, 360, fill=col, outline=INK, width=LW)
    d.line(P((168, 148), (344, 148)), fill=(255, 255, 255, 255), width=8 * S)  # stripes
    d.line(P((186, 122), (326, 122)), fill=(255, 255, 255, 255), width=8 * S)
    # big knot and tails on the side
    outline_poly(d, [(348, 150), (420, 124), (412, 182)], col)
    outline_poly(d, [(346, 160), (404, 214), (356, 228)], col)
    d.ellipse(P((334, 140), (366, 172)), fill=col, outline=INK, width=LW)


def wizard(d, c):
    col = hexrgb(c['c'])
    star_col = hexrgb(c['star'])
    outline_poly(d, [(204, 154), (262, 24), (308, 154)], col)
    d.ellipse(P((160, 136), (352, 176)), fill=col, outline=INK, width=LW)
    for cx, cy, r in ((256, 108, 17), (232, 136, 10), (280, 134, 10), (262, 70, 10)):
        d.polygon(P(*star(cx, cy, r)), fill=star_col)


def cowboy(d, c):
    col = hexrgb(c['c'])
    d.rounded_rectangle(P((184, 44), (328, 168)), radius=34 * S, fill=col, outline=INK, width=LW)
    d.line(P((222, 56), (256, 78), (290, 56)), fill=INK, width=6 * S)  # the dent in the crown
    d.rectangle(P((188, 126), (324, 152)), fill=hexrgb(c['band']))
    # brim: wide and thick, curling up at both ends
    outline_poly(d, [(84, 112), (136, 150), (206, 166), (306, 166), (376, 150), (428, 112), (398, 186), (306, 208), (206, 208), (114, 186)], col)


def grad(d, c):
    col = hexrgb(c['c'])
    light = (235, 235, 235, 255)  # a pale edge, so the black cap doesn't sink into the dark disc
    d.rectangle(P((198, 118), (314, 166)), fill=col, outline=light, width=5 * S)
    d.polygon(P((256, 60), (380, 106), (256, 152), (132, 106)), fill=col, outline=light, width=5 * S)
    tassel = hexrgb(c['tassel'])
    d.line(P((256, 106), (352, 118), (352, 176)), fill=tassel, width=7 * S)
    d.ellipse(P((246, 96), (266, 116)), fill=tassel)
    d.rounded_rectangle(P((341, 174), (363, 208)), radius=4 * S, fill=tassel, outline=INK, width=3 * S)


def nerd(d, c):
    col = hexrgb(c['c'])
    # frames only: the closed eyes stay visible through them
    for cx in (205, 307):
        d.ellipse(P((cx - 44, 198), (cx + 44, 286)), outline=col, width=13 * S)
    d.line(P((249, 236), (263, 236)), fill=col, width=13 * S)
    d.rectangle(P((246, 226), (266, 246)), fill=hexrgb(c['tape']), outline=INK, width=3 * S)  # taped bridge


PROPS = {f.__name__: f for f in (sunglasses, mustache, crown, beanie, bowtie, starglasses, cap, tophat, partyhat, heartglasses, pirate, wizard, cowboy, grad, nerd)}


def make(v):
    vid, label, fur, phones, prop, pc = v
    im = recolor(fur, phones)
    if prop:
        PROPS[prop](ImageDraw.Draw(im), pc)
    # dark disc, faintly tinted with the headphone colour, llama inset so the headphones fit inside the circle
    size = 512 * S
    disc = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    tint = np.array(hexrgb(phones))
    bg = tuple(int(v) for v in (np.array([17, 19, 22]) * 0.82 + tint * 0.18)) + (255,)
    ImageDraw.Draw(disc).ellipse((0, 0, size - 1, size - 1), fill=bg)
    inner = im.resize((int(size * 0.94), int(size * 0.94)), Image.LANCZOS)
    off = (size - inner.width) // 2
    disc.alpha_composite(inner, (off, off + int(size * 0.04)))
    # keep everything inside the circle
    mask = Image.new('L', (size, size), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
    disc.putalpha(Image.fromarray(np.minimum(np.asarray(disc.getchannel('A')), np.asarray(mask))))
    return disc.resize((256, 256), Image.LANCZOS)


os.makedirs(OUT, exist_ok=True)
tiles = []
for v in VARIANTS:
    img = make(v)
    img.save(os.path.join(OUT, f'{v[0]}.png'), optimize=True)
    tiles.append(img)

print('wrote', len(tiles), 'avatars to', OUT)

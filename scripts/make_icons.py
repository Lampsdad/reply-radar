"""Generate Reply Radar's logo files from one geometry. Requires Pillow.

The mark is a radar scope in phosphor green: a dark disc with a bright rim, faint range rings, a
sweep fading behind its beam and one fresh blip, the reply opportunity it has just found.

Small sizes drop detail rather than shrink it: the 32 px icon and the inline marks keep one range
ring, the 16 px icon keeps only the rim, the sweep, the beam and the blip.

Writes:
  icons/icon{16,32,48,128}.png    extension icons
  assets/logo.svg                  the full-detail mark
  assets/mark.svg                  the small-size mark, for favicons and anything under 32 px
  assets/logo-512.png              the full-detail mark as a PNG
  assets/social-preview.png        1280x640 card for GitHub's social preview

The inline SVGs in the popup, the insights page and the on-page panel (src/content/ui.js) are the
marks this script prints last.

Usage: python3 scripts/make_icons.py
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "icons"
ASSETS = ROOT / "assets"
INTER = ROOT / "src" / "fonts" / "inter-latin.woff2"
WORDMARK = ROOT / "src" / "fonts" / "wordmark-mono.woff2"  # DejaVu Sans Mono Bold, capitals only

GROUND = "#050f07"  # the scope's glass
PHOSPHOR = "#74f56a"  # rim, rings, sweep and beam
BLIP = "#c8ffbe"  # the fresh blip, a step brighter than the phosphor
TEXT = "#ddf5da"
MUTED = "#9db89a"
SS = 8  # supersampling factor for the PNGs

# Geometry on a 24-unit grid. Angles are in degrees, clockwise from 3 o'clock (y points down).
C = (12.0, 12.0)
DISC = 11.6  # the glass
RIM = 10.4  # the bright rim's radius
BEAM = -35  # the beam points up and to the right
SWEEP = 100  # degrees the sweep trails behind the beam
REACH = RIM - 0.6  # beam and sweep length, inside the rim
FRESH = (-62, 6.3)  # the fresh blip: angle, distance from the centre
OLD = (150, 4.6)  # a fading blip from the last turn

# Detail per size. "full" for 48 px and up, "mid" for 22-32 px, "small" for 16 px.
LEVELS = {
    "full": dict(rim_w=1.2, rings=((6.8, 0.6, 0.25), (3.3, 0.6, 0.25)), cross=(0.5, 0.13), sweep=0.48,
                 beam_w=1.1, old=(0.9, 0.45), halo=(2.5, 0.25), blip=1.45),
    "mid": dict(rim_w=1.4, rings=((6.8, 0.7, 0.3),), cross=None, sweep=0.48,
                beam_w=1.3, old=None, halo=(2.6, 0.25), blip=1.7),
    "small": dict(rim_w=1.7, rings=(), cross=None, sweep=0.55,
                  beam_w=1.6, old=None, halo=None, blip=2.1),
}


def pt(r, deg, c=C):
    a = math.radians(deg)
    return (c[0] + r * math.cos(a), c[1] + r * math.sin(a))


def n(v):
    return f"{v:.2f}".rstrip("0").rstrip(".")


def sweep_slices(total, steps):
    """The sweep as `steps` wedges side by side, each darker towards the beam: (from, to, alpha)."""
    per = 1 - (1 - total) ** (1 / steps)
    width = SWEEP / steps
    return [(BEAM - SWEEP + i * width, BEAM - SWEEP + (i + 1) * width, 1 - (1 - per) ** (i + 1)) for i in range(steps)]


# ------------------------------------------------------------------ SVG --

def scope_svg(level, steps=24):
    """The mark's elements on the 24-unit grid. No ids, so it can be inlined any number of times."""
    L = LEVELS[level]
    cx, cy = C
    out = [f'<circle cx="{n(cx)}" cy="{n(cy)}" r="{n(DISC)}" fill="{GROUND}"/>']
    if L["cross"]:
        w, a = L["cross"]
        lo, hi = cy - RIM + 0.2, cy + RIM - 0.2
        out.append(f'<path d="M{n(cx)} {n(lo)}V{n(hi)}M{n(lo)} {n(cy)}H{n(hi)}" stroke="{PHOSPHOR}" stroke-opacity="{a}" stroke-width="{n(w)}"/>')
    for r, w, a in L["rings"]:
        out.append(f'<circle cx="{n(cx)}" cy="{n(cy)}" r="{n(r)}" fill="none" stroke="{PHOSPHOR}" stroke-opacity="{a}" stroke-width="{n(w)}"/>')
    for a0, a1, a in sweep_slices(L["sweep"], steps):
        p0, p1 = pt(REACH, a0), pt(REACH, a1)
        out.append(f'<path d="M{n(cx)} {n(cy)}L{n(p0[0])} {n(p0[1])}A{n(REACH)} {n(REACH)} 0 0 1 {n(p1[0])} {n(p1[1])}Z" '
                   f'fill="{PHOSPHOR}" fill-opacity="{n(a)}"/>')
    out.append(f'<circle cx="{n(cx)}" cy="{n(cy)}" r="{n(RIM)}" fill="none" stroke="{PHOSPHOR}" stroke-width="{n(L["rim_w"])}"/>')
    b = pt(REACH, BEAM)
    out.append(f'<path d="M{n(cx)} {n(cy)}L{n(b[0])} {n(b[1])}" stroke="{PHOSPHOR}" stroke-width="{n(L["beam_w"])}" stroke-linecap="round"/>')
    if L["old"]:
        r, a = L["old"]
        o = pt(OLD[1], OLD[0])
        out.append(f'<circle cx="{n(o[0])}" cy="{n(o[1])}" r="{n(r)}" fill="{PHOSPHOR}" fill-opacity="{a}"/>')
    f = pt(FRESH[1], FRESH[0])
    if L["halo"]:
        r, a = L["halo"]
        out.append(f'<circle cx="{n(f[0])}" cy="{n(f[1])}" r="{n(r)}" fill="{PHOSPHOR}" fill-opacity="{a}"/>')
    out.append(f'<circle cx="{n(f[0])}" cy="{n(f[1])}" r="{n(L["blip"])}" fill="{BLIP}"/>')
    return "".join(out)


def svg_file(level, size):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 24 24">\n'
            f'  <title>Reply Radar</title>\n  {scope_svg(level)}\n</svg>\n')


# ------------------------------------------------------------------ PNG --

def rgba(hex_colour, alpha=1.0):
    h = hex_colour.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) + (round(255 * alpha),)


def arc_points(c, r, a0, a1, steps=60):
    return [pt(r, a0 + (a1 - a0) * i / steps, c) for i in range(steps + 1)]


def draw_scope(img, box, level):
    """Draw the mark into `img`, scaled so its 24-unit grid fills the square `box` (x, y, size)."""
    x0, y0, size = box
    u = size / 24
    T = lambda p: (x0 + p[0] * u, y0 + p[1] * u)
    L = LEVELS[level]
    cx, cy = T(C)

    def layer():
        return Image.new("RGBA", img.size, (0, 0, 0, 0))

    def circle(d, centre, r, **kw):
        d.ellipse([centre[0] - r, centre[1] - r, centre[0] + r, centre[1] + r], **kw)

    d = ImageDraw.Draw(img)
    circle(d, (cx, cy), DISC * u, fill=rgba(GROUND))

    over = layer()
    d = ImageDraw.Draw(over)
    if L["cross"]:
        w, a = L["cross"]
        e = (RIM - 0.2) * u
        d.line([cx, cy - e, cx, cy + e], fill=rgba(PHOSPHOR, a), width=max(1, round(w * u)))
        d.line([cx - e, cy, cx + e, cy], fill=rgba(PHOSPHOR, a), width=max(1, round(w * u)))
    img.alpha_composite(over)
    for r, w, a in L["rings"]:
        over = layer()
        circle(ImageDraw.Draw(over), (cx, cy), r * u + w * u / 2, outline=rgba(PHOSPHOR, a), width=max(1, round(w * u)))
        img.alpha_composite(over)

    # The sweep: slices side by side on one layer, so none of them overlap.
    over = layer()
    d = ImageDraw.Draw(over)
    for a0, a1, a in sweep_slices(L["sweep"], 48):
        d.polygon([T(C)] + [T(p) for p in arc_points(C, REACH, a0, a1, 8)], fill=rgba(PHOSPHOR, a))
    img.alpha_composite(over)

    d = ImageDraw.Draw(img)
    w = L["rim_w"] * u
    circle(d, (cx, cy), RIM * u + w / 2, outline=rgba(PHOSPHOR), width=max(1, round(w)))
    bx, by = T(pt(REACH, BEAM))
    w = L["beam_w"] * u
    d.line([cx, cy, bx, by], fill=rgba(PHOSPHOR), width=max(1, round(w)))
    for p in ((cx, cy), (bx, by)):
        circle(d, p, w / 2, fill=rgba(PHOSPHOR))

    fx, fy = T(pt(FRESH[1], FRESH[0]))
    for spec, centre in ((L["old"], T(pt(OLD[1], OLD[0]))), (L["halo"], (fx, fy))):
        if spec:
            over = layer()
            circle(ImageDraw.Draw(over), centre, spec[0] * u, fill=rgba(PHOSPHOR, spec[1]))
            img.alpha_composite(over)
    circle(ImageDraw.Draw(img), (fx, fy), L["blip"] * u, fill=rgba(BLIP))


def level_for(size):
    return "full" if size >= 48 else "mid" if size >= 22 else "small"


def icon(size, margin=0):
    s, m = size * SS, margin * SS
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw_scope(img, (m, m, s - 2 * m), level_for(size))
    return img.resize((size, size), Image.LANCZOS)


def social_preview(path):
    W, H = 1280, 640
    s = 2
    img = Image.new("RGBA", (W * s, H * s), rgba(GROUND))
    # The scope's range rings carry on past its rim, faintly; they stay clear of the text.
    cx, cy = 340 * s, 320 * s
    rings = Image.new("RGBA", img.size, (0, 0, 0, 0))
    rd = ImageDraw.Draw(rings)
    for r, a in ((212, 0.16), (268, 0.1), (324, 0.06)):
        rr = r * s
        rd.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=rgba(PHOSPHOR, a), width=2 * s)
    img.alpha_composite(rings)
    size = 300 * s
    draw_scope(img, (cx - size / 2, cy - size / 2, size), "full")

    def inter(px, weight):
        f = ImageFont.truetype(str(INTER), px * s)
        f.set_variation_by_axes([weight])
        return f

    d = ImageDraw.Draw(img)
    x = 660 * s
    # The wordmark: monospaced capitals, tracked out.
    mono = ImageFont.truetype(str(WORDMARK), 60 * s)
    track = 0.14 * 60 * s
    tx = x
    for ch in "REPLY RADAR":
        d.text((tx, 220 * s), ch, font=mono, fill=rgba(TEXT))
        tx += mono.getlength(ch) + track
    d.text((x, 318 * s), "Find the X posts worth replying to,", font=inter(30, 400), fill=rgba(MUTED))
    d.text((x, 360 * s), "and learn what grows your reach.", font=inter(30, 400), fill=rgba(MUTED))
    d.text((x, 432 * s), "Local-only browser extension  ·  Chrome · Brave · Firefox", font=inter(21, 500), fill=rgba(PHOSPHOR))
    img.resize((W, H), Image.LANCZOS).convert("RGB").save(path, optimize=True)


def main() -> None:
    ICONS.mkdir(exist_ok=True)
    ASSETS.mkdir(exist_ok=True)
    # The 128 px icon is the stores' one. The Chrome Web Store asks for clear space around the art: 96 px for a
    # square, for which a 108 px disc is the match in area.
    for size, margin in ((16, 0), (32, 0), (48, 0), (128, 10)):
        icon(size, margin).save(ICONS / f"icon{size}.png", optimize=True)
        print("wrote", ICONS / f"icon{size}.png")
    (ASSETS / "logo.svg").write_text(svg_file("full", 512), encoding="utf-8")
    (ASSETS / "mark.svg").write_text(svg_file("small", 32), encoding="utf-8")
    icon(512).save(ASSETS / "logo-512.png", optimize=True)
    social_preview(ASSETS / "social-preview.png")
    for name in ("logo.svg", "mark.svg", "logo-512.png", "social-preview.png"):
        print("wrote", ASSETS / name)
    # Inline marks: fewer sweep slices keep the markup short, and nothing shows the difference at this size.
    print("\nINLINE-MID (22-28 px: the popup, the insights page)\n" + scope_svg("mid", steps=6))
    print("\nINLINE-SMALL (16-20 px: src/content/ui.js)\n" + scope_svg("small", steps=5))


if __name__ == "__main__":
    main()

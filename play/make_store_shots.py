#!/usr/bin/env python3
"""Makes the framed Google Play screenshots: play/raw/<name>.png (1080 x 2400 emulator captures) become
play/screenshots/<n>-<name>.png (1080 x 2160): a headline, and the screen in a phone frame on a dark glow.

usage: python play/make_store_shots.py   (Pillow; the font is the phone app's Inter)
"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
FONT = os.path.join(ROOT, 'phone', 'fonts', 'InterVariable.woff2')
W, H = 1080, 2160

# name, headline, line under it, glow colour, where the glow sits (x, y as a share of the canvas)
SHOTS = [
    ('send', 'Flick it to your PC', 'Photos, videos and files, sent with one tap', (255, 106, 26), (0.85, 0.30)),
    ('files', 'Every file, easy to find', 'Photos, videos, downloads and documents', (120, 96, 255), (0.15, 0.32)),
    ('connect', 'Connect in seconds', 'Hold Connect. No cable, no account', (255, 138, 40), (0.50, 0.55)),
    ('pair', 'Private by design', 'Encrypted between your own devices', (255, 72, 132), (0.85, 0.60)),
    ('more', 'More than file transfer', 'Clipboard, media remote and synced folders', (40, 190, 220), (0.15, 0.55)),
    ('settings', 'Works the way you do', 'Clipboard sync, auto-send and more', (70, 200, 120), (0.85, 0.35)),
]


def font(size, weight):
    f = ImageFont.truetype(FONT, size)
    f.set_variation_by_axes([32 if size >= 60 else 14, weight])   # (its axes: optical size, then weight)
    return f


def background(colour, at):
    # drawn small and scaled up: a soft glow needs no detail
    w, h = W // 8, H // 8
    img = Image.new('RGB', (w, h))
    px = img.load()
    cx, cy = at[0] * w, at[1] * h
    for y in range(h):
        for x in range(w):
            d = (((x - cx) / w) ** 2 * 1.5 + ((y - cy) / h) ** 2 * 2.6) ** 0.5
            t = max(0.0, 1.0 - d / 0.62) ** 2 * 0.42
            px[x, y] = tuple(int(8 + c * t) for c in colour)
    return img.resize((W, H), Image.BICUBIC).filter(ImageFilter.GaussianBlur(24))


def clean_status_bar(shot):
    # only the clock, Wi-Fi, signal and battery stay: other apps' notification icons are covered, each row with a
    # blend of the bar's own colours on either side of them (so a screen with a glow behind the bar keeps it)
    px = shot.load()
    x0, x1 = 128, 300
    for y in range(80):
        a, b = px[x0 - 1, y], px[x1, y]
        for x in range(x0, x1):
            t = (x - x0 + 1) / (x1 - x0 + 1)
            px[x, y] = tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))
    return shot


def framed(shot, height):
    s = shot.resize((round(shot.width * height / shot.height), height), Image.LANCZOS)
    r, edge = 74, 12
    mask = Image.new('L', s.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, s.width - 1, s.height - 1), r, fill=255)
    body = Image.new('RGBA', (s.width + 2 * edge, s.height + 2 * edge), (0, 0, 0, 0))
    d = ImageDraw.Draw(body)
    d.rounded_rectangle((0, 0, body.width - 1, body.height - 1), r + edge, fill=(22, 22, 26, 255), outline=(74, 74, 82, 255), width=3)
    body.paste(s, (edge, edge), mask)
    return body


def make(n, name, head, sub, colour, at):
    src = os.path.join(HERE, 'raw', name + '.png')
    shot = clean_status_bar(Image.open(src).convert('RGB'))
    img = background(colour, at).convert('RGBA')
    d = ImageDraw.Draw(img)
    hf = font(86, 760)
    while d.textlength(head, font=hf) > W - 110:
        hf = font(hf.size - 2, 760)
    d.text((W / 2, 150), head, font=hf, fill=(255, 255, 255), anchor='mm')
    d.text((W / 2, 262), sub, font=font(42, 480), fill=(178, 178, 188), anchor='mm')
    phone = framed(shot, 1690)
    x, y = (W - phone.width) // 2, 372
    shadow = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle((x + 6, y + 26, x + phone.width - 6, y + phone.height + 26), 86, fill=(0, 0, 0, 150))
    img = Image.alpha_composite(img, shadow.filter(ImageFilter.GaussianBlur(34)))
    img.paste(phone, (x, y), phone)
    out = os.path.join(HERE, 'screenshots', '%d-%s.png' % (n, name))
    img.convert('RGB').save(out)
    return out


if __name__ == '__main__':
    os.makedirs(os.path.join(HERE, 'screenshots'), exist_ok=True)
    for i, s in enumerate(SHOTS, 1):
        print(make(i, *s))

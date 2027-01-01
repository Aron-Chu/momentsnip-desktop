"""Original Tiltup eclipse landscape. Requires NumPy, Pillow and FFmpeg with libx264."""
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).parent
rng = np.random.default_rng(1872)
W, H = 2048, 1080
X, Y = 1260, 413


def rgb(a):
    return np.clip(a, 0, 255).astype('uint8')


def field(w, h):
    src = Image.fromarray(rng.standard_normal((h, w)).astype('f'))
    return np.asarray(src.resize((W, H), Image.Resampling.BICUBIC))


def landscape():
    y, x = np.ogrid[:H, :W]
    stops = [0, 275, 515, 670, 755, H]
    colors = [[6, 9, 31], [34, 39, 87], [118, 89, 155], [254, 145, 117],
              [255, 199, 140], [151, 99, 149]]
    sky = np.stack([np.interp(y, stops, chan) for chan in zip(*colors)], axis=2)
    clouds = sum(field(5 * 2**i, 32 * 2**i) * .62**i for i in range(6))
    sky = sky + (np.maximum(clouds - .65, 0) * np.exp(-((y-555)/200)**2))[..., None] * [28, 17, 6]
    haze = np.exp(-((x - X) / 491)**2 - ((y-486) / 364)**2)
    sky += haze[..., None] * [69, 39, 18]
    sky += rng.normal(0, 1.45, (H, W, 1))
    img = Image.fromarray(rgb(sky))
    draw = ImageDraw.Draw(img, 'RGBA')
    for _ in range(3100):
        xx, yy = rng.integers(W), rng.integers(540)
        r = rng.random()**9 * 1.65
        bright = int(rng.uniform(43, 230) * (1 - yy/570)**.6)
        draw.ellipse((xx-r, yy-r, xx+r, yy+r), fill=(224, 238, 255, bright))
        if r > 1.5:
            for a, b in [(0, 6), (4, 0)]:
                draw.line((xx-a, yy-b, xx+a, yy+b), fill=(232, 228, 254, bright//2))
    return img


def mountains():
    layers = []
    for k, (top, base) in enumerate([
        ((137, 80, 132), (251, 153, 132)), ((91, 62, 123), (209, 119, 141)),
        ((52, 42, 93), (141, 95, 150)), ((26, 26, 64), (105, 73, 118)),
        ((15, 18, 47), (59, 48, 87)), ((7, 10, 27), (13, 15, 36)),
    ]):
        x = np.arange(W)
        ridge = 668 + 77*k - (np.abs(x-X) / 970)**1.28 * (80 + 35*k)
        for i in range(9):
            u = np.linspace(0, W, 8 * 2**i)
            ridge += np.interp(x, u, rng.uniform(-1, 1, len(u))) * (89 * .55**i)
        yy = np.arange(H)[:, None]
        blend = np.clip((yy - 580 - 72*k) / 235, 0, 1)
        pixels = np.empty((H, W, 4), dtype='uint8')
        pixels[:, :, :3] = rgb(top + blend[..., None] * (np.array(base) - top))
        pixels[:, :, 3] = rgb((yy - ridge) * 255)
        layer = Image.fromarray(pixels)
        if k >= 3:
            draw = ImageDraw.Draw(layer)
            for xx in rng.integers(0, W, [1600, 660, 217][k-3]):
                base_y = ridge[xx] + 4
                h = rng.uniform(.28, 1.1) * [24, 65, 183][k-3]
                shade = tuple(pixels[int(min(H-1, base_y)), xx, :3])
                for j in range(13):
                    t = j/13
                    y = base_y - h*(1-t)
                    r = h*(.028 + t * .117)
                    draw.polygon([(xx, y-.16*h), (xx-r*rng.uniform(.6, 1.3), y),
                                  (xx, y-.05*h), (xx+r*rng.uniform(.6, 1.3), y)], shade)
                draw.line((xx, base_y, xx, base_y-h), shade, max(1, int(h/45)))
        layers.append(layer)
    return layers


def optics(size, radius, center):
    y, x = np.ogrid[:size[1], :size[0]]
    x, y = (x.astype('f') - center[0])/radius, (y.astype('f') - center[1])/radius
    r, a = np.hypot(x, y), np.arctan2(y, x)
    rays = sum(np.sin(n*a + r*.72 + n) * .77**i for i, n in enumerate([9, 16, 27, 48, 94, 207, 353]))
    glow = np.exp(-np.abs(r-1)*2.4) * (1 + .15*rays)
    halo = np.exp(-np.abs(r-1)*11) + 1.7*np.exp(-np.abs(r-1)*60)
    corona = (glow + halo)[..., None] * np.array([137, 88, 36], dtype='f')
    sun = np.clip((1-r)*radius + .5, 0, 1)
    corona += sun[..., None] * np.array([264, 237, 162], dtype='f')
    moon = (np.exp(-np.abs(r-1)*4)*.55 + .18)[..., None]*np.array([27, 20, 57], dtype='f')

    def paint(img, t):
        d = (.663 - t*.142)
        mask = np.clip((np.hypot(x + d, y - d*.36) - .986) * radius + .5, 0, 1)
        flare = math.exp(-((t - 4.52)/.54)**2)
        px, py = np.abs(x-.939), np.abs(y+.341)
        spark = np.exp(-np.hypot(px, py)*6)*2.2 + np.exp(-py*100 - px*1.6)
        light = corona*(.83 + .25*flare) + (spark * flare)[..., None]*np.array([246, 187, 123], dtype='f')
        raw = (np.asarray(img) + light) * mask[..., None] + moon*(1-mask[..., None])
        return Image.fromarray(rgb(raw))
    return paint


sky, ridges = landscape(), mountains()
wide = optics((920, 814), 143, (460, 407))
scope = optics((361, 272), 110, (180, 136))
lens = Image.new('RGB', (361, 272), (9, 9, 26))


def frame(t, backdrop=False):
    img = sky.copy()
    if not backdrop:
        img.paste(wide(sky.crop((X-460, Y-407, X+460, Y+407)), t), (X-460, Y-407))
    for i, layer in enumerate(ridges):
        img.paste(layer, (-round(t * .36 * (i+1)**2), 0), layer)
    img = img.crop((0, 0, 1920, H))
    if backdrop:
        return img
    cam = scope(lens, t)
    draw = ImageDraw.Draw(cam, 'RGBA')
    for j in range(32):
        angle = j * math.pi/16
        start = 126 if j%4 else 121
        draw.line([(180 + r*math.cos(angle), 136 + r*math.sin(angle)) for r in (start, 130)],
                  (255, 244, 222, 172), 1 if j%4 else 2)
    img.paste(cam, (112, 737))
    return img


if __name__ == '__main__':
    if '--preview' in sys.argv:
        frame(4.5).resize((960, 540)).save('preview.png')
    elif '--backdrop' not in sys.argv:
        with subprocess.Popen(['ffmpeg', '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                               '-s', '1920x1080', '-r', '30', '-i', '-', '-an', '-c:v', 'libx264',
                               '-threads', '4', '-preset', 'veryfast', '-crf', '16', '-g', '30',
                               '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(ROOT/'rally.mp4')],
                              stdin=subprocess.PIPE) as enc:
            for i in range(240):
                enc.stdin.write(frame(i/30).tobytes())
            enc.stdin.close()
            if enc.wait():
                raise RuntimeError('Video encode failed')
    if '--preview' not in sys.argv:
        scene = frame(4.5, backdrop=True)
        scene.save(ROOT/'rally.jpg', quality=91)
        scene.resize((1280, 720), Image.Resampling.LANCZOS).save(ROOT/'scene-1280.webp', quality=88)

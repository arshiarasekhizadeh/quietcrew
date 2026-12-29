"""Draws recorded frames as a GIF, or as a video when the destination ends in .mp4.

Usage: python3 scripts/render-demo.py frames.json docs/demo.gif
"""
import json
import subprocess
import sys
import tempfile
from collections import Counter
from functools import cache
from pathlib import Path
from PIL import Image, ImageColor, ImageDraw, ImageFont

source, destination = sys.argv[1:3]
frames = json.loads(Path(source).read_text())
if not frames:
    raise SystemExit('No frames to render')

size, cell, line, margin = 20, 12, 26, 14
bold, italic, underline = 1, 4, 8


def font(pattern):
    path = subprocess.run(['fc-match', '-f', '%{file}', pattern], capture_output=True, text=True, check=True).stdout
    return ImageFont.truetype(path, size)


regular = font('JetBrainsMono Nerd Font Mono:style=Regular')
styles = {bold: font('JetBrainsMono Nerd Font Mono:style=Bold'), italic: font('JetBrainsMono Nerd Font Mono:style=Italic')}
symbols = font('Noto Sans Symbols2')
missing = bytes(regular.getmask('\U0010ffff'))


@cache
def face_for(character, face):
    return symbols if bytes(face.getmask(character)) == missing else face


def draw_frame(frame):
    columns = max(sum(span['width'] for span in row) for row in frame['lines'])
    background = frame['lines'][0][0]['bg']
    image = Image.new('RGB', (columns * cell + margin * 2, len(frame['lines']) * line + margin * 2), background)
    draw = ImageDraw.Draw(image)
    for row, spans in enumerate(frame['lines']):
        x, y = margin, margin + row * line
        for span in spans:
            end = x + span['width'] * cell
            draw.rectangle((x, y, end - 1, y + line - 1), fill=span['bg'])
            face = next((styles[flag] for flag in styles if span['attributes'] & flag), regular)
            for character in span['text']:
                if character != ' ':
                    draw.text((x, y + 20), character, font=face_for(character, face), fill=span['fg'], anchor='ls')
                x += cell
            if span['attributes'] & underline:
                draw.line((end - span['width'] * cell, y + 23, end - 1, y + 23), fill=span['fg'])
            x = end
    return image


images = [draw_frame(frame) for frame in frames]
durations = [frame['duration'] for frame in frames]
Path(destination).parent.mkdir(parents=True, exist_ok=True)
if destination.endswith('.mp4'):
    with tempfile.TemporaryDirectory(prefix='quietcrew-video-') as folder:
        listing = []
        for index, (image, duration) in enumerate(zip(images, durations)):
            image.save(f'{folder}/{index}.png')
            listing.append(f"file '{folder}/{index}.png'\nduration {duration / 1000}")
        Path(folder, 'list.txt').write_text('\n'.join(listing + [f"file '{folder}/{index}.png'"]))
        subprocess.run([
            'ffmpeg', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', f'{folder}/list.txt',
            '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-r', '30', destination,
        ], check=True)
else:
    # The palette holds the exact theme colours and the blends at letter edges, so nothing shifts between frames.
    pairs = Counter((span['fg'], span['bg']) for frame in frames for row in frame['lines'] for span in row if span['text'].strip())
    colours = dict.fromkeys(ImageColor.getrgb(span['bg']) for frame in frames for row in frame['lines'] for span in row)
    for step in (4, 2, 1, 3):
        for (front, back), _ in pairs.most_common():
            blend = zip(ImageColor.getrgb(front), ImageColor.getrgb(back))
            colours.setdefault(tuple((f * step + b * (4 - step)) // 4 for f, b in blend))
    chosen = list(colours)[:256]
    palette = Image.new('P', (1, 1))
    palette.putpalette([value for colour in chosen + [chosen[0]] * (256 - len(chosen)) for value in colour])
    reduced = [image.quantize(palette=palette, dither=Image.Dither.NONE) for image in images]
    reduced[0].save(destination, save_all=True, append_images=reduced[1:], duration=durations, loop=0, optimize=False)

print(f'Wrote {destination}: {len(images)} frames, {sum(durations) / 1000:.1f}s, {images[0].width}x{images[0].height}, {Path(destination).stat().st_size / 1e6:.2f} MB')

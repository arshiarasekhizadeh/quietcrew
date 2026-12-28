import json
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

source, destination = sys.argv[1:3]
frames = json.loads(Path(source).read_text())
font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', 20)
images = []
for entry in frames:
    image = Image.new('RGB', (1480, 940), '#111311')
    draw = ImageDraw.Draw(image)
    y = 24
    for line in entry['frame'].splitlines():
        stripped = line.strip()
        color = '#E6E1D8'
        if any(key in stripped for key in ['quietcrew', 'Double jump with landing dust', 'enter approve', 'lead  ●', '● lead', 'Models', 'Usage limits']):
            color = '#A8C5A0'
        elif any(key in stripped for key in ['TEAM', 'fake/', 'resets', 'running', 'idle', 'ctrl+', '╹', 'lead · claude', 'after', 'missing', 'What should', 'preset', 'not reported']):
            color = '#969C92'
        draw.text((24, y), line.rstrip(), font=font, fill=color)
        y += 25
    images.append(image.convert('P', palette=Image.Palette.ADAPTIVE, colors=128))
images[0].save(
    destination,
    save_all=True,
    append_images=images[1:],
    duration=[entry['duration'] for entry in frames],
    loop=0,
    optimize=True,
)
print(f'Wrote {destination} ({len(images)} frames)')

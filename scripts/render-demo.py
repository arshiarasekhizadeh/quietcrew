import json
import math
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

source, destination = sys.argv[1:3]
frames = json.loads(Path(source).read_text())
if not frames:
    raise SystemExit("No frames to render")

fps = 12
width, height = 1600, 1000
font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', 21)
temporary = Path(tempfile.mkdtemp(prefix='quietcrew-video-', dir='/tmp/opencode'))
index = 0
try:
    for entry in frames:
        repetitions = max(1, math.ceil(entry['duration'] * fps / 1000))
        for _ in range(repetitions):
            image = Image.new('RGB', (width, height), '#111311')
            draw = ImageDraw.Draw(image)
            y = 24
            for line in entry['frame'].splitlines():
                stripped = line.strip()
                color = '#E6E1D8'
                if any(key in stripped for key in [
                    'quietcrew', 'Double jump with landing dust', 'enter approve',
                    'lead  ●', '● lead', 'Models', 'Usage limits', 'Agents',
                    'Double jump  gameplay', 'AUTO',
                ]):
                    color = '#A8C5A0'
                elif any(key in stripped for key in [
                    'TEAM', 'fake/', 'resets', 'running', 'idle', 'ctrl+', '╹',
                    'lead · claude', 'after', 'missing', 'What should', 'preset',
                    'not reported', 'MCP', 'TOOLS', 'No task', 'No output',
                ]):
                    color = '#969C92'
                draw.text((24, y), line.rstrip(), font=font, fill=color)
                y += 27
            image.save(temporary / f'{index:05d}.png', optimize=True)
            index += 1

    Path(destination).parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([
        'ffmpeg', '-y', '-loglevel', 'error',
        '-framerate', str(fps), '-i', str(temporary / '%05d.png'),
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
        '-metadata', 'title=Quietcrew demo',
        '-r', '30', destination,
    ], check=True)
finally:
    shutil.rmtree(temporary, ignore_errors=True)

seconds = index / fps
print(f'Wrote {destination} ({index} frames, {seconds:.1f}s, {width}x{height})')

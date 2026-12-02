"""Renders the Devpost cover and the "one gate, four payers" diagram (1500 x 1000, 3:2) from their HTML with Edge headless.

Run from the repo root:  python -I -X utf8 media/render.py
"""
import os
import subprocess
import tempfile

MEDIA = os.path.dirname(os.path.abspath(__file__))
EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
SHOTS = [('cover.html', 'cover.png'), ('diagram.html', 'diagram.png')]


def main():
    for html, png in SHOTS:
        profile = tempfile.mkdtemp(prefix='edge-media-')  # never the user's own Edge profile
        out = os.path.join(MEDIA, png)
        subprocess.run([EDGE, '--headless=new', '--disable-gpu', '--hide-scrollbars', f'--user-data-dir={profile}',
                        '--force-device-scale-factor=1', '--window-size=1500,1000', f'--screenshot={out}',
                        'file:///' + os.path.join(MEDIA, html).replace('\\', '/')],
                       check=True, capture_output=True, timeout=120)
        print(png, os.path.getsize(out), 'bytes')


if __name__ == '__main__':
    main()

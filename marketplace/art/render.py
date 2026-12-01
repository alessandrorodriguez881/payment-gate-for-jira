"""Renders the Marketplace logo (144 x 144) and banner (1120 x 548) from their HTML with Edge headless.

Run from the repo root:  python -I -X utf8 marketplace/art/render.py
Pillow lives in the user's site-packages, which -I hides, so its folder is added by hand.
"""
import glob
import os
import subprocess
import sys
import tempfile

sys.path += glob.glob(os.path.expandvars(r'%LOCALAPPDATA%\Packages\PythonSoftwareFoundation.Python.3.*\LocalCache\local-packages\Python3*\site-packages'))
from PIL import Image  # noqa: E402

ART = os.path.dirname(os.path.abspath(__file__))
EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'


def shoot(html, out, width, height, scale):
    profile = tempfile.mkdtemp(prefix='edge-art-')  # never the user's own Edge profile
    subprocess.run([EDGE, '--headless=new', '--disable-gpu', '--hide-scrollbars', f'--user-data-dir={profile}',
                    f'--force-device-scale-factor={scale}', f'--window-size={width},{height}',
                    f'--screenshot={out}', 'file:///' + os.path.join(ART, html).replace('\\', '/')],
                   check=True, capture_output=True, timeout=120)


def main():
    big = os.path.join(tempfile.gettempdir(), 'payment-gate-logo-4x.png')
    shoot('logo.html', big, 144, 144, 4)
    Image.open(big).convert('RGB').resize((144, 144), Image.LANCZOS).save(os.path.join(ART, 'logo.png'))
    shoot('banner.html', os.path.join(ART, 'banner.png'), 1120, 548, 1)
    for name in ('logo.png', 'banner.png'):
        with Image.open(os.path.join(ART, name)) as im:
            print(name, im.size, im.mode)


if __name__ == '__main__':
    main()

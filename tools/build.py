"""Build the GitHub Pages site and its versioned offline pack in a new directory."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_FILES = (
    'index.html', 'style.css', 'app.js', 'game.js', 'storage.js', 'offline.js',
    'manifest.webmanifest', 'sw.js',
)


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def build(destination):
    destination.mkdir(parents=True)
    for name in APP_FILES:
        shutil.copy2(ROOT / name, destination / name)
    for name in ('data', 'assets', 'licenses'):
        shutil.copytree(ROOT / name, destination / name)

    files = []
    for path in sorted(destination.rglob('*')):
        if not path.is_file() or path.name == 'sw.js':
            continue
        content = path.read_bytes()
        files.append({
            'path': path.relative_to(destination).as_posix(),
            'size': len(content),
            'hash': hashlib.sha256(content).hexdigest(),
        })
    version = hashlib.sha256(compact(files).encode()).hexdigest()
    (destination / 'pack.json').write_text(
        compact({'schemaVersion': 1, 'version': version, 'files': files}) + '\n',
        encoding='utf-8',
    )
    print(f'Pack {version[:12]}: {len(files)} files, {sum(item["size"] for item in files):,} bytes')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path, help='an output directory that does not already exist')
    build(parser.parse_args().destination)

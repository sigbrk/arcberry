"""Package the dependency-free Firefox preview with manifest at the ZIP root."""
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile
import argparse
import json

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('output', type=Path)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
preview = root / 'preview'
manifest = json.loads((preview / 'manifest.json').read_text())
for file in (root / 'src' / 'workspace').iterdir():
    if file.is_file():
        assert (preview / 'workspace' / file.name).read_bytes() == file.read_bytes(), f'{file.name} differs from fork source'
output = args.output.resolve()
if output.is_relative_to(preview):
    parser.error('Output must be outside preview/')
with ZipFile(output, 'w', ZIP_DEFLATED) as archive:
    for file in sorted(preview.rglob('*')):
        if file.is_file() and not any(p.startswith('.') for p in file.relative_to(preview).parts):
            archive.write(file, file.relative_to(preview))
with ZipFile(output) as archive:
    assert archive.testzip() is None
    assert 'manifest.json' in archive.namelist()
    assert json.loads(archive.read('manifest.json')) == manifest
    assert not any('.git' in Path(name).parts for name in archive.namelist())
    for file in (manifest['background']['page'], manifest['sidebar_action']['default_panel'],
                 manifest['sidebar_action']['default_icon'], manifest['browser_action']['default_icon'],
                 *([manifest['browser_action']['default_popup']] if 'default_popup' in manifest['browser_action'] else []),
                 manifest['options_ui']['page'], *manifest['icons'].values()):
        assert file in archive.namelist(), f'Missing {file}'
print(output)

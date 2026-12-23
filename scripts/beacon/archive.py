"""Read a pinned GitHub tarball as data. Never check out hooks, links or credential files."""
from pathlib import Path, PurePosixPath
import tarfile
import re
import shutil

IGNORE = {'.git', 'node_modules', '.venv', 'venv', '__pycache__', '.next', '.turbo', 'coverage', '.cache', '.yarn', '.pnpm-store', '.terraform'}
CREDENTIAL = re.compile(r'(^\.env|\.pem$|\.key$|\.p12$|\.pfx$|^id_(rsa|dsa|ed25519)|^\.npmrc|^\.netrc|^credentials\.|^secrets?\.|service.account.*json$)', re.I)
BINARY = re.compile(r'\.(png|jpg|jpeg|webp|gif|ico|mov|mp[34]|webm|pdf|woff2?|ttf|tgz|gz|zip|jar|exe|sqlite|db|wav|bin|a|so|dylib|lock)$', re.I)

def unpack(stream, root: Path):
    size = skipped = 0
    with tarfile.open(fileobj=stream, mode='r|gz') as tar:
        for item in tar:
            if item.isdir():
                continue
            path = PurePosixPath(item.name)
            if (not item.isreg() or path.is_absolute() or len(path.parts)<2 or '..' in path.parts
                    or any(p in IGNORE for p in path.parts) or CREDENTIAL.search(path.name)
                    or BINARY.search(path.name) or item.size>4*1024*1024):
                skipped += 1
                continue
            size += item.size
            if size > 512*1024*1024:
                raise ValueError('Archive exceeds workspace extraction limit')
            dest = root.joinpath(*path.parts[1:])
            dest.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(item) as src, dest.open('xb') as dst:
                shutil.copyfileobj(src,dst)
    return skipped

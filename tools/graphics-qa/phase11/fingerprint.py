"""Fingerprint a served public directory, including shipped binary assets."""
import hashlib
import json
import sys
from pathlib import Path

public = Path(sys.argv[1]).resolve()
files = sorted(p for p in public.rglob("*") if p.is_file() and p.name != ".DS_Store")
manifest = hashlib.sha256()
for file in files:
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    manifest.update(f"{file.relative_to(public).as_posix()}\0{digest}\n".encode())
print(json.dumps({
    "files": len(files),
    "manifestSHA256": manifest.hexdigest(),
    "appSHA256": hashlib.sha256((public / "app.js").read_bytes()).hexdigest(),
}, indent=2))

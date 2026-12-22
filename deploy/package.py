"""Bundle only public application inputs. No Git history, local state or credentials."""
import base64, gzip, io, tarfile, hashlib
from pathlib import Path
root = Path(__file__).resolve().parents[1]
out = root / 'dist'
out.mkdir(exist_ok=True)
files=['deploy.sh']
for folder, scripts in [('service','server.js study.js files.js'),('oauth-gateway','index.js accounts.js storage.js learning.js save.js submission.js direct.js')]:
    for name in ['Dockerfile','.dockerignore','package.json','package-lock.json',*scripts.split()]:
        files.append(folder+'/'+name)
buf=io.BytesIO()
with tarfile.open(fileobj=buf,mode='w') as tar:
    for name in files:
        data=(root/name).read_bytes().replace(b'\r\n',b'\n')
        entry=tarfile.TarInfo(name)
        entry.size=len(data)
        entry.mode=0o644
        tar.addfile(entry,io.BytesIO(data))
payload=gzip.compress(buf.getvalue(),mtime=0)
wrapper=b"""#!/usr/bin/env bash
set -euo pipefail
umask 077
bundle=$(mktemp -d)
trap 'rm -rf -- "$bundle"' EXIT
base64 -d >"$bundle/source.tgz" <<'MOODLE_PAYLOAD'
"""+base64.encodebytes(payload)+b"""MOODLE_PAYLOAD
tar -xzf "$bundle/source.tgz" -C "$bundle"
bash "$bundle/deploy.sh" "$@"
"""
(out/'MoodleDeploy.sh').write_bytes(wrapper)
print("Files",len(files),"SHA256",hashlib.sha256(wrapper).hexdigest())

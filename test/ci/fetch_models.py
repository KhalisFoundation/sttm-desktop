"""The speech models, out of the latest experimental installer that anybody can download: what is
measured is what ships, and no login is needed. Reads only those files from the zip, not all 800 MB.

  python3 test/ci/fetch_models.py      (Python 3 alone, no packages)

test/ci/models.txt says which files, by SHA-256. A pull request that ships another model cannot be
measured before a release holds that model.
"""
import hashlib
import io
import os
import re
import sys
import urllib.request
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
RELEASES = "https://sttm-releases.s3.us-west-2.amazonaws.com/mac-arm64/"
INSIDE = "Contents/Resources/voice-follow/"


def ask(url, **headers):
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60)


class RemoteFile(io.RawIOBase):
    def __init__(self, url):
        self.url, self.at = url, 0
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=60) as r:
            self.size = int(r.headers["Content-Length"])

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.at

    def seek(self, to, whence=0):
        self.at = to + (0, self.at, self.size)[whence]
        return self.at

    def readinto(self, into):
        end = min(self.at + len(into), self.size)
        if end <= self.at:
            return 0
        with ask(self.url, Range=f"bytes={self.at}-{end - 1}") as r:
            data = r.read()
        into[: len(data)] = data
        self.at += len(data)
        return len(data)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for part in iter(lambda: f.read(1 << 20), b""):
            h.update(part)
    return h.hexdigest()


def main():
    with open(os.path.join(ROOT, "test/ci/models.txt")) as f:
        want = [line.split() for line in f if line.strip()]
    with open(os.path.join(ROOT, ".github/workflows/build-windows.yml")) as f:
        shipped = f.read()
    folder = os.path.join(ROOT, "build-resources", "voice-follow")
    missing = []
    for sha, name in want:
        if sha not in shipped:
            sys.exit(f"::error::{name}: build-windows.yml ships another model. Update test/ci/models.txt.")
        path = os.path.join(folder, name)
        if not (os.path.exists(path) and sha256(path) == sha):
            missing.append((sha, name, path))
    if not missing:
        print("speech models: already here")
        return
    listing = ask(RELEASES + "experimental-mac.yml").read().decode()
    name = re.search(r"SikhiToTheMax\S*\.zip", listing).group(0)
    print("speech models: from", name)
    with zipfile.ZipFile(io.BufferedReader(RemoteFile(RELEASES + name), 8 << 20)) as z:
        entries = {n.split(INSIDE)[1]: n for n in z.namelist() if INSIDE in n}
        for sha, file, path in missing:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with z.open(entries[file]) as src, open(path, "wb") as out:
                for part in iter(lambda: src.read(1 << 20), b""):
                    out.write(part)
            if sha256(path) != sha:
                os.remove(path)
                sys.exit(f"::error::{file}: the latest release holds another model than test/ci/models.txt.")


main()

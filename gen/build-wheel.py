#!/usr/bin/env python3
"""Build the Python client's wheel with the standard library only (2026-11-30, microworker-b7 · helper A).

The box has no `build`/`hatchling` and nothing is installed from the internet to package it: a pure-Python wheel is a zip
of the package plus its .dist-info (METADATA, WHEEL, RECORD). PyPI (`python3 -m build`, the owner's publish) builds the
same files from pyproject.toml; this one is for the download on https://microworker.app/api-docs/sdk/.

    python3 gen/build-wheel.py <out dir>        (from sdk/)
"""
import base64
import hashlib
import os
import re
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
PY = os.path.join(HERE, "..", "python")
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "dist")
toml = open(os.path.join(PY, "pyproject.toml"), encoding="utf-8").read()
version = re.search(r'^version = "([^"]+)"', toml, re.M).group(1)
summary = re.search(r'^description = "([^"]+)"', toml, re.M).group(1)
python = re.search(r'^requires-python = "([^"]+)"', toml, re.M).group(1)
classifiers = re.findall(r'^\s+"([^"]+ :: [^"]+)",?$', toml, re.M)
readme = open(os.path.join(PY, "README.md"), encoding="utf-8").read()
dist = f"microworker-{version}.dist-info"
meta = "\n".join([
    "Metadata-Version: 2.1",
    "Name: microworker",
    f"Version: {version}",
    f"Summary: {summary}",
    "Author-email: Microworker.app <contact@microworker.app>",
    "License: MIT",
    "Project-URL: Homepage, https://microworker.app/developers/",
    "Project-URL: Documentation, https://microworker.app/api-docs/",
    *[f"Classifier: {c}" for c in classifiers],
    f"Requires-Python: {python}",
    "Description-Content-Type: text/markdown",
    "",
    readme,
])
wheel = "Wheel-Version: 1.0\nGenerator: microworker-build-wheel\nRoot-Is-Purelib: true\nTag: py3-none-any\n"


def digest(data):
    return "sha256=" + base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode()


files = []
pkg = os.path.join(PY, "src", "microworker")
for name in sorted(os.listdir(pkg)):
    if name.endswith(".py") or name == "py.typed":
        files.append((f"microworker/{name}", open(os.path.join(pkg, name), "rb").read()))
files.append((f"{dist}/METADATA", meta.encode("utf-8")))
files.append((f"{dist}/WHEEL", wheel.encode()))
files.append((f"{dist}/licenses/LICENSE", open(os.path.join(PY, "LICENSE"), "rb").read()))
record = "".join(f"{path},{digest(data)},{len(data)}\n" for path, data in files) + f"{dist}/RECORD,,\n"
os.makedirs(OUT, exist_ok=True)
target = os.path.join(OUT, f"microworker-{version}-py3-none-any.whl")
with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
    for path, data in files:
        info = zipfile.ZipInfo(path, date_time=(2026, 11, 30, 0, 0, 0))
        info.external_attr = 0o644 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, data)
    z.writestr(zipfile.ZipInfo(f"{dist}/RECORD", date_time=(2026, 11, 30, 0, 0, 0)), record)
print(target)

#!/usr/bin/env python3
"""Add Sparkle-generated, signed incremental updates to the current appcast.

Uses the last two local release ZIPs; a clean release machine without baselines
keeps the full DMG fallback. --list emits the exact Pages paths the feed needs.
"""
import copy
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from urllib.parse import unquote, urlparse
import xml.etree.ElementTree as ET

S = "{http://www.andymatuschak.org/xml-namespaces/sparkle}"
PREFIX = "https://sibhimanyu.github.io/squeak/download/"
ET.register_namespace("sparkle", S[1:-1])


def delta_name(enclosure):
    url = enclosure.get("url", "")
    name = unquote(urlparse(url).path.rsplit("/", 1)[-1])
    if url != PREFIX + name or not re.fullmatch(r"Squeak[\w.-]+\.delta", name, flags=re.ASCII):
        raise ValueError(f"Unexpected delta URL: {url}")
    if not enclosure.get(S + "edSignature") or not enclosure.get(S + "deltaFrom", "").isdigit():
        raise ValueError("Delta must be signed and identify its source build")
    if not enclosure.get("length", "").isdigit() or int(enclosure.get("length")) <= 0:
        raise ValueError("Delta must have a positive byte length")
    return name


def paths(feed):
    return sorted({"squeak/download/" + delta_name(e)
                   for e in ET.parse(feed).getroot().findall(f"./channel/item/{S}deltas/enclosure")})


# A Mac that has been off a few releases still updates with a small patch instead of the 60 MB DMG (a client two
# versions behind fell back to the full download on 2026-11-12).
MAX_DELTAS = 5


def baselines(directory, version):
    key = lambda value: tuple(map(int, value.split(".")))
    found = []
    for archive in Path(directory).glob("Squeak-*.zip"):
        match = re.fullmatch(r"Squeak-(\d+\.\d+\.\d+)\.zip", archive.name)
        if match and key(match[1]) < key(version):
            found.append((key(match[1]), archive))
    return [p for _, p in sorted(found, reverse=True)[:MAX_DELTAS]]


def generate(directory, version, build):
    directory = Path(directory).resolve()
    previous = baselines(directory, version)
    if not previous:
        print("delta updates: no previous local release archives; keeping the full download")
        return
    macos = Path(__file__).resolve().parent.parent
    tool = macos / ".build/artifacts/sparkle/Sparkle/bin/generate_appcast"
    key = Path.home() / "Library/Application Support/squeak/sparkle-ed25519-private.key"
    feed = directory / "appcast.xml"
    tree = ET.parse(feed)
    current = next(i for i in tree.getroot().findall("./channel/item") if i.findtext(S + "version") == build)
    full = directory / f"Squeak-{version}.dmg"
    with tempfile.TemporaryDirectory(prefix="deltas-", dir=directory) as temp:
        # One generator run per baseline, all at once: Sparkle makes its patches one after another (~70 s each), so five in
        # one run took ~6 min; the newest goes first (see below). Each stage holds only the new ZIP and one older one. The DMG also contains the uninstaller
        # app; Sparkle's generator needs the single-app ZIPs, and only its delta enclosures are merged into our DMG feed.
        def one(index_and_archive):
            index, archive = index_and_archive
            stage = Path(temp) / str(index)
            stage.mkdir()
            for a in (directory / f"Squeak-{version}.zip", archive):
                os.link(a, stage / a.name)
            subprocess.run([str(tool), "--ed-key-file", str(key), "--download-url-prefix", PREFIX,
                            "--versions", build, "--maximum-deltas", "1", str(stage)], check=True)
            item = next((i for i in ET.parse(stage / "appcast.xml").getroot().findall("./channel/item")
                         if i.findtext(S + "version") == build), None)
            if item is None:
                raise RuntimeError(f"Sparkle wrote no {build} item for the patch from {archive.name}")
            found = item.find(S + "deltas")
            return [(stage, e) for e in ([] if found is None else found.findall("enclosure"))]

        # Sparkle unpacks the new archive into one shared cache folder (~/Library/Caches/Sparkle_generate_appcast, no
        # option to move it); parallel first runs raced on it and one wrote no item. The newest baseline goes first and
        # fills that cache; the others then only unpack their own archives.
        jobs = list(enumerate(previous))
        made = one(jobs[0])
        with ThreadPoolExecutor(max_workers=max(1, len(jobs) - 1)) as pool:
            made += [pair for result in pool.map(one, jobs[1:]) for pair in result]
        if not made:
            print("delta updates: Sparkle found no suitable smaller patches; keeping the full download")
            return
        deltas = ET.Element(S + "deltas")
        for stage, enclosure in made:
            name = delta_name(enclosure)
            artifact = stage / name
            size = artifact.stat().st_size
            if size != int(enclosure.get("length")) or size >= full.stat().st_size:
                raise ValueError(f"Invalid or oversized delta: {name}")
            os.replace(artifact, directory / name)
            deltas.append(copy.deepcopy(enclosure))
            print(f"delta updates: {name}: {size:,} bytes instead of {full.stat().st_size:,}")
        old = current.find(S + "deltas")
        if old is not None:
            current.remove(old)
        current.append(copy.deepcopy(deltas))
        ET.indent(tree, space="  ")
        pending = Path(temp) / "merged.xml"
        tree.write(pending, encoding="utf-8", xml_declaration=True)
        os.replace(pending, feed)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--list":
        print("\n".join(paths(sys.argv[2])))
    else:
        generate(*sys.argv[1:4])

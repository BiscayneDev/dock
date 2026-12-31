#!/usr/bin/env python3
"""Construct and validate a single stable Dock update item. Sparkle signs the bytes."""
from __future__ import annotations

import argparse
import base64
import binascii
from datetime import datetime, timezone
from email.utils import format_datetime
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

BASE = "https://dock-harness.vercel.app/updates/macos/"
BUNDLE = "so.shipyard.dock.desktop"
SP = "http://www.andymatuschak.org/xml-namespaces/sparkle"
MAX_FEED = 256 * 1024
VERSION = re.compile(r"[1-9][0-9]{0,3}\.(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})")
BUILD = re.compile(r"[1-9][0-9]{0,8}")
ET.register_namespace("sparkle", SP)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def version_tuple(value):
    require(bool(VERSION.fullmatch(value)), "Expected a canonical stable MAJOR.MINOR.PATCH version")
    return tuple(map(int, value.split(".")))


def build_number(value):
    require(bool(BUILD.fullmatch(value)), "Expected a positive, canonical integer CFBundleVersion")
    return int(value)


def signature(value):
    try:
        decoded = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as error:
        raise ValueError("Invalid EdDSA signature") from error
    require(len(decoded) == 64 and base64.b64encode(decoded).decode("ascii") == value,
            "Invalid EdDSA signature length or encoding")
    return value


def label(tag):
    return f"{{{SP}}}{tag}"


def one_text(parent, child):
    found = parent.findall(child)
    require(len(found) == 1 and found[0].text is not None, f"Missing or ambiguous {child}")
    return found[0].text


def load_feed(path):
    with path.open("rb") as file:
        data = file.read(MAX_FEED + 1)
    require(0 < len(data) <= MAX_FEED, "Missing or oversized appcast")
    text = data.decode("utf-8-sig")
    require("\x00" not in text and "<!DOCTYPE" not in text.upper() and "<!ENTITY" not in text.upper(),
            "DTD, entities and non-UTF-8 XML are forbidden")
    root = ET.fromstring(text)
    require(root.tag == "rss" and root.get("version") == "2.0", "Expected RSS 2.0")
    channels = root.findall("channel")
    require(len(channels) == 1, "Expected exactly one channel")
    channel = channels[0]
    require(one_text(channel, label("bundleIdentifier")) == BUNDLE, "Wrong update bundle")
    require(one_text(channel, "link") == BASE + "appcast.xml", "Wrong appcast URL")
    items = channel.findall("item")
    require(len(items) == 1, "Expected exactly one stable item")
    item = items[0]
    version = one_text(item, label("shortVersionString"))
    build = one_text(item, label("version"))
    version_tuple(version)
    build_number(build)
    require(one_text(item, label("minimumSystemVersion")) == "14.0", "Unexpected OS requirement")
    require(one_text(item, label("hardwareRequirements")) == "arm64", "Unexpected architecture")
    require(not item.findall(label("channel")), "Unexpected release channel")
    require(not item.findall(label("deltas")), "Delta updates are not supported by this lane")
    require(not item.findall(label("releaseNotesLink")), "Use embedded release notes")
    enclosures = item.findall("enclosure")
    require(len(enclosures) == 1, "Expected exactly one archive")
    enclosure = enclosures[0]
    require(enclosure.get("url") == BASE + f"Dock-{version}.zip", "Unexpected download URL")
    require(enclosure.get("type") == "application/octet-stream", "Unexpected enclosure MIME")
    signature(enclosure.get(label("edSignature"), ""))
    length = enclosure.get("length", "")
    require(bool(re.fullmatch(r"[1-9][0-9]{0,12}", length)), "Invalid enclosure length")
    return version, build, int(length), enclosure.get(label("edSignature"))


def create(args):
    version_tuple(args.version)
    build_number(args.build)
    signature(args.signature)
    archive = Path(args.archive)
    require(archive.name == f"Dock-{args.version}.zip", "Unexpected archive filename")
    require(archive.is_file() and not archive.is_symlink(), "Expected a regular archive file")
    length = archive.stat().st_size
    require(0 < length < 10**13, "Invalid archive length")
    root = ET.Element("rss", version="2.0")
    channel = ET.SubElement(root, "channel")
    ET.SubElement(channel, "title").text = "Dock for macOS"
    ET.SubElement(channel, "link").text = BASE + "appcast.xml"
    ET.SubElement(channel, "description").text = "Stable Dock for Apple silicon."
    ET.SubElement(channel, label("bundleIdentifier")).text = BUNDLE
    item = ET.SubElement(channel, "item")
    ET.SubElement(item, "title").text = f"Dock {args.version}"
    ET.SubElement(item, "description").text = f"Dock {args.version} (build {args.build})."
    ET.SubElement(item, "pubDate").text = format_datetime(datetime.now(timezone.utc))
    ET.SubElement(item, label("version")).text = args.build
    ET.SubElement(item, label("shortVersionString")).text = args.version
    ET.SubElement(item, label("minimumSystemVersion")).text = "14.0"
    ET.SubElement(item, label("hardwareRequirements")).text = "arm64"
    ET.SubElement(item, "enclosure", {
        "url": BASE + archive.name,
        "type": "application/octet-stream",
        "length": str(length),
        label("edSignature"): args.signature,
    })
    # Sparkle's sign_update will sign the complete file; never edit after signing.
    with Path(args.output).open("xb") as out:
        ET.ElementTree(root).write(out, encoding="utf-8", xml_declaration=True)
    require(load_feed(Path(args.output)) == (args.version, args.build, length, args.signature),
            "Generated feed did not round-trip")


def check_previous(args):
    previous_version, previous_build, _, _ = load_feed(Path(args.previous))
    require(version_tuple(args.version) > version_tuple(previous_version), "Version must increase")
    require(build_number(args.build) > build_number(previous_build), "Build must increase")


def check_bootstrap(args):
    require(version_tuple(args.version) > (1, 2, 2), "First official build must supersede 1.2.2")
    require(build_number(args.build) > 6, "First official build must supersede build 6")


def verify(args):
    version, build, length, signed = load_feed(Path(args.feed))
    require((version, build, signed) == (args.version, args.build, args.signature),
            "Appcast metadata changed")
    archive = Path(args.archive)
    require(archive.name == f"Dock-{version}.zip" and archive.stat().st_size == length,
            "Appcast archive name or size changed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    cmds = parser.add_subparsers(dest="action", required=True)
    make = cmds.add_parser("create")
    for flag in ("version", "build", "archive", "signature", "output"):
        make.add_argument("--" + flag, required=True)
    make.set_defaults(run=create)
    previous = cmds.add_parser("check-previous")
    for flag in ("previous", "version", "build"):
        previous.add_argument("--" + flag, required=True)
    previous.set_defaults(run=check_previous)
    bootstrap = cmds.add_parser("check-bootstrap")
    for flag in ("version", "build"):
        bootstrap.add_argument("--" + flag, required=True)
    bootstrap.set_defaults(run=check_bootstrap)
    check = cmds.add_parser("verify")
    for flag in ("version", "build", "archive", "signature", "feed"):
        check.add_argument("--" + flag, required=True)
    check.set_defaults(run=verify)
    args = parser.parse_args()
    try:
        args.run(args)
    except (ValueError, OSError, ET.ParseError) as error:
        print(f"Release appcast: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Build a strict, static GitHub Pages artifact and the downloadable Chrome extension ZIP."""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import zipfile
from pathlib import Path, PurePosixPath


ROOT = Path(__file__).resolve().parents[1]
WEB_ASSETS = (
    ("index.html", "index.html"),
    ("app.js", "app.js"),
    ("style.css", "style.css"),
    ("manifest.json", "manifest.json"),
    ("icons/icon-180.png", "icons/icon-180.png"),
    ("icons/icon-192.png", "icons/icon-192.png"),
    ("icons/icon-512.png", "icons/icon-512.png"),
    ("icons/music-box.ico", "icons/music-box.ico"),
)
EXTENSION_ASSETS = (
    ("ambient-extension/manifest.json", "manifest.json"),
    ("ambient-extension/ambient.js", "ambient.js"),
    ("ambient-extension/background.js", "background.js"),
)
ROOT_SUPPORT_FILES = ("LICENSE", "ATTRIBUTIONS.md")
ZIP_NAME = "music-box-ambient.zip"


def _source_file(relative: str) -> Path:
    """Return an allowlisted regular file, rejecting symlinks at every path component."""
    pure = PurePosixPath(relative)
    if pure.is_absolute() or ".." in pure.parts or not pure.parts:
        raise ValueError(f"invalid source path in allowlist: {relative}")

    candidate = ROOT
    for part in pure.parts:
        candidate = candidate / part
        if candidate.is_symlink():
            raise ValueError(f"refusing symlink source: {relative}")

    resolved = candidate.resolve(strict=True)
    expected = Path(candidate.absolute())
    if (
        not resolved.is_relative_to(ROOT)
        or os_path_key(resolved) != os_path_key(expected)
        or not resolved.is_file()
    ):
        raise ValueError(f"missing or invalid source file: {relative}")
    return resolved


def os_path_key(path: Path) -> str:
    """Compare Windows paths case-insensitively and resolve junctions/symlinks first."""
    return str(path).casefold() if sys.platform == "win32" else str(path)


def _copy_allowlisted(source: str, output: Path, destination: str) -> None:
    src = _source_file(source)
    dest_rel = PurePosixPath(destination)
    if dest_rel.is_absolute() or ".." in dest_rel.parts:
        raise ValueError(f"invalid artifact path in allowlist: {destination}")
    dest = output.joinpath(*dest_rel.parts)
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dest)


def _validate_json(path: Path, label: str) -> dict:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"invalid {label}: {exc}") from exc
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be a JSON object")
    return value


def _verify_extension_zip(zip_path: Path) -> None:
    expected = {destination for _, destination in EXTENSION_ASSETS} | set(ROOT_SUPPORT_FILES)
    with zipfile.ZipFile(zip_path) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or set(names) != expected:
            raise ValueError(f"extension ZIP entries differ from allowlist: {sorted(names)}")
        bad_member = archive.testzip()
        if bad_member:
            raise ValueError(f"extension ZIP member failed CRC check: {bad_member}")
        manifest = json.loads(archive.read("manifest.json").decode("utf-8"))

    if not isinstance(manifest, dict) or manifest.get("manifest_version") != 3:
        raise ValueError("extension manifest must be a Manifest V3 JSON object")
    declared = set()
    service_worker = manifest.get("background", {}).get("service_worker") if isinstance(manifest.get("background"), dict) else None
    if service_worker:
        declared.add(service_worker)
    for content_script in manifest.get("content_scripts", []):
        if isinstance(content_script, dict):
            declared.update(path for path in content_script.get("js", []) if isinstance(path, str))
    if not declared or not declared <= expected:
        raise ValueError("extension manifest references a script outside the ZIP allowlist")


def _verify_output(output: Path) -> None:
    expected_files = {destination for _, destination in WEB_ASSETS}
    expected_files.update(ROOT_SUPPORT_FILES)
    expected_files.add(ZIP_NAME)
    found_files = set()
    found_dirs = set()
    for path in output.rglob("*"):
        if path.is_symlink():
            raise ValueError(f"artifact contains a symlink: {path.relative_to(output)}")
        if path.is_file():
            found_files.add(path.relative_to(output).as_posix())
        elif path.is_dir():
            found_dirs.add(path.relative_to(output).as_posix())
    if found_files != expected_files:
        raise ValueError(f"artifact files differ from allowlist; found: {sorted(found_files)}")
    expected_dirs = {
        parent.as_posix()
        for relative in expected_files
        for parent in PurePosixPath(relative).parents
        if parent.as_posix() != "."
    }
    if found_dirs != expected_dirs:
        raise ValueError(f"artifact directories differ from allowlist; found: {sorted(found_dirs)}")

    page_manifest = _validate_json(output / "manifest.json", "web app manifest")
    for icon in page_manifest.get("icons", []):
        if isinstance(icon, dict) and isinstance(icon.get("src"), str):
            path = icon["src"].split("?", 1)[0]
            if path not in {destination for _, destination in WEB_ASSETS}:
                raise ValueError(f"web app manifest references an asset outside the Pages allowlist: {path}")
    _verify_extension_zip(output / ZIP_NAME)


def build(output: Path) -> Path:
    output = output.expanduser().absolute()
    if output.exists():
        if output.is_symlink() or not output.is_dir():
            raise ValueError("output must be a real directory")
        if any(output.iterdir()):
            raise ValueError("output directory must be empty; refusing to overwrite existing files")
    else:
        output.mkdir(parents=True)

    for source, destination in WEB_ASSETS:
        _copy_allowlisted(source, output, destination)
    for name in ROOT_SUPPORT_FILES:
        _copy_allowlisted(name, output, name)

    zip_path = output / ZIP_NAME
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for source, destination in EXTENSION_ASSETS:
            archive.write(_source_file(source), arcname=destination)
        for name in ROOT_SUPPORT_FILES:
            archive.write(_source_file(name), arcname=name)

    _verify_output(output)
    return output


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="fresh output directory for the Pages artifact")
    args = parser.parse_args(argv)
    try:
        output = build(args.output)
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        print(f"Pages build failed: {exc}", file=sys.stderr)
        return 1

    print(f"Built Pages artifact in {output}")
    print(f"Included extension ZIP: {output / ZIP_NAME}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

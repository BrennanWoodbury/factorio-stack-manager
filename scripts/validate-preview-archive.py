"""Verify an Actions artifact and emit a validated OCI directory and its root digest."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import resource
import shutil
import stat
import sys
import tarfile
import tempfile
import zipfile

OCI = "application/vnd.oci.image."
INDEX = OCI + "index.v1+json"
MANIFEST = OCI + "manifest.v1+json"
CONFIG = OCI + "config.v1+json"
EMPTY = "application/vnd.oci.empty.v1+json"
ATTESTATION = "application/vnd.docker.attestation.manifest.v1+json"
LAYERS = {OCI + "layer.v1.tar" + compression for compression in ("", "+gzip", "+zstd")}
SHA256 = re.compile(r"sha256:[0-9a-f]{64}")
BLOB = re.compile(r"blobs/sha256/[0-9a-f]{64}")
MAX_BYTES = 2 * 1024**3
MAX_METADATA = 4 * 1024**2
MAX_FILES = 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique_keys(pairs):
    # Go's encoding/json also matches struct fields case-insensitively.
    require(len({k.casefold() for k, _ in pairs}) == len(pairs), "ambiguous JSON key")
    return dict(pairs)


def repack(source, output):
    """Copy only regular OCI files into fresh ustar headers for validation."""
    seen = set()
    with tarfile.open(fileobj=output, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        while True:
            header = source.read(512)
            if header == bytes(512):
                require(source.read(512) == bytes(512), "incomplete tar terminator")
                for chunk in iter(lambda: source.read(65536), b""):
                    require(not chunk.strip(b"\0"), "unexpected data after tar terminator")
                return
            # Read base headers individually so link, sparse, PAX and long-name
            # records cannot trigger extension processing or large allocations.
            entry = tarfile.TarInfo.frombuf(header, "ascii", "strict")
            name = entry.name
            require(len(seen) < MAX_FILES and name not in seen, "too many or duplicate tar members")
            seen.add(name)
            if name in {"blobs", "blobs/sha256"}:
                require(entry.isdir() and entry.size == 0, "invalid OCI directory")
                continue
            require(name in {"index.json", "oci-layout"} or BLOB.fullmatch(name),
                    "unexpected OCI tar path")
            require(entry.type in {tarfile.REGTYPE, tarfile.AREGTYPE} and
                    0 <= entry.size <= MAX_BYTES, "invalid OCI file")
            clean = tarfile.TarInfo(name)
            clean.size = entry.size
            archive.addfile(clean, source)
            padding = (-entry.size) % 512
            require(source.read(padding) == bytes(padding), "invalid tar padding")


def extract(archive, target):
    """Extract only plain files and directories inside target, on any Python 3.11."""
    if hasattr(tarfile, "data_filter"):
        archive.extractall(target, filter="data")
        return
    # Python before 3.11.4 has no extraction filters: apply the same limits by hand.
    root = Path(target)
    root.mkdir(parents=True)
    for member in archive:
        parts = PurePosixPath(member.name).parts
        require(parts and not PurePosixPath(member.name).is_absolute() and
                ".." not in parts and (member.isreg() or member.isdir()), "unsafe tar member")
        path = root.joinpath(*parts)
        if member.isdir():
            path.mkdir(parents=True, exist_ok=True)
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        # "x" refuses to write through anything already at the path, links included.
        with archive.extractfile(member) as blob, open(path, "xb") as out:
            shutil.copyfileobj(blob, out)


class Layout:
    def __init__(self, archive):
        self.archive = archive
        self.blobs = {}
        self.used = set()
        for member in archive:
            if BLOB.fullmatch(member.name):
                with archive.extractfile(member) as blob:
                    digest = hashlib.file_digest(blob, "sha256").hexdigest()
                require(member.name.endswith("/" + digest), "OCI blob checksum mismatch")
                self.blobs["sha256:" + digest] = member

    def metadata(self, member):
        require(member.size <= MAX_METADATA, "OCI metadata too large")
        with self.archive.extractfile(member) as data:
            value = json.loads(data.read().decode("utf-8"), object_pairs_hook=unique_keys)
        require(isinstance(value, dict), "expected OCI JSON object")
        return value

    def descriptor(self, desc, types):
        require(set(desc) <= {"digest", "size", "mediaType", "platform", "annotations", "data"},
                "unexpected descriptor fields")
        require(desc["mediaType"] in types, "unexpected descriptor media type")
        if "data" in desc:
            require(desc["mediaType"] == EMPTY and desc["data"] == "e30=" and
                    desc["digest"] == "sha256:" + hashlib.sha256(b"{}").hexdigest(),
                    "unexpected inline descriptor data")
        digest = desc["digest"]
        member = self.blobs.get(digest)
        require(member is not None and type(desc["size"]) is int and member.size == desc["size"],
                "missing blob or incorrect descriptor size")
        self.used.add(digest)
        return member

    def document(self, desc, types):
        document = self.metadata(self.descriptor(desc, types))
        require(document.get("schemaVersion") == 2 and document.get("mediaType") == desc["mediaType"],
                "manifest schema or media type mismatch")
        return document

    def manifests(self, index):
        require(set(index) <= {"schemaVersion", "mediaType", "annotations", "manifests"} and
                index.get("schemaVersion") == 2 and index.get("mediaType", INDEX) == INDEX,
                "invalid OCI index")
        items = index["manifests"]
        require(isinstance(items, list) and 0 < len(items) <= MAX_FILES, "invalid manifest list")
        return items

    def check_attestation(self, desc, manifest):
        platform = desc.get("platform", {})
        annotations = desc["annotations"]
        layers = manifest["layers"]
        target = annotations["vnd.docker.reference.digest"]
        require(platform == {"os": "unknown", "architecture": "unknown"} and layers,
                "invalid attestation platform or layers")
        if "artifactType" in manifest:
            require(manifest["artifactType"] == ATTESTATION and
                    manifest["subject"]["digest"] == target, "incorrect attestation subject")
            self.descriptor(manifest["subject"], {MANIFEST})
            config = self.metadata(self.descriptor(manifest["config"], {EMPTY}))
            require(config == {}, "invalid OCI attestation config")
        else:
            config = self.metadata(self.descriptor(manifest["config"], {CONFIG}))
            require(config.get("architecture") == config.get("os") == "unknown" and
                    "subject" not in manifest, "invalid legacy attestation config")
        for layer in layers:
            self.descriptor(layer, {"application/vnd.in-toto+json"})
        return target

    def check_runnable(self, desc, manifest, revision, indexed):
        platform = desc.get("platform", {})
        layers = manifest["layers"]
        require("artifactType" not in manifest and "subject" not in manifest,
                "unexpected artifact in runnable manifests")
        config = self.metadata(self.descriptor(manifest["config"], {CONFIG}))
        require(config["config"]["Labels"]["org.opencontainers.image.revision"] == revision,
                "runnable image revision mismatch")
        arch = config["architecture"]
        require(config["os"] == "linux" and isinstance(arch, str) and arch not in {"", "unknown"},
                "invalid runnable platform")
        if platform or indexed:
            require(platform.get("os") == config["os"] and platform.get("architecture") == arch,
                    "platform differs from image config")
        variant = platform.get("variant", config.get("variant", ""))
        require(isinstance(variant, str) and config.get("variant", variant) == variant,
                "platform variant differs from image config")
        diff_ids = config["rootfs"]["diff_ids"]
        require(config["rootfs"]["type"] == "layers" and isinstance(diff_ids, list) and
                len(diff_ids) == len(layers) and all(SHA256.fullmatch(d) for d in diff_ids),
                "invalid image rootfs")
        for layer in layers:
            self.descriptor(layer, LAYERS)
        return arch, variant

    def validate(self, revision):
        layout = self.metadata(self.archive.getmember("oci-layout"))
        require(layout == {"imageLayoutVersion": "1.0.0"}, "invalid OCI layout version")
        roots = self.manifests(self.metadata(self.archive.getmember("index.json")))
        require(len(roots) == 1, "expected one image in the OCI archive")
        root = roots[0]
        indexed = root["mediaType"] == INDEX
        children = self.manifests(self.document(root, {INDEX})) if indexed else roots
        platforms = set()
        runnable = set()
        attested = set()
        for desc in children:
            manifest = self.document(desc, {MANIFEST})
            require(set(manifest) <= {"schemaVersion", "mediaType", "config", "layers", "annotations",
                                      "artifactType", "subject"}, "unexpected manifest fields")
            layers = manifest["layers"]
            require(isinstance(layers, list) and len(layers) <= MAX_FILES, "invalid layers")
            annotations = desc.get("annotations", {})
            if annotations.get("vnd.docker.reference.type") == "attestation-manifest":
                attested.add(self.check_attestation(desc, manifest))
            else:
                identity = self.check_runnable(desc, manifest, revision, indexed)
                require(identity not in platforms, "duplicate runnable platform")
                platforms.add(identity)
                runnable.add(desc["digest"])
        require(any(arch == "amd64" for arch, _ in platforms), "missing linux/amd64 image")
        require(attested <= runnable, "attestation does not refer to a runnable image")
        require(self.used == self.blobs.keys(), "unreferenced OCI blob")
        return root["digest"]


def validate(artifact, expected_digest, revision, output):
    require(re.fullmatch("[0-9a-f]{40}", revision), "invalid expected source SHA")
    with open(artifact, "rb") as stream:
        require(os.fstat(stream.fileno()).st_size <= MAX_BYTES, "artifact too large")
        require("sha256:" + hashlib.file_digest(stream, "sha256").hexdigest() == expected_digest,
                "Actions artifact checksum mismatch")
        with zipfile.ZipFile(stream) as archive:
            files = archive.infolist()
            require(len(files) == 1 and files[0].orig_filename == "image.tar", "expected only image.tar")
            entry = files[0]
            require(entry.file_size <= MAX_BYTES and stat.S_IFMT(entry.external_attr >> 16) in
                    {0, stat.S_IFREG} and entry.compress_type in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED},
                    "invalid image.tar ZIP entry")
            with tempfile.TemporaryFile(dir=Path(output).parent) as temp:
                with archive.open(entry) as source:
                    repack(source, temp)
                temp.seek(0)
                with tarfile.open(fileobj=temp, mode="r:") as sanitized:
                    digest = Layout(sanitized).validate(revision)
                    # Skopeo reads the directory without restoring tar ownership.
                    with tempfile.TemporaryDirectory(dir=Path(output).parent) as staging:
                        layout = Path(staging, "layout")
                        extract(sanitized, layout)
                        layout.rename(output)
                    return digest


if __name__ == "__main__":
    # The ZIP directory and JSON object trees are materialized by the standard library.
    resource.setrlimit(resource.RLIMIT_AS, (512 * 1024**2, 512 * 1024**2))
    try:
        print(validate(*sys.argv[1:]))
    except (ValueError, KeyError, TypeError, AttributeError, OSError, EOFError, MemoryError,
            RecursionError, tarfile.TarError, zipfile.BadZipFile) as error:
        # Keep attacker-controlled field names and strings out of Actions log commands.
        message = str(error) if type(error) is ValueError else type(error).__name__
        sys.exit("Invalid preview artifact: " + ascii(message))

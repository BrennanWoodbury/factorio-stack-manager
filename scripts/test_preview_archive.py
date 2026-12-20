import gzip
import hashlib
import importlib.util
import io
import json
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path

SCRIPT = Path(__file__).with_name("validate-preview-archive.py")
SHA = "a" * 40
OCI = "application/vnd.oci.image."
INDEX = OCI + "index.v1+json"
MANIFEST = OCI + "manifest.v1+json"
CONFIG = OCI + "config.v1+json"


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def tar_bytes(entries):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as archive:
        for name, data in entries:
            info = tarfile.TarInfo(name)
            if isinstance(data, bytes):
                info.size = len(data)
                archive.addfile(info, io.BytesIO(data))
            else:
                info.type = data
                info.linkname = "index.json"
                archive.addfile(info)
    return buf.getvalue()


class Layout:
    def __init__(self):
        self.files = {"oci-layout": b'{"imageLayoutVersion":"1.0.0"}'}

    def blob(self, media, value):
        data = value if isinstance(value, bytes) else json.dumps(value).encode()
        sha = digest(data)
        self.files["blobs/sha256/" + sha[7:]] = data
        return {"mediaType": media, "digest": sha, "size": len(data)}

    def image(self, arch="amd64", revision=SHA, variant=None, **layer_fields):
        data = tar_bytes([("app/backend/build-version", ("scratch-" + revision).encode())])
        layer = self.blob(OCI + "layer.v1.tar+gzip", gzip.compress(data))
        config = self.blob(CONFIG, {
            "os": "linux", "architecture": arch, **({"variant": variant} if variant else {}),
            "config": {"Labels": {"org.opencontainers.image.revision": revision}},
            "rootfs": {"type": "layers", "diff_ids": [digest(data)]},
        })
        manifest = self.blob(MANIFEST, {
            "schemaVersion": 2, "mediaType": MANIFEST, "config": config,
            "layers": [layer | layer_fields],
        })
        return manifest | {"platform": {"os": "linux", "architecture": arch}}

    def attestation(self, image, legacy=False):
        payload = self.blob("application/vnd.in-toto+json", {
            "_type": "https://in-toto.io/Statement/v1",
            "subject": [{"digest": {"sha256": image["digest"][7:]}}],
            "predicateType": "https://slsa.dev/provenance/v1", "predicate": {},
        })
        if legacy:
            extra = {}
            config = self.blob(CONFIG, {"os": "unknown", "architecture": "unknown"})
        else:
            extra = {"artifactType": "application/vnd.docker.attestation.manifest.v1+json",
                     "subject": {k: image[k] for k in ("digest", "size", "mediaType")}}
            config = self.blob("application/vnd.oci.empty.v1+json", b"{}") | {"data": "e30="}
        desc = self.blob(MANIFEST, {
            "schemaVersion": 2, "mediaType": MANIFEST, "config": config,
            "layers": [payload], **extra,
        })
        return desc | {"platform": {"os": "unknown", "architecture": "unknown"},
                       "annotations": {"vnd.docker.reference.type": "attestation-manifest",
                                       "vnd.docker.reference.digest": image["digest"]}}

    def root(self, *children):
        root = children[0] if len(children) == 1 else self.blob(INDEX, {
            "schemaVersion": 2, "mediaType": INDEX, "manifests": children,
        })
        self.files["index.json"] = json.dumps({
            "schemaVersion": 2, "mediaType": INDEX, "manifests": [root],
        }).encode()
        return root["digest"]


class PreviewArchiveTest(unittest.TestCase):
    def run_validator(self, layout, expected_digest=None, extra=(), zip_file="image.tar",
                      wrong_hash=False, trailer=b"", extra_zip=False):
        raw = tar_bytes([*layout.files.items(), *extra]) + trailer
        with tempfile.TemporaryDirectory() as temp:
            artifact = Path(temp, "artifact.zip")
            out = Path(temp, "layout")
            with zipfile.ZipFile(artifact, "w", zipfile.ZIP_DEFLATED, compresslevel=0) as z:
                z.writestr(zip_file, raw)
                if extra_zip:
                    z.writestr("second.tar", b"")
            checksum = digest(b"wrong") if wrong_hash else digest(artifact.read_bytes())
            run = subprocess.run([sys.executable, SCRIPT, artifact, checksum, SHA, out],
                                 capture_output=True, text=True)
            if expected_digest:
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual(run.stdout.strip(), expected_digest)
                self.assertTrue(out.is_dir(), "Skopeo needs a validated directory layout")
                files = {path.relative_to(out).as_posix(): path.read_bytes()
                         for path in out.rglob("*") if path.is_file()}
                self.assertEqual(files, layout.files)
            else:
                self.assertEqual(run.returncode, 1, run.stderr)
                self.assertTrue(run.stderr.startswith("Invalid preview artifact:"), run.stderr)
                self.assertFalse(out.exists())
                self.assertEqual(run.stdout, "")

    def test_manifest_and_both_attestation_formats_survive_without_changing_digest(self):
        for mode in ("single", "legacy", "oci"):
            with self.subTest(mode=mode):
                layout = Layout()
                image = layout.image()
                children = [image]
                if mode != "single":
                    children += [layout.image("arm64"), layout.attestation(image, mode == "legacy")]
                self.run_validator(layout, layout.root(*children))

    def test_archive_envelope(self):
        layout = Layout()
        layout.root(layout.image())
        link = zipfile.ZipInfo("image.tar")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        for args in [
            {"extra_zip": True}, {"zip_file": link},
            {"zip_file": "../image.tar"}, {"wrong_hash": True},
            {"extra": [("index.json", layout.files["index.json"])]},
            {"extra": [("../index.json", b"")]}, {"extra": [("extra", b"")]},
            {"extra": [("blobs", tarfile.SYMTYPE)]},
            {"extra": [("blobs/sha256", tarfile.LNKTYPE)]},
            {"trailer": b"undisclosed data"},
        ]:
            with self.subTest(args=args):
                self.run_validator(layout, **args)

    def test_checks_every_runnable_revision_and_platform(self):
        for failure in ("wrong sha", "wrong platform", "only arm", "fake attestation"):
            with self.subTest(failure=failure):
                layout = Layout()
                image = layout.image()
                second = layout.image("arm64", "b" * 40 if failure == "wrong sha" else SHA)
                if failure == "wrong platform":
                    second["platform"]["architecture"] = "ppc64le"
                if failure == "fake attestation":
                    second.update(platform={"os": "unknown", "architecture": "unknown"},
                                  annotations={"vnd.docker.reference.type": "attestation-manifest",
                                               "vnd.docker.reference.digest": image["digest"]})
                if failure == "only arm":
                    layout.root(second)
                else:
                    layout.root(image, second)
                self.run_validator(layout)

    def test_rejects_detached_attestations_and_conflicting_variants(self):
        layout = Layout()
        image = layout.image()
        attestation = layout.attestation(image, legacy=True)
        attestation["annotations"]["vnd.docker.reference.digest"] = "sha256:" + "0" * 64
        layout.root(image, attestation)
        self.run_validator(layout)

        layout = Layout()
        arm = layout.image("arm64", variant="v8")
        arm["platform"]["variant"] = "v7"
        layout.root(layout.image(), arm)
        self.run_validator(layout)

    def test_descriptor_integrity(self):
        for fields in [{"size": 1}, {"digest": "sha256:" + "0" * 64},
                       {"urls": ["https://example.invalid/blob"]},
                       {"mediaType": "application/octet-stream"}]:
            with self.subTest(fields=fields):
                layout = Layout()
                layout.root(layout.image(**fields))
                self.run_validator(layout)

    def test_checks_layer_bytes_and_rejects_detached_blobs(self):
        for detached in (True, False):
            with self.subTest(detached=detached):
                layout = Layout()
                layout.root(layout.image())
                if detached:
                    layout.blob("application/octet-stream", b"unused")
                else:
                    name = next(n for n, data in layout.files.items() if data.startswith(b"\x1f\x8b"))
                    layout.files[name] = bytes(len(layout.files[name]))
                self.run_validator(layout)

    def test_extracts_safely_on_python_without_tar_filters(self):
        spec = importlib.util.spec_from_file_location("validate_preview_archive", SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        saved = tarfile.__dict__.pop("data_filter", None)
        try:
            with tempfile.TemporaryDirectory() as work:
                with tarfile.open(fileobj=io.BytesIO(tar_bytes(
                        [("index.json", b"{}"), ("blobs/sha256/x", b"data")]))) as archive:
                    module.extract(archive, Path(work, "ok"))
                self.assertEqual(Path(work, "ok/blobs/sha256/x").read_bytes(), b"data")
                for name, kind in (("/abs", tarfile.REGTYPE), ("../up", tarfile.REGTYPE),
                                   ("a/../../up", tarfile.REGTYPE), ("link", tarfile.SYMTYPE),
                                   ("hard", tarfile.LNKTYPE), ("fifo", tarfile.FIFOTYPE)):
                    buf = io.BytesIO()
                    with tarfile.open(fileobj=buf, mode="w") as archive:
                        info = tarfile.TarInfo(name)
                        info.type, info.linkname = kind, "/etc/passwd"
                        archive.addfile(info, io.BytesIO())
                    buf.seek(0)
                    with self.subTest(name=name), tarfile.open(fileobj=buf) as archive:
                        with self.assertRaisesRegex(ValueError, "unsafe tar member"):
                            module.extract(archive, Path(work, "t", name.replace("/", "_")))
                self.assertEqual(sorted(p.name for p in Path(work).iterdir()), ["ok", "t"])
        finally:
            if saved is not None:
                tarfile.data_filter = saved


if __name__ == "__main__":
    unittest.main()

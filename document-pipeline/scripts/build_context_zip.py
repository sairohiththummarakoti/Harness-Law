"""Build the isolated context ZIP from installed wheels for this interpreter and platform."""
from importlib.metadata import distribution
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

ROOT = Path(__file__).resolve().parents[1]


def dependencies():
    pending = [(Requirement(line), "") for line in (ROOT / "requirements-context.txt").read_text().splitlines()
               if line.strip() and not line.startswith("#")]
    seen = set()
    while pending:
        req, extra = pending.pop()
        if req.marker and not req.marker.evaluate({"extra": extra}):
            continue
        dist = distribution(req.name)
        if not req.specifier.contains(dist.version, prereleases=True):
            raise RuntimeError("dependency_version_mismatch")
        for feature in {"", *req.extras}:
            key = canonicalize_name(req.name), feature
            if key in seen:
                continue
            seen.add(key)
            if not feature:
                yield dist
            pending.extend((Requirement(child), feature) for child in dist.requires or ())


def build(target):
    target.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(target, "w", ZIP_DEFLATED) as archive:
        src = ROOT / "src"
        for path in [src / "evidence_paths.py", *sorted((src / "context_management").glob("*.py"))]:
            archive.write(path, path.relative_to(src))
        for dist in dependencies():
            for file in dist.files or ():
                if (file.is_absolute() or ".." in file.parts or "__pycache__" in file.parts
                        or file.suffix in (".pyc", ".pth") or file.name in ("direct_url.json", "RECORD")):
                    continue
                archive.write(dist.locate_file(file), file.as_posix())


SMOKE = """
import sys, asyncio
sys.path.insert(0, sys.argv[1])
from context_management.shadow import run_shadow
from context_management.durable import durable_saver
from context_management.graph import build_context_graph
import tiktoken, sqlite_vec, aiosqlite
async def check():
    async with durable_saver('smoke.db') as saver:
        graph = build_context_graph(saver)
        assert set(graph.get_input_jsonschema()['properties']) == {'run_ref'}
asyncio.run(check())
assert not {'worker', 'ask_api', 'indexer', 'harness_job', 'boto3'} & set(sys.modules)
"""


def smoke(target):
    with TemporaryDirectory() as folder, ZipFile(target) as archive:
        names = set(archive.namelist())
        assert "context_management/shadow.py" in names and "langgraph/checkpoint/sqlite/aio.py" in names
        assert not names.intersection({"worker.py", "harness_job.py", "ask_api.py", "indexer.py"})
        archive.extractall(folder)
        subprocess.run([sys.executable, "-I", "-S", "-c", SMOKE, folder], cwd=folder, check=True)
    assert "src/context_management/" in (ROOT / ".dockerignore").read_text().splitlines()
    for script in ("build_ask_zip.sh", "build_indexer_zip.sh"):
        content = (ROOT / "scripts" / script).read_text()
        assert all(name not in content for name in ("langgraph", "context_management", "requirements-context"))
    print("PASS isolated context ZIP and file-backed async saver")


if __name__ == "__main__":
    output = ROOT / "build/context-shadow.zip"
    build(output)
    smoke(output)

"""FindingStore JSONL round-trip and duplicate suppression."""

from ablab.evidence import Finding, FindingStore, Severity, VulnClass
from ablab.evidence.store import dedupe_key


def _finding(confirmed: bool, endpoint: str = "GET /a") -> Finding:
    return Finding(title="t", vuln_class=VulnClass.SQLI, severity=Severity.HIGH,
                   target="localhost", confirmed=confirmed, endpoint=endpoint)


def test_add_persist_reload(tmp_path) -> None:
    path = tmp_path / "findings.jsonl"
    store = FindingStore(path)
    store.add(_finding(confirmed=True, endpoint="GET /a"))
    store.add(_finding(confirmed=False, endpoint="GET /b"))

    assert len(store.all()) == 2
    assert len(store.confirmed()) == 1

    loaded = FindingStore.load(path)
    assert len(loaded.all()) == 2
    assert loaded.all()[0].vuln_class == VulnClass.SQLI
    assert loaded.all()[0].confirmed is True


def test_duplicates_are_skipped(tmp_path) -> None:
    """Same class + method + path found twice (recon probe and swarm task)
    is one finding — query strings and host don't make it a new one."""
    store = FindingStore(tmp_path / "findings.jsonl")
    first = _finding(confirmed=True, endpoint="GET http://localhost:8888/.env")
    dupe = _finding(confirmed=False, endpoint="GET /.env?id=&q=")
    dupe.vuln_class = VulnClass.MISCONFIG
    first.vuln_class = VulnClass.MISCONFIG

    assert store.add(first) is first
    assert store.add(dupe) is None
    assert len(store.all()) == 1

    # ... and duplicates stay suppressed after a reload.
    loaded = FindingStore.load(store.path)
    assert loaded.add(dupe) is None


def test_dedupe_key_normalizes() -> None:
    a = _finding(confirmed=True, endpoint="GET http://h:1/x?a=1")
    b = _finding(confirmed=True, endpoint="get /x")
    assert dedupe_key(a) == dedupe_key(b)
    c = _finding(confirmed=True, endpoint="POST /x")
    assert dedupe_key(a) != dedupe_key(c)

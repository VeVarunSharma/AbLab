"""FindingStore JSONL round-trip."""

from ablab.evidence import Finding, FindingStore, Severity, VulnClass


def _finding(confirmed: bool) -> Finding:
    return Finding(title="t", vuln_class=VulnClass.SQLI, severity=Severity.HIGH,
                   target="localhost", confirmed=confirmed)


def test_add_persist_reload(tmp_path) -> None:
    path = tmp_path / "findings.jsonl"
    store = FindingStore(path)
    store.add(_finding(confirmed=True))
    store.add(_finding(confirmed=False))

    assert len(store.all()) == 2
    assert len(store.confirmed()) == 1

    loaded = FindingStore.load(path)
    assert len(loaded.all()) == 2
    assert loaded.all()[0].vuln_class == VulnClass.SQLI
    assert loaded.all()[0].confirmed is True

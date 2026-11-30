"""Deterministic signal detectors: positive and negative cases per class."""

from ablab.agents.signals import detect
from ablab.evidence import VulnClass
from ablab.tools.http import CapturedExchange


def ex(status: int = 200, body: str = "") -> CapturedExchange:
    return CapturedExchange(method="GET", url="http://localhost/x", status=status, response_body=body)


def test_sqli_error_string() -> None:
    body = "You have an error in your SQL syntax; check the manual for MySQL server version"
    assert detect(VulnClass.SQLI, ex(body=body))


def test_sqli_negative_on_normal_json() -> None:
    assert detect(VulnClass.SQLI, ex(body='{"status": "ok"}')) is None


def test_xss_unescaped_reflection() -> None:
    assert detect(VulnClass.XSS, ex(body="<div><script>alert(1)</script></div>"))


def test_xss_escaped_reflection_is_safe() -> None:
    assert detect(VulnClass.XSS, ex(body="<div>&lt;script&gt;alert(1)&lt;/script&gt;</div>")) is None


def test_idor_object_data() -> None:
    assert detect(VulnClass.IDOR, ex(body='{"user": {"email": "victim@example.com"}}'))


def test_idor_403_is_negative() -> None:
    assert detect(VulnClass.IDOR, ex(status=403, body='{"user": "x"}')) is None


def test_auth_bypass_forged_token_200() -> None:
    assert detect(VulnClass.AUTH_BYPASS, ex(body='{"user": "admin", "profile": {}}'),
                  baseline_status=403)


def test_auth_bypass_public_endpoint_is_not_a_bypass() -> None:
    # Public resource (200 without credentials): nothing was bypassed.
    assert detect(VulnClass.AUTH_BYPASS, ex(body='{"user": "u", "profile": {}}'),
                  baseline_status=200) is None
    # No baseline captured: cannot claim a bypass.
    assert detect(VulnClass.AUTH_BYPASS, ex(body='{"user": "u", "profile": {}}')) is None


def test_ssrf_internal_markers() -> None:
    assert detect(VulnClass.SSRF, ex(body="<title>MailHog</title> api/v2/messages"))


def test_ssrf_negative() -> None:
    assert detect(VulnClass.SSRF, ex(body='{"weather": "sunny"}')) is None


def test_misconfig_sensitive_content() -> None:
    assert detect(VulnClass.MISCONFIG, ex(body="DB_PASSWORD=hunter2\nAPI_KEY=abc"))


def test_misconfig_404_negative() -> None:
    assert detect(VulnClass.MISCONFIG, ex(status=404, body="password")) is None

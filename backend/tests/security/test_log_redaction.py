"""Regression: backend logs never carry session tokens or provider keys (uvicorn access lines, our own logger calls)."""
import logging

import server


def _emit(name, msg, *args):
    lg = logging.getLogger(name)
    records = []
    h = logging.Handler()
    h.emit = records.append
    lg.addHandler(h)
    try:
        lg.warning(msg, *args)
    finally:
        lg.removeHandler(h)
    assert records, "no record captured"
    return records[0].getMessage()


def test_access_log_query_token_is_redacted_but_line_stays_formatted():
    out = _emit("uvicorn.access", '%s - "%s %s HTTP/%s" %d', "1.2.3.4:5", "GET", "/api/files/x.jpg?token=eyJabcdefghij.eyJklmnopqrst.uvwxyz0123456789", "1.1", 401)
    assert "eyJ" not in out and "token=[redacted]" in out and out.endswith('HTTP/1.1" 401')


def test_provider_key_formats_and_bearer_are_redacted():
    out = _emit("nomnom", "USDA failed for url https://x/?api_key=ABCDEFGH123456&q=apple; hdr Bearer eyJaaaaaaaaaaaa.bbbbbbbbbbbb.cccccccccccc; sg SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuv; em sk-emergent-abc123def")
    assert "ABCDEFGH123456" not in out and "api_key=[redacted]" in out
    assert "eyJaaaa" not in out and "SG.abcdef" not in out and "sk-emergent-abc" not in out


def test_root_logger_children_are_covered():
    out = _emit("some.random.module", "token=%s", "eyJaaaaaaaaaaaa.bbbbbbbbbbbb.cccccccccccc")
    assert "eyJ" not in out

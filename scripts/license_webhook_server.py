#!/usr/bin/env python3
"""
ArcShell Commercial License Payment Webhook & Auto-Issuer Server (Zero Third-Party Dependencies).

Accepts verified payment webhooks (generic HMAC-SHA256 / Afdian 爱发电 / Mianbaoduo 面包多),
issues an Ed25519 offline commercial license via `scripts/issue_license.py`, appends the
issued order record to `orders.jsonl` (idempotent by order_id), and optionally emails
the signed license key to the customer via SMTP.

Environment Variables:
  ARCSHELL_LICENSE_PRIVATE_KEY   Path to offline Ed25519 private key PEM (REQUIRED)
  ARCSHELL_WEBHOOK_SECRET        Shared HMAC-SHA256 webhook verification secret (REQUIRED)
  ARCSHELL_ORDERS_LOG            Path to append-only orders.jsonl (default: ./orders.jsonl)
  ARCSHELL_SMTP_HOST             Optional SMTP server hostname for auto email delivery
  ARCSHELL_SMTP_PORT             Optional SMTP port (default: 465 SSL)
  ARCSHELL_SMTP_USER             Optional SMTP username
  ARCSHELL_SMTP_PASS             Optional SMTP password
  ARCSHELL_SMTP_FROM             Optional From address (default: admin@fwpt.cn)
  PORT                           HTTP listen port (default: 18780)
  HOST                           Bind address (default: 127.0.0.1 — put behind Nginx TLS)
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import smtplib
import ssl
import sys
import time
import uuid
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
import issue_license  # noqa: E402


def verify_hmac_signature(raw_body: bytes, signature_header: str, secret: str) -> bool:
    clean = signature_header.strip()
    if clean.lower().startswith("sha256="):
        clean = clean[7:].strip()
    expected = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.lower(), clean.lower())


def parse_order_payload(data: dict[str, Any]) -> dict[str, Any]:
    """Normalize generic, Afdian, or Mianbaoduo webhook payloads into a standard order dict."""
    # Afdian format: { ec: 200, data: { type: "order", order: { out_trade_no, remark, total_amount, ... } } }
    if isinstance(data.get("data"), dict) and isinstance(data["data"].get("order"), dict):
        order = data["data"]["order"]
        amount = float(order.get("total_amount", 0) or 0)
        edition = "team" if amount >= 499 else "pro"
        return {
            "order_id": str(order.get("out_trade_no") or uuid.uuid4()),
            "edition": edition,
            "licensee": str(order.get("remark") or order.get("user_id") or "Afdian Customer").strip(),
            "email": str(order.get("email") or "").strip(),
            "seats": max(1, int(order.get("month", 1) or 1)) if edition == "team" else 1,
            "days": 365,
            "machine": "",
        }

    # Generic / Mianbaoduo JSON payload
    edition = str(data.get("edition", "pro")).strip().lower()
    if edition not in ("pro", "team", "enterprise"):
        edition = "pro"
    return {
        "order_id": str(data.get("orderId") or data.get("order_id") or uuid.uuid4()).strip(),
        "edition": edition,
        "licensee": str(data.get("licensee") or data.get("buyer") or "Commercial Customer").strip(),
        "email": str(data.get("email") or "").strip(),
        "seats": int(data.get("seats", 1) or 1),
        "days": int(data.get("days", 365) or 365),
        "machine": str(data.get("machineFingerprint") or data.get("machine") or "").strip(),
    }


def load_existing_order(orders_log: Path, order_id: str) -> dict[str, Any] | None:
    if not orders_log.exists():
        return None
    for line in orders_log.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            rec = json.loads(line)
            if rec.get("orderId") == order_id:
                return rec
        except Exception:
            continue
    return None


def issue_for_order(order: dict[str, Any], private_key: Path, orders_log: Path) -> dict[str, Any]:
    existing = load_existing_order(orders_log, order["order_id"])
    if existing:
        return existing

    now = int(time.time())
    license_id = f"AS-{time.strftime('%Y%m%d', time.gmtime(now))}-{uuid.uuid4().hex[:6].upper()}"
    payload: dict[str, Any] = {
        "licenseId": license_id,
        "orderId": order["order_id"],
        "edition": order["edition"],
        "licensee": order["licensee"],
        "email": order["email"],
        "seats": order["seats"],
        "issuedAt": now,
        "expiresAt": None if order["days"] <= 0 else now + order["days"] * 86400,
        "machineFingerprint": order["machine"] or None,
        "features": ["commercial-use", "mcp-pro"]
        + (["offline-site"] if order["edition"] == "enterprise" else []),
    }
    token = issue_license.sign_payload(private_key, payload)
    record = {
        "orderId": order["order_id"],
        "licenseId": license_id,
        "edition": order["edition"],
        "licensee": order["licensee"],
        "email": order["email"],
        "seats": order["seats"],
        "issuedAt": now,
        "token": token,
    }
    orders_log.parent.mkdir(parents=True, exist_ok=True)
    with orders_log.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, ensure_ascii=False) + "\n")
    return record


def maybe_send_email(record: dict[str, Any]) -> bool:
    host = os.environ.get("ARCSHELL_SMTP_HOST", "").strip()
    to_addr = (record.get("email") or "").strip()
    if not host or not to_addr:
        return False
    port = int(os.environ.get("ARCSHELL_SMTP_PORT", "465"))
    user = os.environ.get("ARCSHELL_SMTP_USER", "").strip()
    password = os.environ.get("ARCSHELL_SMTP_PASS", "").strip()
    from_addr = os.environ.get("ARCSHELL_SMTP_FROM", user or "admin@fwpt.cn").strip()

    msg = EmailMessage()
    msg["Subject"] = f"[ArcShell] 您的商业授权码已签发 ({record['licenseId']})"
    msg["From"] = from_addr
    msg["To"] = to_addr
    msg.set_content(
        f"您好 {record['licensee']}：\n\n"
        f"感谢购买 ArcShell 商业授权（订单号：{record['orderId']}，授权编号：{record['licenseId']}，版本：{record['edition']}）。\n\n"
        f"您的 Ed25519 离线商业授权码如下：\n\n{record['token']}\n\n"
        f"激活方式：打开 ArcShell 客户端 → 关于与诊断 → 商业授权与离线激活 → 粘贴上方授权码并点击「立即离线激活」。\n"
        f"如需开具正规发票或换机协助，请直接回复 admin@fwpt.cn。\n\n"
        f"包头市青山区精诚科创网络科技工作室 (FWPT.CN)\nhttps://fwpt.cn/arcshell.html\n"
    )
    ctx = ssl.create_default_context()
    with smtplib.SMTP_SSL(host, port, context=ctx, timeout=15) as smtp:
        if user and password:
            smtp.login(user, password)
        smtp.send_message(msg)
    return True


def make_handler(private_key: Path, secret: str, orders_log: Path):
    class WebhookHandler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, body: dict[str, Any]) -> None:
            raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            if self.path == "/health":
                self._send_json(200, {"ok": True, "service": "arcshell-license-webhook"})
                return
            self._send_json(404, {"error": "not found"})

        def do_POST(self) -> None:
            if self.path != "/webhook/license":
                self._send_json(404, {"error": "not found"})
                return
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length <= 0 or length > 256 * 1024:
                self._send_json(400, {"error": "invalid payload length"})
                return
            raw_body = self.rfile.read(length)
            sig = self.headers.get("X-ArcShell-Signature", "") or self.headers.get("X-Signature", "")
            if not verify_hmac_signature(raw_body, sig, secret):
                self._send_json(401, {"error": "invalid webhook signature"})
                return
            try:
                data = json.loads(raw_body.decode("utf-8"))
                order = parse_order_payload(data)
                record = issue_for_order(order, private_key, orders_log)
                emailed = maybe_send_email(record)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "ec": 200,
                        "licenseId": record["licenseId"],
                        "orderId": record["orderId"],
                        "edition": record["edition"],
                        "emailed": emailed,
                        "token": record["token"],
                    },
                )
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})

    return WebhookHandler


def main() -> int:
    priv = Path(os.environ.get("ARCSHELL_LICENSE_PRIVATE_KEY", "").strip())
    secret = os.environ.get("ARCSHELL_WEBHOOK_SECRET", "").strip()
    if not priv.is_file() or not secret:
        print(
            "ERROR: set ARCSHELL_LICENSE_PRIVATE_KEY (path to Ed25519 PEM) and ARCSHELL_WEBHOOK_SECRET",
            file=sys.stderr,
        )
        return 1
    orders_log = Path(os.environ.get("ARCSHELL_ORDERS_LOG", "./orders.jsonl"))
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "18780"))
    server = HTTPServer((host, port), make_handler(priv, secret, orders_log))
    print(f"ArcShell License Webhook Server listening on http://{host}:{port}/webhook/license")
    server.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

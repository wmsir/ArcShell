#!/usr/bin/env python3
"""
ArcShell Commercial License Offline Ed25519 Keygen / Signer / Verifier CLI.

For the copyright holder (FWPT.CN / admin@fwpt.cn) to issue paid offline commercial
license keys (`ARCSHELL-LIC-V1.<payload>.<sig>`) to paying Pro / Team / Enterprise
customers. NEVER commit your private key file into git!

Backend: uses Python `cryptography` if installed, otherwise falls back to system `openssl` CLI.

Usage:
  # 1. Generate your official Ed25519 keypair (store private key ONLY offline/vault):
  python scripts/issue_license.py keygen --out-private .secrets/arcshell-lic-ed25519.pem --out-public .secrets/arcshell-lic-ed25519.pub.b64

  # 2. Issue a paid license for a customer:
  python scripts/issue_license.py sign \
    --private-key .secrets/arcshell-lic-ed25519.pem \
    --license-id AS-2026-0001 \
    --edition pro \
    --licensee "某某科技有限公司" \
    --email ops@company.com \
    --seats 5 \
    --days 365 \
    [--machine AS-1122-3344-5566-7788]

  # 3. Verify a license token offline:
  python scripts/issue_license.py verify --public-key <BASE64_PUBKEY> --token <TOKEN>
"""

from __future__ import annotations

import argparse
import base64
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

PREFIX = "ARCSHELL-LIC-V1"


def b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64url_decode(text: str) -> bytes:
    pad = "=" * ((4 - len(text) % 4) % 4)
    return base64.urlsafe_b64decode(text + pad)


def _try_import_cryptography():
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.ed25519 import (
            Ed25519PrivateKey,
            Ed25519PublicKey,
        )

        return serialization, Ed25519PrivateKey, Ed25519PublicKey
    except Exception:
        return None


def _run_openssl(args: list[str]) -> bytes:
    proc = subprocess.run(["openssl", *args], capture_output=True)
    if proc.returncode != 0:
        raise RuntimeError(
            f"openssl {' '.join(args)} failed: {proc.stderr.decode('utf-8', errors='replace').strip()}"
        )
    return proc.stdout


def keygen(out_private: Path, out_public: Path | None) -> str:
    out_private.parent.mkdir(parents=True, exist_ok=True)
    crypto = _try_import_cryptography()
    if crypto:
        serialization, Ed25519PrivateKey, _ = crypto
        priv = Ed25519PrivateKey.generate()
        pem = priv.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
        raw_pub = priv.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
        out_private.write_bytes(pem)
    else:
        _run_openssl(["genpkey", "-algorithm", "ED25519", "-out", str(out_private)])
        der_pub = _run_openssl(["pkey", "-in", str(out_private), "-pubout", "-outform", "DER"])
        # SubjectPublicKeyInfo DER for Ed25519 is 44 bytes: 12-byte ASN.1 header + 32-byte raw key
        if len(der_pub) < 32:
            raise RuntimeError("Unexpected Ed25519 public key DER length")
        raw_pub = der_pub[-32:]

    pub_b64 = base64.b64encode(raw_pub).decode("ascii")
    if out_public:
        out_public.parent.mkdir(parents=True, exist_ok=True)
        out_public.write_text(pub_b64 + "\n", encoding="utf-8")
    return pub_b64


def sign_payload(private_key_path: Path, payload: dict[str, Any]) -> str:
    payload_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    payload_b64 = b64url_encode(payload_bytes)
    signing_input = f"{PREFIX}.{payload_b64}".encode("ascii")

    crypto = _try_import_cryptography()
    if crypto:
        serialization, _, _ = crypto
        priv = serialization.load_pem_private_key(private_key_path.read_bytes(), password=None)
        sig = priv.sign(signing_input)
    else:
        with tempfile.TemporaryDirectory() as td:
            in_file = Path(td) / "msg.bin"
            sig_file = Path(td) / "sig.bin"
            in_file.write_bytes(signing_input)
            _run_openssl(
                [
                    "pkeyutl",
                    "-sign",
                    "-inkey",
                    str(private_key_path),
                    "-rawin",
                    "-in",
                    str(in_file),
                    "-out",
                    str(sig_file),
                ]
            )
            sig = sig_file.read_bytes()

    if len(sig) != 64:
        raise RuntimeError(f"Expected 64-byte Ed25519 signature, got {len(sig)}")
    return f"{PREFIX}.{payload_b64}.{b64url_encode(sig)}"


def verify_token(public_key_b64: str, raw_token: str) -> dict[str, Any]:
    compact = "".join(raw_token.split())
    parts = compact.split(".")
    if len(parts) != 3 or parts[0] != PREFIX:
        raise ValueError(f"Invalid license token format (expected {PREFIX}.<payload>.<sig>)")
    payload_b64, sig_b64 = parts[1], parts[2]
    signing_input = f"{PREFIX}.{payload_b64}".encode("ascii")
    sig = b64url_decode(sig_b64)
    raw_pub = base64.b64decode(public_key_b64.strip())
    if len(raw_pub) != 32:
        raise ValueError(f"Expected 32-byte Ed25519 public key, got {len(raw_pub)}")

    crypto = _try_import_cryptography()
    if crypto:
        _, _, Ed25519PublicKey = crypto
        pub = Ed25519PublicKey.from_public_bytes(raw_pub)
        pub.verify(sig, signing_input)
    else:
        # Wrap raw 32-byte Ed25519 public key into 44-byte SPKI DER header
        spki_der = bytes.fromhex("302a300506032b6570032100") + raw_pub
        with tempfile.TemporaryDirectory() as td:
            pub_file = Path(td) / "pub.der"
            msg_file = Path(td) / "msg.bin"
            sig_file = Path(td) / "sig.bin"
            pub_file.write_bytes(spki_der)
            msg_file.write_bytes(signing_input)
            sig_file.write_bytes(sig)
            _run_openssl(
                [
                    "pkeyutl",
                    "-verify",
                    "-pubin",
                    "-keyform",
                    "DER",
                    "-inkey",
                    str(pub_file),
                    "-rawin",
                    "-in",
                    str(msg_file),
                    "-sigfile",
                    str(sig_file),
                ]
            )

    return json.loads(b64url_decode(payload_b64).decode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(description="ArcShell Ed25519 Commercial License CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_kg = sub.add_parser("keygen", help="Generate an offline Ed25519 signing keypair")
    p_kg.add_argument("--out-private", type=Path, required=True)
    p_kg.add_argument("--out-public", type=Path)

    p_sign = sub.add_parser("sign", help="Issue a signed commercial license token")
    p_sign.add_argument("--private-key", type=Path, required=True)
    p_sign.add_argument("--license-id", required=True)
    p_sign.add_argument("--order-id", default="", help="Optional payment order number for audit/revocation")
    p_sign.add_argument("--edition", choices=["pro", "team", "enterprise"], required=True)
    p_sign.add_argument("--licensee", required=True)
    p_sign.add_argument("--email", default="")
    p_sign.add_argument("--seats", type=int, default=1)
    p_sign.add_argument("--days", type=int, default=365, help="Validity in days (0 = perpetual)")
    p_sign.add_argument("--machine", default="", help="Optional machine fingerprint (AS-XXXX-...)")
    p_sign.add_argument("--features", default="commercial-use,mcp-pro")
    p_sign.add_argument("--out", type=Path, help="Optional file path to write .lic token")

    p_ver = sub.add_parser("verify", help="Verify a commercial license token offline")
    p_ver.add_argument("--public-key", required=True, help="32-byte Ed25519 public key (base64)")
    p_ver.add_argument("--token", required=True)

    args = parser.parse_args()

    if args.cmd == "keygen":
        pub_b64 = keygen(args.out_private, args.out_public)
        print(f"Private key written to: {args.out_private}  (KEEP SECRET — NEVER COMMIT TO GIT)")
        print(f"Public key (set as GitHub Secret ARCSHELL_LICENSE_PUBKEY_B64):\n{pub_b64}")
        return 0

    if args.cmd == "sign":
        now = int(time.time())
        payload: dict[str, Any] = {
            "licenseId": args.license_id,
            "orderId": args.order_id.strip() or None,
            "edition": args.edition,
            "licensee": args.licensee,
            "email": args.email,
            "seats": args.seats,
            "issuedAt": now,
            "expiresAt": None if args.days <= 0 else now + args.days * 86400,
            "machineFingerprint": args.machine.strip() or None,
            "features": [f.strip() for f in args.features.split(",") if f.strip()],
        }
        token = sign_payload(args.private_key, payload)
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(token + "\n", encoding="utf-8")
            print(f"Signed license written to: {args.out}")
        print(token)
        return 0

    if args.cmd == "verify":
        payload = verify_token(args.public_key, args.token)
        print("VALID ED25519 COMMERCIAL LICENSE:")
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())

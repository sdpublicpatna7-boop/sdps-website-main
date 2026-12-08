#!/usr/bin/env python3
"""
SDPS WhatsApp Marketing — Bulk Sender from Excel / CSV via Baileys microservice.

Features:
- Reads .xlsx, .xls, and .csv contact spreadsheets.
- Auto-detects Phone and Name columns with smart fuzzy matching.
- Robust phone number cleaning (handles Excel floats .0, scientific notation, +91, leading 0s).
- Deduplicates phone numbers while preserving spreadsheet order.
- Supports message personalization using `{name}` placeholder.
- Supports image or video media attachments.
- Paces sends with a configurable inter-message delay (default 2s) to prevent bans.
- Dry-run mode for previewing contact parsing before launching.
- Test mode to send a verification message to your own number.
- Live progress polling until completion.

Usage:
    # 1. Preview Excel contacts without sending:
    python3 scripts/send_bulk_excel_whatsapp.py --file contacts.xlsx --dry-run

    # 2. Test message on a single number:
    python3 scripts/send_bulk_excel_whatsapp.py --file contacts.xlsx --message "Hello {name}, your pass is ready!" --test 9955190262

    # 3. Launch full bulk campaign:
    python3 scripts/send_bulk_excel_whatsapp.py --file contacts.xlsx --message "Dear {name}, join us for Navrang 2026!" --attachment poster.jpg

    # 4. Custom column names and custom delay (3 seconds):
    python3 scripts/send_bulk_excel_whatsapp.py --file students.xlsx --phone-col "Mobile No" --name-col "Student Name" --message "Welcome {name}" --delay 3000
"""

import os
import sys
import io
import re
import time
import base64
import argparse
import mimetypes
from typing import Optional, List, Dict, Any

# Ensure third-party libraries
try:
    import pandas as pd
except ImportError:
    print("Error: pandas is required. Install it using: pip install pandas openpyxl")
    sys.exit(1)

try:
    import requests
except ImportError:
    import urllib.request
    import urllib.error
    import json
    requests = None


# ── Configuration & Environment ───────────────────────────────────────────────

def load_env_values() -> Dict[str, str]:
    """Find and parse backend/.env or whatsapp-service/.env for secrets and URLs."""
    env_paths = [
        os.path.join(os.path.dirname(__file__), "..", "backend", ".env"),
        os.path.join(os.path.dirname(__file__), "..", "whatsapp-service", ".env"),
        os.path.join(os.getcwd(), "backend", ".env"),
        os.path.join(os.getcwd(), "whatsapp-service", ".env"),
        ".env"
    ]
    env_vars = {}
    for p in env_paths:
        if os.path.isfile(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    for line in f:
                        line = line.strip()
                        if line and not line.startswith("#") and "=" in line:
                            k, v = line.split("=", 1)
                            env_vars[k.strip()] = v.strip().strip('"').strip("'")
            except Exception:
                pass
    return env_vars


# ── Phone Number Normalization ────────────────────────────────────────────────

def clean_phone_number(val: Any) -> Optional[str]:
    """
    Cleans phone numbers extracted from Excel/CSV:
    - Strips scientific notation (e.g. 9.95519E+09)
    - Strips float decimal tails (e.g. 9955190262.0)
    - Strips non-digit formatting characters (+, -, spaces, parentheses)
    - Normalizes 10-digit Indian numbers and prefixes
    """
    if val is None or pd.isna(val):
        return None
    s = str(val).strip()
    if not s or s.lower() in ("nan", "none", "null"):
        return None

    # Handle scientific notation
    if "e" in s.lower():
        try:
            s = str(int(float(s)))
        except Exception:
            pass

    # Handle float representation (e.g., 9955190262.0)
    if "." in s:
        parts = s.split(".")
        if len(parts) == 2 and parts[1] in ("0", "00"):
            s = parts[0]

    # Keep digits only
    digits = re.sub(r"\D", "", s)
    if not digits:
        return None

    # Standardize Indian formats
    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    if len(digits) == 12 and digits.startswith("91"):
        digits = digits[2:]

    if len(digits) == 10:
        return digits
    elif 10 <= len(digits) <= 15:
        return digits

    return None


# ── Spreadsheet Parser ────────────────────────────────────────────────────────

def parse_spreadsheet(file_path: str, phone_col: Optional[str] = None, name_col: Optional[str] = None):
    if not os.path.exists(file_path):
        raise FileNotFoundError(f"File not found: {file_path}")

    ext = os.path.splitext(file_path)[1].lower()
    if ext == ".csv":
        try:
            df = pd.read_csv(file_path, dtype=str, encoding="utf-8-sig")
        except UnicodeDecodeError:
            df = pd.read_csv(file_path, dtype=str, encoding="latin-1")
    elif ext in (".xlsx", ".xls"):
        df = pd.read_excel(file_path, dtype=str)
    else:
        raise ValueError(f"Unsupported file format: {ext}. Please provide .xlsx, .xls, or .csv")

    if df.empty:
        return {"columns": [], "contacts": [], "total_rows": 0, "duplicates": 0, "invalid": 0}

    # Handle banner/title row
    unnamed = [c for c in df.columns if str(c).startswith("Unnamed:")]
    if len(unnamed) >= len(df.columns) * 0.5 and len(df) > 0:
        first_row = df.iloc[0].tolist()
        non_empty = [c for c in first_row if pd.notna(c) and str(c).strip()]
        if len(non_empty) >= 2:
            df.columns = [str(c).strip() if pd.notna(c) else f"Col_{i+1}" for i, c in enumerate(first_row)]
            df = df.iloc[1:].reset_index(drop=True)

    raw_columns = [str(c).strip() for c in df.columns]
    headers_lower = [c.lower() for c in raw_columns]

    def find_column_idx(requested: Optional[str], candidates: List[str]) -> Optional[int]:
        if requested:
            req_clean = requested.strip().lower()
            for i, h in enumerate(headers_lower):
                if h == req_clean:
                    return i
            for i, h in enumerate(headers_lower):
                if req_clean in h:
                    return i

        for cand in candidates:
            cand_norm = cand.replace("_", " ").strip()
            for i, h in enumerate(headers_lower):
                if h.replace("_", " ").strip() == cand_norm:
                    return i

        for cand in candidates:
            cand_norm = cand.replace("_", " ").strip()
            for i, h in enumerate(headers_lower):
                if cand_norm in h.replace("_", " ").strip():
                    if cand_norm == "name" and any(k in h for k in ("father", "mother", "parent", "guardian", "school")):
                        continue
                    return i
        return None

    p_idx = find_column_idx(phone_col, [
        "phone", "mobile", "contact", "whatsapp", "contact no", "mobile no",
        "phone number", "mobile number", "contact number", "parent mobile",
        "father mobile", "cell", "tel", "wa", "whatsapp number", "phone_no", "contact_no"
    ])
    n_idx = find_column_idx(name_col, [
        "name", "student name", "student_name", "candidate name", "full name",
        "contact name", "customer name", "parent name", "father name", "person name"
    ])

    # Fallback heuristic: check column content
    if p_idx is None:
        sample_rows = df.head(20)
        best_match_idx = None
        best_match_ratio = 0.0
        for ci in range(len(raw_columns)):
            valid_in_col = 0
            total_tested = 0
            for val in sample_rows.iloc[:, ci]:
                if pd.notna(val) and str(val).strip():
                    total_tested += 1
                    digits = re.sub(r"\D", "", str(val))
                    if 10 <= len(digits) <= 15:
                        valid_in_col += 1
            if total_tested > 0:
                ratio = valid_in_col / total_tested
                if ratio > best_match_ratio and ratio >= 0.5:
                    best_match_ratio = ratio
                    best_match_idx = ci
        if best_match_idx is not None:
            p_idx = best_match_idx

    detected_phone_header = raw_columns[p_idx] if p_idx is not None else None
    detected_name_header = raw_columns[n_idx] if n_idx is not None else None

    valid_contacts = []
    seen_phones = set()
    preview = []
    invalid_count = 0
    duplicate_count = 0

    for row_idx in range(len(df)):
        row = df.iloc[row_idx].tolist()

        def get_cell(ci):
            if ci is None or ci >= len(row):
                return ""
            v = row[ci]
            return "" if pd.isna(v) or v is None else str(v).strip()

        if not any(pd.notna(c) and str(c).strip() for c in row):
            continue

        raw_phone = get_cell(p_idx) if p_idx is not None else ""
        name_val = get_cell(n_idx) if n_idx is not None else ""

        if not raw_phone:
            invalid_count += 1
            continue

        clean_phone = clean_phone_number(raw_phone)
        if not clean_phone:
            invalid_count += 1
            continue

        is_dup = clean_phone in seen_phones
        seen_phones.add(clean_phone)

        if is_dup:
            duplicate_count += 1
        else:
            valid_contacts.append({"phone": clean_phone, "name": name_val, "row": row_idx + 2})

        if len(preview) < 8:
            preview.append({
                "row": row_idx + 2,
                "name": name_val,
                "phone": clean_phone,
                "raw": raw_phone,
                "is_dup": is_dup
            })

    return {
        "columns": raw_columns,
        "phone_col": detected_phone_header,
        "name_col": detected_name_header,
        "total_rows": len(df),
        "valid_count": len(valid_contacts) + duplicate_count,
        "unique_count": len(valid_contacts),
        "duplicate_count": duplicate_count,
        "invalid_count": invalid_count,
        "preview": preview,
        "contacts": valid_contacts
    }


# ── HTTP API Client ───────────────────────────────────────────────────────────

def call_api(url: str, method: str = "GET", headers: Optional[Dict] = None, json_data: Optional[Dict] = None):
    headers = headers or {}
    if requests is not None:
        if method.upper() == "GET":
            r = requests.get(url, headers=headers, timeout=30)
        else:
            r = requests.post(url, headers=headers, json=json_data, timeout=30)
        return r.status_code, r.json() if r.content else {}
    else:
        # Standard library urllib fallback
        req = urllib.request.Request(url, headers=headers, method=method.upper())
        if json_data is not None:
            data_bytes = json.dumps(json_data).encode("utf-8")
            req.add_header("Content-Type", "application/json")
        else:
            data_bytes = None
        try:
            with urllib.request.urlopen(req, data=data_bytes, timeout=30) as resp:
                status = resp.status
                body = resp.read().decode("utf-8")
                return status, json.loads(body) if body else {}
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8")
            try:
                parsed = json.loads(body)
            except Exception:
                parsed = {"error": body or str(e)}
            return e.code, parsed


# ── CLI Interface ─────────────────────────────────────────────────────────────

def main():
    parser = argparse.ArgumentParser(
        description="Send bulk WhatsApp messages to contacts in an Excel/CSV file using Baileys microservice.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__
    )
    parser.add_argument("--file", "-f", help="Path to Excel (.xlsx, .xls) or CSV file with contacts.")
    parser.add_argument("--message", "-m", help="Message text. Supports {name} placeholder.")
    parser.add_argument("--attachment", "-a", help="Path to optional image or video file.")
    parser.add_argument("--phone-col", help="Column name in sheet to use for Phone numbers (auto-detected if omitted).")
    parser.add_argument("--name-col", help="Column name in sheet to use for Name (auto-detected if omitted).")
    parser.add_argument("--delay", type=int, default=2000, help="Inter-message delay in milliseconds (default: 2000 ms).")
    parser.add_argument("--test", help="Phone number to send a single test message to before full campaign.")
    parser.add_argument("--dry-run", action="store_true", help="Parse file and show contact preview without sending.")
    parser.add_argument("--service-url", help="Baileys WhatsApp service URL (default: http://localhost:3001).")
    parser.add_argument("--secret", help="WA_API_SECRET for service authentication.")

    args = parser.parse_args()

    # Load defaults from .env
    env = load_env_values()
    service_url = args.service_url or env.get("WA_SERVICE_URL") or "http://localhost:3001"
    secret = args.secret or env.get("WA_API_SECRET") or ""

    # Normalize service URL (strip trailing slash)
    service_url = service_url.rstrip("/")

    print("\n" + "=" * 65)
    print("  🚀 SDPS WHATSAPP BULK EXCEL MESSENGER (BAILEYS MICROSERVICE)")
    print("=" * 65)

    headers = {"X-WA-Secret": secret} if secret else {}

    # Check Baileys service connection status (unless dry-run)
    if not args.dry_run:
        print(f"\n[1/4] Checking WhatsApp microservice status at {service_url}...")
        try:
            status_code, status_data = call_api(f"{service_url}/status", method="GET", headers=headers)
            if status_code != 200:
                print(f"❌ Failed to reach microservice (HTTP {status_code}): {status_data}")
                sys.exit(1)
            if not status_data.get("connected"):
                print("❌ WhatsApp is NOT connected on the microservice!")
                print("   Please link your device via QR code in the Admin panel or microservice first.")
                sys.exit(1)
            user_info = status_data.get("user") or {}
            user_phone = user_info.get("id", "Unknown").split(":")[0].replace("@s.whatsapp.net", "")
            print(f"✅ WhatsApp Connected! Linked Account: +{user_phone}")
        except Exception as e:
            print(f"❌ Error connecting to {service_url}: {e}")
            print("   Ensure the Node.js microservice (`whatsapp-service`) is running.")
            sys.exit(1)
    else:
        print(f"\n[1/4] Running in Dry-Run mode (Spreadsheet inspection only)...")

    if not args.file and not args.test:
        print("\n❌ Error: Please specify a contacts file with --file <path> or a test number with --test <number>.")
        sys.exit(1)

    # Parse Excel / CSV contacts
    contacts = []
    if args.file:
        print(f"\n[2/4] Parsing contacts spreadsheet: {args.file}...")
        try:
            stats = parse_spreadsheet(args.file, phone_col=args.phone_col, name_col=args.name_col)
        except Exception as e:
            print(f"❌ Failed to parse {args.file}: {e}")
            sys.exit(1)

        print(f"   • Columns Detected : {', '.join(stats['columns'])}")
        print(f"   • Phone Column     : '{stats['phone_col'] or 'NOT DETECTED'}'")
        print(f"   • Name Column      : '{stats['name_col'] or 'NOT DETECTED'}'")
        print(f"   • Total Rows       : {stats['total_rows']}")
        print(f"   • Valid Contacts   : {stats['valid_count']} ({stats['unique_count']} unique, {stats['duplicate_count']} duplicates skipped)")
        print(f"   • Invalid Rows     : {stats['invalid_count']}")

        if not stats["phone_col"]:
            print("❌ Error: Could not detect a Phone column in your spreadsheet.")
            print("   Please specify it explicitly with: --phone-col \"ColumnName\"")
            sys.exit(1)

        if stats["unique_count"] == 0:
            print("❌ Error: No valid phone numbers found in the spreadsheet.")
            sys.exit(1)

        print("\n   Sample Contacts Preview:")
        print("   " + "-" * 58)
        print(f"   {'Row':<5} | {'Phone':<13} | {'Name':<20} | Status")
        print("   " + "-" * 58)
        for p in stats["preview"]:
            status_tag = "Duplicate" if p["is_dup"] else "Ready"
            print(f"   {p['row']:<5} | {p['phone']:<13} | {p['name'][:18]:<20} | {status_tag}")
        print("   " + "-" * 58)

        contacts = stats["contacts"]

    # Handle Media Attachment
    media_payload = {}
    if args.attachment:
        if not os.path.isfile(args.attachment):
            print(f"❌ Attachment file not found: {args.attachment}")
            sys.exit(1)
        mime, _ = mimetypes.guess_type(args.attachment)
        media_type = "image" if (mime and mime.startswith("image/")) else ("video" if (mime and mime.startswith("video/")) else None)
        if not media_type:
            print(f"❌ Unsupported attachment format: {mime}. Only images and videos are supported.")
            sys.exit(1)
        with open(args.attachment, "rb") as af:
            raw_media = af.read()
        media_payload = {
            "mediaBase64": base64.b64encode(raw_media).decode("ascii"),
            "mediaMime": mime or "image/jpeg",
            "mediaType": media_type
        }
        print(f"\n📎 Media Attachment Attached: {os.path.basename(args.attachment)} ({media_type}, {len(raw_media)/1024:.1f} KB)")

    # Dry-run exit
    if args.dry_run:
        print("\n🔎 Dry-run complete. No messages were sent.")
        sys.exit(0)

    # Message verification
    message_text = args.message or ""
    if not message_text.strip() and not media_payload:
        print("\n❌ Error: Please provide a message text with --message or an attachment with --attachment.")
        sys.exit(1)

    # Test Mode
    if args.test:
        test_phone = clean_phone_number(args.test)
        if not test_phone:
            print(f"❌ Invalid test number: {args.test}")
            sys.exit(1)
        sample_name = contacts[0]["name"] if contacts else "Valued Recipient"
        sample_msg = message_text.replace("{name}", sample_name)
        print(f"\n[3/4] 🧪 Sending test message to: {test_phone}...")
        test_payload = {"phone": test_phone, "message": sample_msg, **media_payload}
        status_code, resp = call_api(f"{service_url}/send-text", method="POST", headers=headers, json_data=test_payload)
        if status_code == 200 and resp.get("success", True):
            print(f"✅ Test message delivered to {test_phone}! Check WhatsApp to verify.")
        else:
            print(f"❌ Test send failed (HTTP {status_code}): {resp}")
        if not contacts:
            sys.exit(0)

    # Confirm Launch
    print(f"\n[3/4] Campaign Summary:")
    print(f"   • Total Recipients : {len(contacts)}")
    print(f"   • Pacing Delay     : {args.delay / 1000:.1f} seconds between messages")
    print(f"   • Estimated Time   : ~{(len(contacts) * args.delay) / 60000:.1f} minutes")
    print(f"   • Message Preview  : \"{(message_text[:80] + '...') if len(message_text) > 80 else message_text}\"")

    try:
        confirm = input("\n👉 Start bulk campaign now? [y/N]: ").strip().lower()
        if confirm not in ("y", "yes"):
            print("Operation aborted by user.")
            sys.exit(0)
    except KeyboardInterrupt:
        print("\nAborted.")
        sys.exit(0)

    # Launch Campaign
    print(f"\n[4/4] 🚀 Launching campaign for {len(contacts)} contacts...")
    bulk_payload = {
        "contacts": [{"phone": c["phone"], "name": c["name"]} for c in contacts],
        "message": message_text,
        "delayMs": args.delay,
        **media_payload
    }
    status_code, resp = call_api(f"{service_url}/send-bulk", method="POST", headers=headers, json_data=bulk_payload)
    if status_code != 200:
        print(f"❌ Failed to start campaign (HTTP {status_code}): {resp}")
        sys.exit(1)

    print("✅ Campaign initiated on the Baileys service! Monitoring progress...\n")

    # Monitor Progress
    start_time = time.time()
    try:
        while True:
            time.sleep(2)
            _, status_data = call_api(f"{service_url}/status", method="GET", headers=headers)
            progress = status_data.get("bulkProgress") or {}
            running = progress.get("running", False)
            sent = progress.get("sent", 0)
            failed = progress.get("failed", 0)
            total = progress.get("total", len(contacts))
            done = sent + failed
            percent = (done / total * 100) if total else 0
            elapsed = time.time() - start_time

            sys.stdout.write(f"\r📊 Progress: {done}/{total} ({percent:.1f}%) | ✓ Sent: {sent} | ✗ Failed: {failed} | Time: {elapsed:.0f}s")
            sys.stdout.flush()

            if not running and done >= total:
                break
            if not running and total > 0 and done > 0:
                break
    except KeyboardInterrupt:
        print("\n⚠️ Interrupted! Sending stop command to microservice...")
        call_api(f"{service_url}/stop-bulk", method="POST", headers=headers, json_data={})
        print("Campaign stop requested.")
        sys.exit(0)

    print("\n\n" + "=" * 65)
    print(f"  🎉 CAMPAIGN FINISHED!")
    print(f"  Total: {total} | Successfully Sent: {sent} | Failed: {failed}")
    if progress.get("errors"):
        print("\n  Errors encountered:")
        for err in progress["errors"][:10]:
            print(f"   • {err}")
    print("=" * 65 + "\n")


if __name__ == "__main__":
    main()

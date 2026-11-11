"""Read-only production credential check. Never prints config or API payloads."""
import http.client
import json
import os
import re
import ssl
import stat
import sys


def main():
    path = "/opt/singulfit/backend/.env.asaas"
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "r", encoding="utf-8") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600 or info.st_uid != 0:
            raise ValueError("unsafe config permissions")
        text = source.read(65537)
    if len(text) > 65536:
        raise ValueError("config too large")
    values = {}
    for line in text.splitlines():
        match = re.fullmatch(r"([A-Z][A-Z0-9_]*)='([^']*)'", line)
        if not match:
            raise ValueError("invalid private config")
        values[match[1]] = match[2]
    if values.get("ASAAS_ENVIRONMENT") != "PRODUCTION" or values.get("ASAAS_PRODUCTION_ENABLED") != "true":
        raise ValueError("production gate missing")
    key = values.get("ASAAS_API_KEY", "")
    if not key.startswith("$aact_prod_"):
        raise ValueError("wrong environment key")
    connection = http.client.HTTPSConnection("api.asaas.com", timeout=15, context=ssl.create_default_context())
    try:
        connection.request("GET", "/v3/webhooks?limit=1", headers={"access_token": key, "User-Agent": "SingulFit-Credentials-Check/1.0"})
        response = connection.getresponse()
        if response.status != 200:
            print("ASAAS_CREDENTIALS_CHECK_HTTP_" + str(response.status))
            return 1
        data = json.loads(response.read(65536))
        if not isinstance(data, dict) or not isinstance(data.get("data"), list):
            raise ValueError("invalid provider response")
        print("ASAAS_PRODUCTION_CREDENTIALS_VALID")
        return 0
    finally:
        connection.close()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        print("ASAAS_CREDENTIALS_CHECK_FAILED_NO_SECRETS_SHOWN")
        sys.exit(1)

#!/usr/bin/env python3
"""Deploy web/dist to Cloudflare Pages project 'drop-world' (direct upload).

Uses the already-connected custom Cloudflare connector credential flow;
no token is read or stored here. Creates the Pages project if missing.
"""
import base64, json, mimetypes, os, subprocess, sys
import urllib.request, urllib.error
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response

ACCOUNT = "dba9657f762f0db6cda298d7b084b545"
DIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dist")
API = "https://api.cloudflare.com/client/v4"
MIME = {".wasm": "application/wasm", ".html": "text/html; charset=utf-8"}


def call(method, path, body=None, jwt=None, form=None, ctype=None):
    data = form
    headers = {}
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    if ctype:
        headers["Content-Type"] = ctype
    req = urllib.request.Request(API + path, data=data, method=method, headers=headers)
    if jwt:
        req.add_header("Authorization", f"Bearer {jwt}")
    else:
        add_surrogate_to_request(req, "custom.cloudflare",
                                 allowed_hosts=["api.cloudflare.com"])
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return read_json_response(r)
    except urllib.error.HTTPError as e:
        print(method, path, "HTTP", e.code, e.read().decode()[:1200])
        return None


def ensure_project(name):
    chk = call("GET", f"/accounts/{ACCOUNT}/pages/projects/{name}")
    if chk and chk.get("success"):
        print("project exists", name, chk["result"].get("subdomain"))
        return name
    res = call("POST", f"/accounts/{ACCOUNT}/pages/projects",
               {"name": name, "production_branch": "main"})
    if res and res.get("success"):
        print("created", name, res["result"].get("subdomain"))
        return name
    return None


project = ensure_project("drop-world") or ensure_project("drop-world-game")
if not project:
    sys.exit("could not create/find Pages project")

files = []
for root, _, names in os.walk(DIST):
    for n in names:
        full = os.path.join(root, n)
        files.append(("/" + os.path.relpath(full, DIST), full))
hashes = json.loads(subprocess.check_output(
    ["node", os.path.expanduser("~/workspace/tools/shot/hash.mjs"), DIST]))
manifest = {rel: hashes[rel] for rel, _ in files}
print("manifest", manifest)

tok = call("GET", f"/accounts/{ACCOUNT}/pages/projects/{project}/upload-token")
jwt = tok["result"]["jwt"]
missing = call("POST", "/pages/assets/check-missing",
               {"hashes": list(manifest.values())}, jwt=jwt)
need = set((missing or {}).get("result") or manifest.values())
payload = []
for rel, full in files:
    if manifest[rel] not in need:
        continue
    ext = os.path.splitext(full)[1]
    payload.append({
        "key": manifest[rel],
        "value": base64.b64encode(open(full, "rb").read()).decode(),
        "metadata": {"contentType": MIME.get(ext)
                     or mimetypes.guess_type(full)[0] or "application/octet-stream"},
        "base64": True,
    })
if payload:
    print("upload", call("POST", "/pages/assets/upload", payload, jwt=jwt))
call("POST", "/pages/assets/upsert-hashes",
     {"hashes": list(manifest.values())}, jwt=jwt)

boundary = "----dropworldboundary"
form = b""
for field, value in [("manifest", json.dumps(manifest)), ("branch", "main")]:
    form += (f"--{boundary}\r\nContent-Disposition: form-data; "
             f"name=\"{field}\"\r\n\r\n{value}\r\n").encode()
form += f"--{boundary}--\r\n".encode()
dep = call("POST", f"/accounts/{ACCOUNT}/pages/projects/{project}/deployments",
           form=form, ctype=f"multipart/form-data; boundary={boundary}")
if not dep or not dep.get("success"):
    sys.exit("deploy failed")
print("DEPLOYED", dep["result"].get("url"))
print("PRODUCTION", f"https://{project}.pages.dev")

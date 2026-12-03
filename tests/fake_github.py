"""Tiny in-memory stand-in for the GitHub REST API, for end-to-end tests only."""
import base64, hashlib, json, re, sys, threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

STATE = {"files": {}, "issues": [], "comments": [], "next": 1, "cid": 1}
LOCK = threading.Lock()
now = lambda: datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
USER = {"login": "hardwaremack-prog", "type": "User"}


def sha(b): return hashlib.sha1(b).hexdigest()


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def send(self, code, obj=None):
        body = json.dumps(obj).encode() if obj is not None else b""
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE")
        self.end_headers(); self.wfile.write(body)

    def do_OPTIONS(self): self.send(204)
    def do_GET(self): self.route("GET")
    def do_POST(self): self.route("POST")
    def do_PUT(self): self.route("PUT")
    def do_PATCH(self): self.route("PATCH")

    def route(self, method):
        u = urlparse(self.path); q = parse_qs(u.query); path = u.path
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n)) if n else None
        if (q.get("page") or ["1"])[0] != "1":
            return self.send(200, [])
        with LOCK:
            if path == "/user": return self.send(200, USER)
            m = re.match(r"^/repos/([^/]+/[^/]+)(/.*)?$", path)
            if not m: return self.send(404, {"message": "Not Found"})
            rest = m.group(2) or ""
            if rest == "": return self.send(200, {"full_name": m.group(1), "private": True})
            if rest.startswith("/contents/"): return self.contents(method, rest[len("/contents/"):].strip("/"), body)
            if rest == "/issues/comments": return self.send(200, STATE["comments"])
            if rest == "/issues":
                if method == "POST":
                    iss = {"number": STATE["next"], "title": body["title"], "body": body.get("body", ""), "state": "open",
                           "labels": [{"name": l} for l in body.get("labels", [])], "assignees": [{"login": a} for a in body.get("assignees", [])],
                           "user": dict(USER) if "monitor" not in self.headers.get("User-Agent", "") else {"login": "github-actions[bot]", "type": "Bot"},
                           "created_at": now(), "updated_at": now(), "closed_at": None, "comments": 0, "html_url": f"https://github.com/{m.group(1)}/issues/{STATE['next']}"}
                    STATE["next"] += 1; STATE["issues"].append(iss); return self.send(201, iss)
                st = (q.get("state") or ["open"])[0]; want = [l for l in (q.get("labels") or [""])[0].split(",") if l]
                out = [i for i in STATE["issues"] if (st == "all" or i["state"] == st) and all(w in [x["name"] for x in i["labels"]] for w in want)]
                return self.send(200, sorted(out, key=lambda i: -i["number"]))
            mi = re.match(r"^/issues/(\d+)(/comments|/labels)?$", rest)
            if mi:
                iss = next((i for i in STATE["issues"] if i["number"] == int(mi.group(1))), None)
                if not iss: return self.send(404, {"message": "Not Found"})
                if mi.group(2) == "/comments":
                    if method == "POST":
                        c = {"id": STATE["cid"], "body": body["body"], "created_at": now(), "issue_url": f"https://api.github.com/repos/{m.group(1)}/issues/{iss['number']}",
                             "user": {"login": "github-actions[bot]", "type": "Bot"} if "monitor" in self.headers.get("User-Agent", "") else dict(USER)}
                        STATE["cid"] += 1; STATE["comments"].append(c); iss["comments"] += 1; return self.send(201, c)
                    return self.send(200, [c for c in STATE["comments"] if c["issue_url"].endswith(f"/issues/{iss['number']}")])
                if mi.group(2) == "/labels":
                    names = [x["name"] for x in iss["labels"]]
                    iss["labels"] += [{"name": l} for l in body["labels"] if l not in names]; return self.send(200, iss["labels"])
                if method == "PATCH":
                    if "labels" in body: iss["labels"] = [{"name": l} for l in body["labels"]]
                    if "assignees" in body: iss["assignees"] = [{"login": a} for a in body["assignees"]]
                    if "state" in body:
                        iss["state"] = body["state"]; iss["closed_at"] = now() if body["state"] == "closed" else None
                    iss["updated_at"] = now()
                return self.send(200, iss)
            return self.send(404, {"message": "Not Found"})

    def contents(self, method, p, body):
        files = STATE["files"]
        if method == "PUT":
            raw = base64.b64decode(body["content"])
            if p in files and body.get("sha") != sha(files[p]): return self.send(409, {"message": "sha mismatch"})
            if p not in files and body.get("sha"): return self.send(422, {"message": "sha given for new file"})
            files[p] = raw; return self.send(200, {"content": {"path": p, "sha": sha(raw)}})
        if p in files:
            return self.send(200, {"type": "file", "name": p.split("/")[-1], "path": p, "sha": sha(files[p]), "content": base64.b64encode(files[p]).decode()})
        kids = {}
        for f in files:
            if f.startswith(p + "/"):
                name = f[len(p) + 1:].split("/")[0]; full = f"{p}/{name}"
                kids[name] = {"name": name, "path": full, "type": "file" if full in files else "dir", "sha": sha(files[full]) if full in files else ""}
        return self.send(200, list(kids.values())) if kids else self.send(404, {"message": "Not Found"})


def seed(root):
    import os
    for d, _, fs in os.walk(root):
        for f in fs:
            full = os.path.join(d, f); rel = os.path.relpath(full, root)
            if rel.startswith(".github") or f == ".gitkeep": continue
            STATE["files"][rel] = open(full, "rb").read()


if __name__ == "__main__":
    seed(sys.argv[1]); port = int(sys.argv[2])
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()

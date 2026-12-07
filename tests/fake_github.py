"""In-memory stand-in for the parts of the GitHub REST API OpsBeacon uses (tests only).

Supports: an empty repo, Contents API (get/put/delete), Git Data API (refs, commits,
trees with inline content and deletions), Issues + comments + labels, Actions workflow
runs + dispatch. Blob SHAs are real git blob SHA-1s so "is this file up to date" checks work.
"""
import base64, hashlib, json, re, sys, threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

now = lambda: datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
USER = {"login": "CharlesPhillips3", "name": "Charles", "type": "User"}
BOT = {"login": "github-actions[bot]", "type": "Bot"}
LOCK = threading.Lock()


def blob_sha(b):
    return hashlib.sha1(b"blob %d\0" % len(b) + b).hexdigest()


class Repo:
    def __init__(self):
        self.head = None          # commit sha
        self.commits = {}         # sha -> {"files": {path: bytes}, "parents": [...], "message": str}
        self.trees = {}           # sha -> {path: bytes}
        self.issues, self.comments, self.labels, self.runs, self.dispatches = [], [], [], [], []
        self.next_issue, self.next_comment = 1, 1

    @property
    def files(self):
        return self.commits[self.head]["files"] if self.head else {}

    def commit(self, files, message, parents=None):
        snap = dict(files)
        sha = hashlib.sha1(json.dumps({k: blob_sha(v) for k, v in sorted(snap.items())}).encode() + message.encode() + str(len(self.commits)).encode()).hexdigest()
        tree = hashlib.sha1(("tree" + sha).encode()).hexdigest()
        self.trees[tree] = snap
        self.commits[sha] = {"files": snap, "tree": tree, "parents": parents if parents is not None else ([self.head] if self.head else []), "message": message}
        return sha


R = Repo()


def seed(root):
    import os
    files = {}
    for d, _, fs in os.walk(root):
        for f in fs:
            full = os.path.join(d, f); rel = os.path.relpath(full, root).replace(os.sep, "/")
            if "__pycache__" in rel: continue
            files[rel] = open(full, "rb").read()
    R.head = R.commit(files, "seed")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def send(self, code, obj=None):
        body = json.dumps(obj).encode() if obj is not None else b""
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE")
        self.send_header("Access-Control-Expose-Headers", "x-ratelimit-remaining, x-ratelimit-limit, x-ratelimit-reset")
        self.send_header("x-ratelimit-remaining", "4900"); self.send_header("x-ratelimit-limit", "5000"); self.send_header("x-ratelimit-reset", "9999999999")
        self.end_headers(); self.wfile.write(body)

    def do_OPTIONS(self): self.send(204)
    def do_GET(self): self.route("GET")
    def do_POST(self): self.route("POST")
    def do_PUT(self): self.route("PUT")
    def do_PATCH(self): self.route("PATCH")
    def do_DELETE(self): self.route("DELETE")

    def who(self):
        return BOT if "monitor" in self.headers.get("User-Agent", "") else dict(USER)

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
            full, rest = m.group(1), m.group(2) or ""
            if rest == "": return self.send(200, {"full_name": full, "private": True, "default_branch": "main", "size": 1 if R.head else 0})
            if rest.startswith("/contents"): return self.contents(method, rest[len("/contents"):].strip("/"), body)
            if rest.startswith("/git/"): return self.git(method, rest[len("/git/"):], body, q)
            if rest.startswith("/actions/"): return self.actions(method, rest, body)
            if rest == "/labels":
                if method == "POST":
                    if any(l["name"] == body["name"] for l in R.labels): return self.send(422, {"message": "Validation Failed: already_exists"})
                    R.labels.append(body); return self.send(201, body)
                return self.send(200, R.labels)
            if rest == "/issues/comments": return self.send(200, sorted(R.comments, key=lambda c: c["created_at"], reverse=(q.get("direction") or [""])[0] == "desc"))
            if rest == "/issues":
                if method == "POST":
                    iss = {"number": R.next_issue, "title": body["title"], "body": body.get("body", ""), "state": "open",
                           "labels": [{"name": l} for l in body.get("labels", [])], "assignees": [{"login": a} for a in body.get("assignees", [])],
                           "user": self.who(), "created_at": now(), "updated_at": now(), "closed_at": None, "comments": 0,
                           "html_url": f"https://github.com/{full}/issues/{R.next_issue}"}
                    R.next_issue += 1; R.issues.append(iss); return self.send(201, iss)
                st = (q.get("state") or ["open"])[0]; want = [l for l in (q.get("labels") or [""])[0].split(",") if l]
                out = [i for i in R.issues if (st == "all" or i["state"] == st) and all(w in [x["name"] for x in i["labels"]] for w in want)]
                return self.send(200, sorted(out, key=lambda i: -i["number"]))
            mi = re.match(r"^/issues/(\d+)(/comments|/labels)?$", rest)
            if mi:
                iss = next((i for i in R.issues if i["number"] == int(mi.group(1))), None)
                if not iss: return self.send(404, {"message": "Not Found"})
                if mi.group(2) == "/comments":
                    if method == "POST":
                        c = {"id": R.next_comment, "body": body["body"], "created_at": now(), "updated_at": now(),
                             "issue_url": f"https://api.github.com/repos/{full}/issues/{iss['number']}", "user": self.who()}
                        R.next_comment += 1; R.comments.append(c); iss["comments"] += 1; iss["updated_at"] = now(); return self.send(201, c)
                    return self.send(200, [c for c in R.comments if c["issue_url"].endswith(f"/issues/{iss['number']}")])
                if mi.group(2) == "/labels":
                    names = [x["name"] for x in iss["labels"]]
                    iss["labels"] += [{"name": l} for l in body["labels"] if l not in names]; return self.send(200, iss["labels"])
                if method == "PATCH":
                    for k in ("title", "body"):
                        if k in body: iss[k] = body[k]
                    if "labels" in body: iss["labels"] = [{"name": l} for l in body["labels"]]
                    if "assignees" in body: iss["assignees"] = [{"login": a} for a in body["assignees"]]
                    if "state" in body:
                        if body["state"] == "closed" and iss["state"] != "closed": iss["closed_at"] = now()
                        if body["state"] == "open": iss["closed_at"] = None
                        iss["state"] = body["state"]
                    iss["updated_at"] = now()
                return self.send(200, iss)
            return self.send(404, {"message": "Not Found"})

    # ---------------- contents
    def contents(self, method, p, body):
        files = R.files
        if method in ("PUT", "DELETE"):
            if p in files and body.get("sha") != blob_sha(files[p]): return self.send(409, {"message": "sha mismatch"})
            if method == "PUT" and p not in files and body.get("sha"): return self.send(422, {"message": "sha given for new file"})
            new = dict(files)
            if method == "DELETE":
                if p not in files: return self.send(404, {"message": "Not Found"})
                del new[p]
            else:
                new[p] = base64.b64decode(body["content"])
            R.head = R.commit(new, body.get("message", ""))
            return self.send(200, {"content": None if method == "DELETE" else {"path": p, "sha": blob_sha(new[p])}, "commit": {"sha": R.head}})
        if not R.head: return self.send(404, {"message": "This repository is empty."})
        if p in files:
            return self.send(200, {"type": "file", "name": p.split("/")[-1], "path": p, "sha": blob_sha(files[p]), "content": base64.b64encode(files[p]).decode()})
        kids = {}
        prefix = p + "/" if p else ""
        for f in files:
            if f.startswith(prefix):
                name = f[len(prefix):].split("/")[0]; fullp = prefix + name
                kids[name] = {"name": name, "path": fullp, "type": "file" if fullp in files else "dir", "sha": blob_sha(files[fullp]) if fullp in files else ""}
        return self.send(200, list(kids.values())) if kids or not p else self.send(404, {"message": "Not Found"})

    # ---------------- git data API
    def git(self, method, rest, body, q):
        if not R.head: return self.send(409, {"message": "Git Repository is empty."})
        if rest in ("ref/heads/main", "refs/heads/main"):
            if method == "PATCH":
                c = R.commits.get(body["sha"])
                if not c or (c["parents"] and c["parents"][0] != R.head): return self.send(422, {"message": "Update is not a fast forward"})
                R.head = body["sha"]
            return self.send(200, {"ref": "refs/heads/main", "object": {"sha": R.head, "type": "commit"}})
        mc = re.match(r"^commits/([0-9a-f]+)$", rest)
        if mc and method == "GET":
            c = R.commits.get(mc.group(1))
            return self.send(200, {"sha": mc.group(1), "tree": {"sha": c["tree"]}}) if c else self.send(404, {"message": "Not Found"})
        if rest == "trees" and method == "POST":
            base = dict(R.trees.get(body.get("base_tree"), {}))
            for t in body["tree"]:
                if t.get("sha", "x") is None:
                    if t["path"] not in base: return self.send(422, {"message": f"tree.path {t['path']} does not exist"})
                    del base[t["path"]]
                else:
                    base[t["path"]] = t["content"].encode()
            sha = hashlib.sha1(json.dumps({k: blob_sha(v) for k, v in sorted(base.items())}).encode()).hexdigest()
            R.trees[sha] = base
            return self.send(201, {"sha": sha})
        if rest == "commits" and method == "POST":
            snap = R.trees[body["tree"]]
            sha = R.commit(snap, body["message"], parents=body.get("parents", []))
            return self.send(201, {"sha": sha})
        mt = re.match(r"^trees/(\w+)$", rest)
        if mt and method == "GET":
            return self.send(200, {"tree": [{"path": p, "type": "blob", "sha": blob_sha(b)} for p, b in sorted(R.files.items())], "truncated": False})
        return self.send(404, {"message": "Not Found"})

    # ---------------- actions
    def actions(self, method, rest, body):
        if not re.match(r"^/actions/workflows/monitor\.yml/(runs|dispatches)$", rest): return self.send(404, {"message": "Not Found"})
        if ".github/workflows/monitor.yml" not in R.files: return self.send(404, {"message": "Not Found"})
        if rest.endswith("dispatches"):
            R.dispatches.append(body)
            R.runs.insert(0, {"id": len(R.runs) + 1, "status": "completed", "conclusion": "success", "created_at": now(), "html_url": "https://example.test/run"})
            return self.send(204)
        return self.send(200, {"total_count": len(R.runs), "workflow_runs": R.runs[:1]})


def serve(port, seed_dir=None):
    if seed_dir: seed(seed_dir)
    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[2] != "-": seed(sys.argv[2])
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()

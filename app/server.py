"""HTTP server and REST API for GioCalendar (stdlib only)."""

from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import os
import re
import sys
import threading
import time
import traceback
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from app import db
    from app.kroger import KrogerError, KrogerService
    from app.store import ApiError, Store
else:
    from . import db
    from .kroger import KrogerError, KrogerService
    from .store import ApiError, Store

STATIC_DIR = Path(__file__).resolve().parent / "static"
COOKIE_NAME = "giocalendar_session"
SESSION_DAYS = 30
MAX_BODY = 2 * 1024 * 1024

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": (
        "default-src 'self'; img-src 'self' data: blob: https://www.themealdb.com; "
        "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; "
        "font-src 'self' data:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    ),
}


class Auth:
    def __init__(self):
        self.password = os.environ.get("APP_PASSWORD", "")
        self.required = bool(self.password)
        secret_env = os.environ.get("APP_SECRET", "")
        material = (secret_env + "|" + self.password if secret_env else self.password).encode("utf-8")
        self.secret = hashlib.sha256(b"giocalendar-session|" + material).digest()
        self._failures: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def check_password(self, candidate: str) -> bool:
        return hmac.compare_digest(candidate.encode("utf-8"), self.password.encode("utf-8"))

    def issue_token(self) -> str:
        expiry = str(int(time.time()) + SESSION_DAYS * 86400)
        signature = hmac.new(self.secret, expiry.encode("utf-8"), hashlib.sha256).hexdigest()
        return f"{expiry}.{signature}"

    def verify_token(self, token: str | None) -> bool:
        if not token or "." not in token:
            return False
        expiry, signature = token.rsplit(".", 1)
        if not expiry.isdigit() or int(expiry) < int(time.time()):
            return False
        expected = hmac.new(self.secret, expiry.encode("utf-8"), hashlib.sha256).hexdigest()
        return hmac.compare_digest(signature, expected)

    def is_authenticated(self, handler: BaseHTTPRequestHandler) -> bool:
        if not self.required:
            return True
        token = handler.cookies.get(COOKIE_NAME) if hasattr(handler, "cookies") else None
        return self.verify_token(token)

    def too_many_attempts(self, ip: str) -> bool:
        cutoff = time.time() - 600
        with self._lock:
            attempts = [t for t in self._failures.get(ip, []) if t > cutoff]
            self._failures[ip] = attempts
            return len(attempts) >= 10

    def record_failure(self, ip: str) -> None:
        with self._lock:
            self._failures.setdefault(ip, []).append(time.time())

    def clear_failures(self, ip: str) -> None:
        with self._lock:
            self._failures.pop(ip, None)


class GioCalendarServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, handler, store: Store | None = None, auth: Auth | None = None):
        self.store = store or Store()
        self.auth = auth or Auth()
        self.kroger = KrogerService()
        super().__init__(address, handler)


class Handler(BaseHTTPRequestHandler):
    server: GioCalendarServer
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # quieter logs, one concise line per request
        if os.environ.get("GIOCALENDAR_LOG", "1") != "0":
            sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    # --------------------------------------------------------------- base helpers
    def _parse_cookies(self):
        self.cookies: dict[str, str] = {}
        raw = self.headers.get("Cookie", "")
        if raw:
            jar = SimpleCookie()
            try:
                jar.load(raw)
                self.cookies = {key: morsel.value for key, morsel in jar.items()}
            except Exception:
                self.cookies = {}

    def _send(
        self,
        status: int,
        body: bytes,
        content_type: str,
        *,
        headers: dict[str, str] | None = None,
        cache_control: str = "no-store",
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache_control)
        for key, value in SECURITY_HEADERS.items():
            self.send_header(key, value)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _json(self, status: int, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send(status, body, "application/json; charset=utf-8")

    def _error(self, status: int, message: str) -> None:
        self._json(status, {"error": message})

    def _read_json(self) -> dict:
        length_header = self.headers.get("Content-Length", "0")
        try:
            length = int(length_header)
        except ValueError as exc:
            raise ApiError("Invalid Content-Length.") from exc
        if length > MAX_BODY:
            raise ApiError("Request body is too large.", 413)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise ApiError("Request body must be valid JSON.") from exc
        if not isinstance(data, dict):
            raise ApiError("Request body must be a JSON object.")
        return data

    # ------------------------------------------------------------------- methods
    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def do_PUT(self):
        self._handle("PUT")

    def do_DELETE(self):
        self._handle("DELETE")

    def do_HEAD(self):
        self._handle("GET")

    def _handle(self, method: str) -> None:
        self._parse_cookies()
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        query = parse_qs(parsed.query)
        if path.startswith("/api/"):
            self._handle_api(method, path, query)
        elif method == "GET":
            self._handle_static(path)
        else:
            self._error(404, "Not found.")

    # ----------------------------------------------------------------------- API
    def _handle_api(self, method: str, path: str, query: dict) -> None:
        try:
            body = self._read_json() if method in ("POST", "PUT") and path not in ("/api/logout",) else {}
            if path == "/api/health":
                if method != "GET":
                    raise ApiError("Method not allowed.", 405)
                self._json(200, {"ok": True, "app": "giocalendar"})
                return

            if path == "/api/auth/status":
                if method != "GET":
                    raise ApiError("Method not allowed.", 405)
                self._json(
                    200,
                    {
                        "required": self.server.auth.required,
                        "authenticated": self.server.auth.is_authenticated(self),
                    },
                )
                return

            if path == "/api/login":
                if method != "POST":
                    raise ApiError("Method not allowed.", 405)
                self._login(body)
                return

            if path == "/api/logout":
                if method != "POST":
                    raise ApiError("Method not allowed.", 405)
                self._logout()
                return

            if path == "/api/kroger/callback":
                if method != "GET":
                    raise ApiError("Method not allowed.", 405)
                self._kroger_callback(query)
                return

            if not self.server.auth.is_authenticated(self):
                raise ApiError("Please sign in to continue.", 401)

            self._route_api(method, path, query, body)
        except KrogerError as exc:
            self._error(exc.status, exc.message)
        except ApiError as exc:
            self._error(exc.status, exc.message)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            traceback.print_exc()
            try:
                self._error(500, "Something went wrong on the server.")
            except Exception:
                pass

    def _login(self, body: dict) -> None:
        auth = self.server.auth
        if not auth.required:
            self._json(200, {"ok": True, "required": False})
            return
        ip = self.client_address[0] if self.client_address else "unknown"
        if auth.too_many_attempts(ip):
            raise ApiError("Too many attempts. Please wait a few minutes and try again.", 429)
        password = str(body.get("password", ""))
        if not auth.check_password(password):
            auth.record_failure(ip)
            time.sleep(0.35)
            raise ApiError("Incorrect password.", 401)
        auth.clear_failures(ip)
        token = auth.issue_token()
        body_bytes = json.dumps({"ok": True, "required": True}).encode("utf-8")
        self._send(
            200,
            body_bytes,
            "application/json; charset=utf-8",
            headers={
                "Set-Cookie": f"{COOKIE_NAME}={token}; Path=/; Max-Age={SESSION_DAYS * 86400}; "
                f"HttpOnly; SameSite=Lax"
            },
        )

    def _logout(self) -> None:
        body = json.dumps({"ok": True}).encode("utf-8")
        self._send(
            200,
            body,
            "application/json; charset=utf-8",
            headers={"Set-Cookie": f"{COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax"},
        )

    # ---------------------------------------------------------------- Kroger OAuth
    def _default_kroger_redirect(self) -> str:
        proto = self.headers.get("X-Forwarded-Proto", "http").split(",")[0].strip() or "http"
        host = self.headers.get("Host", "").strip() or "localhost"
        return f"{proto}://{host}/api/kroger/callback"

    def _kroger_callback(self, query: dict) -> None:
        def q(name: str):
            values = query.get(name)
            return values[0] if values else None

        ok = False
        message = ""
        try:
            if q("error"):
                raise KrogerError(q("error_description") or "Kroger access was cancelled.")
            self.server.kroger.complete_auth(q("code"), q("state"))
            ok = True
        except KrogerError as exc:
            message = exc.message
        except Exception:
            traceback.print_exc()
            message = "Something went wrong while connecting Kroger."
        if ok:
            target = "/?kroger=connected"
        else:
            target = "/?kroger=error&message=" + quote((message or "Kroger connection failed.")[:300])
        self._send(302, b"", "text/plain; charset=utf-8", headers={"Location": target})

    def _route_kroger(self, method: str, path: str, query: dict, body: dict) -> None:
        def q(name: str, default=None):
            values = query.get(name)
            return values[0] if values else default

        kroger = self.server.kroger
        default_redirect = self._default_kroger_redirect()
        if path == "/api/kroger/status" and method == "GET":
            self._json(200, kroger.status(default_redirect))
            return
        if path == "/api/kroger/config":
            if method == "PUT":
                self._json(200, kroger.save_config(body, default_redirect))
            elif method == "DELETE":
                self._json(200, kroger.remove_config(default_redirect))
            else:
                raise ApiError("Method not allowed.", 405)
            return
        if path == "/api/kroger/stores/search" and method == "POST":
            self._json(200, kroger.search_stores(body))
            return
        if path == "/api/kroger/store" and method == "POST":
            self._json(200, kroger.select_store(body, default_redirect))
            return
        if path == "/api/kroger/auth/url" and method == "POST":
            self._json(200, kroger.start_auth(default_redirect))
            return
        if path == "/api/kroger/cart" and method == "DELETE":
            self._json(200, kroger.disconnect_cart(default_redirect))
            return
        if path == "/api/kroger/grocery" and method == "GET":
            self._json(200, kroger.grocery_state(default_redirect))
            return
        if path == "/api/kroger/matches/sync" and method == "POST":
            self._json(200, kroger.sync_matches(body, default_redirect))
            return
        if path == "/api/kroger/products" and method == "GET":
            self._json(
                200,
                kroger.search_products_for_match({"q": q("q"), "groceryItemId": q("groceryItemId")}),
            )
            return
        match = re.fullmatch(r"/api/kroger/matches/(\d+)", path)
        if match:
            item_id = int(match.group(1))
            if method == "POST":
                self._json(200, kroger.select_match(item_id, body, default_redirect))
            elif method == "DELETE":
                self._json(200, kroger.remove_match(item_id, default_redirect))
            else:
                raise ApiError("Method not allowed.", 405)
            return
        if path == "/api/kroger/cart/add" and method == "POST":
            self._json(200, kroger.add_matched_to_cart(body, default_redirect))
            return
        raise ApiError("Not found.", 404)

    def _route_api(self, method: str, path: str, query: dict, body: dict) -> None:
        store = self.server.store

        def q(name: str, default=None):
            values = query.get(name)
            return values[0] if values else default

        if path == "/api/logout" and method == "POST":
            self._logout()
            return

        if path == "/api/bootstrap" and method == "GET":
            self._json(
                200,
                {
                    "settings": store.get_settings(),
                    "tags": store.list_tags(),
                    "people": store.list_people(),
                },
            )
            return

        if path.startswith("/api/kroger/"):
            self._route_kroger(method, path, query, body)
            return

        if path == "/api/geo/search" and method == "GET":
            self._json(200, store.search_places(q("q")))
            return

        if path == "/api/mealdb/search" and method == "GET":
            self._json(200, store.mealdb_search(q("q")))
            return

        if path == "/api/mealdb/lookup" and method == "GET":
            self._json(200, store.mealdb_lookup(q("id")))
            return

        if path == "/api/mealdb/random" and method == "GET":
            self._json(200, store.mealdb_random())
            return

        if path == "/api/mealdb/import" and method == "POST":
            self._json(200, store.mealdb_import(body.get("id")))
            return

        if path == "/api/people":
            if method == "GET":
                self._json(200, store.list_people())
            elif method == "POST":
                self._json(201, store.create_person(body))
            else:
                raise ApiError("Method not allowed.", 405)
            return

        match = re.fullmatch(r"/api/people/(\d+)", path)
        if match:
            person_id = int(match.group(1))
            if method == "PUT":
                self._json(200, store.update_person(person_id, body))
            elif method == "DELETE":
                store.delete_person(person_id)
                self._json(200, {"ok": True})
            else:
                raise ApiError("Method not allowed.", 405)
            return

        if path == "/api/settings":
            if method == "GET":
                self._json(200, store.get_settings())
            elif method == "PUT":
                self._json(200, store.update_settings(body))
            else:
                raise ApiError("Method not allowed.", 405)
            return

        if path == "/api/tags":
            if method == "GET":
                self._json(200, store.list_tags())
            elif method == "POST":
                self._json(201, store.create_tag(body))
            else:
                raise ApiError("Method not allowed.", 405)
            return

        match = re.fullmatch(r"/api/tags/(\d+)", path)
        if match:
            tag_id = int(match.group(1))
            if method == "PUT":
                self._json(200, store.update_tag(tag_id, body))
            elif method == "DELETE":
                store.delete_tag(tag_id)
                self._json(200, {"ok": True})
            else:
                raise ApiError("Method not allowed.", 405)
            return

        if path == "/api/events":
            if method == "GET":
                self._json(200, store.list_events())
            elif method == "POST":
                self._json(201, store.create_event(body))
            else:
                raise ApiError("Method not allowed.", 405)
            return

        match = re.fullmatch(r"/api/events/(\d+)", path)
        if match:
            event_id = int(match.group(1))
            if method == "PUT":
                self._json(200, store.update_event(event_id, body))
            elif method == "DELETE":
                store.delete_event(event_id, q("occurrenceStart"))
                self._json(200, {"ok": True})
            else:
                raise ApiError("Method not allowed.", 405)
            return

        if path == "/api/calendar" and method == "GET":
            self._json(200, store.get_calendar(q("start"), q("end")))
            return

        if path == "/api/recipes":
            if method == "GET":
                self._json(200, store.list_recipes())
            elif method == "POST":
                self._json(201, store.create_recipe(body))
            else:
                raise ApiError("Method not allowed.", 405)
            return

        match = re.fullmatch(r"/api/recipes/(\d+)", path)
        if match:
            recipe_id = int(match.group(1))
            if method == "PUT":
                self._json(200, store.update_recipe(recipe_id, body))
            elif method == "DELETE":
                store.delete_recipe(recipe_id)
                self._json(200, {"ok": True})
            else:
                raise ApiError("Method not allowed.", 405)
            return

        if path == "/api/meal-plans":
            if method == "GET":
                self._json(200, store.list_meal_plans(q("start"), q("end")))
            elif method == "POST":
                self._json(201, store.create_meal_plan(body))
            else:
                raise ApiError("Method not allowed.", 405)
            return

        match = re.fullmatch(r"/api/meal-plans/(\d+)", path)
        if match:
            meal_id = int(match.group(1))
            if method == "PUT":
                self._json(200, store.update_meal_plan(meal_id, body))
            elif method == "DELETE":
                store.delete_meal_plan(meal_id)
                self._json(200, {"ok": True})
            else:
                raise ApiError("Method not allowed.", 405)
            return

        if path == "/api/grocery/from-recipe" and method == "POST":
            self._json(201, store.add_recipe_to_grocery(body.get("recipeId"), body.get("multiplier", 1)))
            return

        if path == "/api/grocery/clear-checked" and method == "POST":
            self._json(200, store.clear_checked_grocery())
            return

        if path == "/api/grocery/check-all" and method == "POST":
            self._json(200, store.check_all_grocery())
            return

        if path == "/api/grocery/clear-all" and method == "POST":
            self._json(200, store.clear_all_grocery())
            return

        if path == "/api/grocery":
            if method == "GET":
                self._json(200, store.list_grocery())
            elif method == "POST":
                self._json(201, store.create_grocery_item(body))
            else:
                raise ApiError("Method not allowed.", 405)
            return

        match = re.fullmatch(r"/api/grocery/(\d+)", path)
        if match:
            item_id = int(match.group(1))
            if method == "PUT":
                self._json(200, store.update_grocery_item(item_id, body))
            elif method == "DELETE":
                store.delete_grocery_item(item_id)
                self._json(200, {"ok": True})
            else:
                raise ApiError("Method not allowed.", 405)
            return

        if path == "/api/subscriptions/sync-all" and method == "POST":
            self._json(200, store.sync_all())
            return

        if path == "/api/subscriptions":
            if method == "GET":
                self._json(200, store.list_subscriptions())
            elif method == "POST":
                self._json(201, store.create_subscription(body))
            else:
                raise ApiError("Method not allowed.", 405)
            return

        match = re.fullmatch(r"/api/subscriptions/(\d+)/sync", path)
        if match:
            if method != "POST":
                raise ApiError("Method not allowed.", 405)
            self._json(200, store.sync_subscription(int(match.group(1))))
            return

        match = re.fullmatch(r"/api/subscriptions/(\d+)", path)
        if match:
            sub_id = int(match.group(1))
            if method == "PUT":
                self._json(200, store.update_subscription(sub_id, body))
            elif method == "DELETE":
                store.delete_subscription(sub_id)
                self._json(200, {"ok": True})
            else:
                raise ApiError("Method not allowed.", 405)
            return

        if path == "/api/export.ics" and method == "GET":
            ics = store.export_ics()
            self._send(
                200,
                ics.encode("utf-8"),
                "text/calendar; charset=utf-8",
                headers={"Content-Disposition": 'attachment; filename="giocalendar.ics"'},
            )
            return

        raise ApiError("Not found.", 404)

    # -------------------------------------------------------------------- static
    def _handle_static(self, path: str) -> None:
        rel = path.lstrip("/") or "index.html"
        try:
            target = (STATIC_DIR / rel).resolve()
        except Exception:
            self._send(404, b"Not found", "text/plain; charset=utf-8")
            return
        if STATIC_DIR.resolve() not in target.parents and target != STATIC_DIR.resolve():
            self._send(404, b"Not found", "text/plain; charset=utf-8")
            return
        if not target.is_file():
            # Unknown non-asset path: serve the single-page app shell.
            if "." not in Path(rel).name:
                target = STATIC_DIR / "index.html"
            else:
                self._send(404, b"Not found", "text/plain; charset=utf-8")
                return
        if not target.is_file():
            self._send(404, b"Not found", "text/plain; charset=utf-8")
            return
        suffix = target.suffix.lower()
        content_type = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".mjs": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".svg": "image/svg+xml",
            ".json": "application/json; charset=utf-8",
            ".png": "image/png",
            ".ico": "image/x-icon",
            ".webmanifest": "application/manifest+json",
        }.get(suffix) or mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        try:
            data = target.read_bytes()
        except OSError:
            self._send(404, b"Not found", "text/plain; charset=utf-8")
            return
        cache = "no-cache" if suffix in (".html", ".js", ".css") else "public, max-age=86400"
        self._send(200, data, content_type, cache_control=cache)


def sync_loop(store: Store, interval_minutes: int, stop_event: threading.Event) -> None:
    # Give the server a moment to start before doing the initial refresh.
    if stop_event.wait(1.0):
        return
    while not stop_event.is_set():
        try:
            store.sync_all()
        except Exception:
            traceback.print_exc()
        if stop_event.wait(max(60.0, interval_minutes * 60.0)):
            break


def create_server(
    host: str = "127.0.0.1",
    port: int = 8080,
    store: Store | None = None,
    auth: Auth | None = None,
) -> GioCalendarServer:
    return GioCalendarServer((host, port), Handler, store=store, auth=auth)


def main() -> None:
    db.init_db()
    host = os.environ.get("HOST", "0.0.0.0")
    try:
        port = int(os.environ.get("PORT", "8080"))
    except ValueError:
        port = 8080
    interval = int(os.environ.get("SYNC_INTERVAL_MINUTES", "30") or "30")
    server = create_server(host, port)
    stop_event = threading.Event()
    sync_thread = threading.Thread(
        target=sync_loop, args=(server.store, interval, stop_event), daemon=True, name="giocalendar-sync"
    )
    sync_thread.start()
    print(f"GioCalendar is running on http://localhost:{port} (data: {db.db_path()})", flush=True)
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        stop_event.set()
        server.server_close()


if __name__ == "__main__":
    main()

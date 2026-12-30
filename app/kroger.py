"""Optional Kroger integration for GioCalendar.

Everything Kroger-specific lives in this module: OAuth, store lookup, product
matching, price estimates, and cart adding. It keeps its own SQLite tables so it
can be removed later by deleting this module and the small hooks in server.py,
static/js/kroger.js, and static/kroger.css.
"""

from __future__ import annotations

import base64
import json
import math
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from . import db

API_BASE = "https://api.kroger.com/v1"
AUTHORIZE_URL = f"{API_BASE}/connect/oauth2/authorize"
TOKEN_URL = f"{API_BASE}/connect/oauth2/token"
PRODUCT_SCOPE = "product.compact"
CART_SCOPE = "cart.basic:write"
CART_MODALITIES = ("PICKUP", "DELIVERY")
MATCH_THRESHOLD = 0.6
MATCH_LIMIT = 5


class KrogerError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.message = message
        self.status = status


KROGER_SCHEMA = """
CREATE TABLE IF NOT EXISTS kroger_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    client_id TEXT NOT NULL DEFAULT '',
    client_secret TEXT NOT NULL DEFAULT '',
    redirect_uri TEXT NOT NULL DEFAULT '',
    store_json TEXT NOT NULL DEFAULT '',
    cart_modality TEXT NOT NULL DEFAULT 'PICKUP',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kroger_tokens (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    access_token TEXT NOT NULL,
    refresh_token TEXT NOT NULL DEFAULT '',
    expires_at REAL NOT NULL,
    connected_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kroger_oauth_states (
    state TEXT PRIMARY KEY,
    redirect_uri TEXT NOT NULL,
    created_at REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS kroger_matches (
    grocery_item_id INTEGER PRIMARY KEY REFERENCES grocery_items(id) ON DELETE CASCADE,
    location_id TEXT NOT NULL,
    upc TEXT NOT NULL,
    product_id TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    brand TEXT NOT NULL DEFAULT '',
    size TEXT NOT NULL DEFAULT '',
    regular_price REAL,
    promo_price REAL,
    unit_price REAL,
    aisle TEXT NOT NULL DEFAULT '',
    stock_level TEXT NOT NULL DEFAULT '',
    product_page_url TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    packages INTEGER NOT NULL DEFAULT 1,
    line_total REAL,
    score REAL NOT NULL DEFAULT 0,
    is_manual INTEGER NOT NULL DEFAULT 0,
    grocery_name TEXT NOT NULL DEFAULT '',
    grocery_quantity REAL,
    grocery_unit TEXT NOT NULL DEFAULT '',
    matched_at TEXT NOT NULL
);
"""


# --------------------------------------------------------------------- helpers


def _to_float(value) -> float | None:
    if value in (None, ""):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return number


def _clean_text(value, max_len: int = 200) -> str:
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    return text[:max_len]


def _basic_header(client_id: str, client_secret: str) -> str:
    token = base64.b64encode(f"{client_id}:{client_secret}".encode("utf-8")).decode("ascii")
    return f"Basic {token}"


def _error_detail(payload) -> str:
    if isinstance(payload, str):
        return payload[:200]
    if not isinstance(payload, dict):
        return ""
    errors = payload.get("errors")
    if isinstance(errors, dict):
        for key in ("error_description", "reason", "error", "message"):
            value = errors.get(key)
            if value:
                return str(value)[:200]
    for key in ("error_description", "reason", "error", "message"):
        value = payload.get(key)
        if value:
            return str(value)[:200]
    return ""


def _http_json(url: str, *, method: str = "GET", headers: dict | None = None, body=None, form=None, timeout: int = 15):
    """Perform an HTTP request against Kroger and return (status, parsed JSON)."""
    request_headers = {
        "Accept": "application/json",
        "User-Agent": "GioCalendar/1.0 (self-hosted Kroger integration)",
    }
    if headers:
        request_headers.update(headers)
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        request_headers["Content-Type"] = "application/json"
    elif form is not None:
        data = urllib.parse.urlencode(form).encode("utf-8")
        request_headers["Content-Type"] = "application/x-www-form-urlencoded"
    request = urllib.request.Request(url, data=data, method=method, headers=request_headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read(8 * 1024 * 1024 + 1)
            status = response.status
    except urllib.error.HTTPError as exc:
        status = exc.code
        try:
            raw = exc.read(1024 * 1024)
        except Exception:
            raw = b""
        exc.close()
    except Exception as exc:
        raise KrogerError(f"Could not reach Kroger: {exc}", 502) from None
    if len(raw) > 8 * 1024 * 1024:
        raise KrogerError("Kroger returned a response that was too large.", 502)
    if not raw:
        return status, None
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        payload = None
    return status, payload


def _api_error(status: int, payload, context: str = "request") -> KrogerError:
    detail = _error_detail(payload)
    if context == "token":
        if status in (400, 401, 403):
            suffix = f" ({detail})" if detail else ""
            return KrogerError(
                f"Kroger rejected the client ID or secret. Check your credentials in Settings.{suffix}", 400
            )
        if status == 429:
            return KrogerError("Kroger rate limit reached. Try again later.", 429)
        return KrogerError(f"Kroger authorization failed (HTTP {status}).", 502)
    if status in (401, 403):
        return KrogerError(
            "Kroger authorization failed. Check that Products, Locations, and Cart APIs are enabled for your app.",
            400,
        )
    if status == 429:
        return KrogerError("Kroger rate limit reached. Try again later.", 429)
    if status == 404:
        return KrogerError("That item was not found at Kroger.", 404)
    if detail:
        return KrogerError(f"Kroger request failed: {detail}", 502)
    return KrogerError(f"Kroger returned HTTP {status}.", 502)


# -------------------------------------------------------------- product parsing

WEIGHT_UNITS = {
    "g": 1.0, "gram": 1.0, "grams": 1.0,
    "kg": 1000.0, "kilogram": 1000.0, "kilograms": 1000.0,
    "oz": 28.3495, "ounce": 28.3495, "ounces": 28.3495,
    "lb": 453.592, "lbs": 453.592, "pound": 453.592, "pounds": 453.592,
}
VOLUME_UNITS = {
    "ml": 1.0, "milliliter": 1.0, "milliliters": 1.0,
    "l": 1000.0, "liter": 1000.0, "liters": 1000.0, "litre": 1000.0, "litres": 1000.0,
    "tsp": 4.92892, "teaspoon": 4.92892, "teaspoons": 4.92892,
    "tbsp": 14.7868, "tablespoon": 14.7868, "tablespoons": 14.7868,
    "fl oz": 29.5735, "fluid ounce": 29.5735, "fluid ounces": 29.5735,
    "cup": 236.588, "cups": 236.588,
    "pt": 473.176, "pint": 473.176, "pints": 473.176,
    "qt": 946.353, "quart": 946.353, "quarts": 946.353,
    "gal": 3785.41, "gallon": 3785.41, "gallons": 3785.41,
}
COUNT_UNITS = {
    "each": 1.0, "ea": 1.0, "ct": 1.0, "count": 1.0, "counts": 1.0,
    "pc": 1.0, "pcs": 1.0, "piece": 1.0, "pieces": 1.0, "unit": 1.0, "units": 1.0,
    "dozen": 12.0, "doz": 12.0, "pk": 1.0, "pack": 1.0, "packs": 1.0,
    "package": 1.0, "packages": 1.0, "pkg": 1.0,
    "clove": 1.0, "cloves": 1.0, "slice": 1.0, "slices": 1.0,
}
CONTAINER_UNITS = {
    "can", "cans", "bottle", "bottles", "jar", "jars", "box", "boxes", "bag", "bags",
    "loaf", "loaves", "bunch", "bunches", "head", "heads", "stick", "sticks",
    "carton", "cartons", "tub", "tubs", "pouch", "pouches", "packet", "packets",
}

# Words that usually signal a different product form than a plain grocery item.
# They are penalized only when the grocery name itself doesn't ask for them.
AVOID_TOKENS = frozenset(
    {
        "deli", "lunchmeat", "sliced", "thin", "seasoned", "rotisserie", "cooked",
        "breaded", "fried", "frozen", "snack", "chips", "candy", "cookie", "cereal",
        "drink", "drinkable", "beverage", "soda", "juice", "bar", "ice", "mix", "kit",
        "instant", "ramen", "spread", "dip", "dressing", "marinade", "flavor", "flavored",
        "sweet", "chocolate", "vanilla", "strawberry", "blueberry", "raspberry", "cherry",
        "peach", "mango", "honey", "maple", "caramel", "cinnamon",
    }
)


def _unit_info(unit_text) -> tuple[float, str] | None:
    key = re.sub(r"[^a-z ]", " ", str(unit_text or "").lower())
    key = re.sub(r"\s+", " ", key).strip()
    if not key:
        return None
    if key in WEIGHT_UNITS:
        return WEIGHT_UNITS[key], "weight"
    if key in VOLUME_UNITS:
        return VOLUME_UNITS[key], "volume"
    if key in COUNT_UNITS:
        return COUNT_UNITS[key], "count"
    if key in CONTAINER_UNITS:
        return 1.0, "container"
    return None


def _parse_amount_unit(text) -> tuple[float, str, float] | None:
    raw = re.sub(r"\([^)]*\)", " ", str(text or "").strip().lower().replace(",", "."))
    raw = re.sub(r"\s+", " ", raw).strip()
    if not raw:
        return None
    amount = None
    unit_text = ""
    mixed = re.match(r"^(\d+)\s+(\d+)\s*/\s*(\d+)\b\s*(.*)$", raw)
    fraction = re.match(r"^(\d+)\s*/\s*(\d+)\b\s*(.*)$", raw)
    plain = re.match(r"^(\d+(?:\.\d+)?)\s*(.*)$", raw)
    if mixed and int(mixed.group(3)) != 0:
        amount = int(mixed.group(1)) + int(mixed.group(2)) / int(mixed.group(3))
        unit_text = mixed.group(4).strip()
    elif fraction and int(fraction.group(2)) != 0:
        amount = int(fraction.group(1)) / int(fraction.group(2))
        unit_text = fraction.group(3).strip()
    elif plain:
        amount = _to_float(plain.group(1))
        unit_text = plain.group(2).strip()
    if amount is None or amount <= 0:
        return None
    if not unit_text:
        return amount, "count", 1.0
    info = _unit_info(unit_text)
    if info is None:
        return None
    factor, dimension = info
    return amount, dimension, factor


def estimate_packages(quantity, unit, size_text, sold_by: str = "") -> int:
    """Estimate how many packages of a product to buy for a grocery amount."""
    qty = _to_float(quantity)
    if qty is None or qty <= 0:
        qty = 1.0
    g_info = _unit_info(unit) if unit else None
    p_info = _parse_amount_unit(size_text)
    if g_info and p_info:
        g_factor, g_dim = g_info
        p_amount, p_dim, p_factor = p_info
        if g_dim == p_dim and p_factor > 0 and p_amount > 0:
            needed = qty * g_factor
            per_package = p_amount * p_factor
            if per_package > 0:
                return max(1, min(99, int(math.ceil(needed / per_package))))
        if g_dim == "container":
            return max(1, min(99, int(math.ceil(qty))))
    if g_info and g_info[1] == "container":
        return max(1, min(99, int(math.ceil(qty))))
    if p_info and not unit:
        p_amount, p_dim, _p_factor = p_info
        if p_dim == "count" and p_amount > 0:
            return max(1, min(99, int(math.ceil(qty / p_amount))))
    if g_info and g_info[1] == "count" and not p_info:
        return max(1, min(99, int(math.ceil(qty))))
    return 1


def _singular(token: str) -> str:
    if len(token) > 4 and token.endswith("ies"):
        return token[:-3] + "y"
    if len(token) > 4 and token.endswith("oes"):
        return token[:-2]
    if len(token) > 4 and any(token.endswith(suffix) for suffix in ("ches", "shes", "ses", "xes", "zes")):
        return token[:-2]
    if len(token) > 3 and token.endswith("s"):
        return token[:-1]
    return token


def _tokens(text) -> list[str]:
    return [_singular(token) for token in re.findall(r"[a-z0-9]+", str(text or "").lower())]


def grocery_search_term(name) -> str:
    text = re.sub(r"\([^)]*\)", " ", str(name or ""))
    text = re.sub(r"[^A-Za-z0-9\s'-]", " ", text)
    words = re.sub(r"\s+", " ", text).strip().split(" ")[:8]
    return " ".join(words).strip()[:120]


def match_score(query, product: dict) -> float:
    q_tokens = [token for token in _tokens(query) if len(token) > 1]
    if not q_tokens or not isinstance(product, dict):
        return 0.0
    categories = product.get("categories") or []
    haystack = " ".join(
        [
            str(product.get("description") or ""),
            str(product.get("brand") or ""),
            str(product.get("size") or ""),
            " ".join(str(c) for c in categories if c),
        ]
    )
    hay_tokens = set(_tokens(haystack))
    if not hay_tokens:
        return 0.0
    hits = 0.0
    for token in q_tokens:
        if token in hay_tokens:
            hits += 1.0
        elif any(len(h) >= 3 and (h.startswith(token) or token.startswith(h)) for h in hay_tokens):
            hits += 0.55
    score = hits / len(q_tokens)
    if score <= 0:
        return 0.0
    phrase = " ".join(q_tokens)
    if phrase and f" {phrase} " in f" {' '.join(_tokens(haystack))} ":
        score += 0.15
    requested = set(q_tokens)
    penalty = sum(0.2 for token in AVOID_TOKENS if token in hay_tokens and token not in requested)
    return round(max(0.0, min(score - penalty, 1.5)), 4)


def effective_price(product: dict) -> float | None:
    promo = product.get("promoPrice")
    regular = product.get("regularPrice")
    if promo is not None and promo > 0 and (regular is None or promo < regular):
        return round(promo, 2)
    if regular is not None and regular > 0:
        return round(regular, 2)
    return None


def normalize_product(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    items = raw.get("items")
    item_list = [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []
    item = item_list[0] if item_list else {}
    if len(item_list) > 1:
        for candidate in item_list:
            if isinstance(candidate.get("price"), dict) and candidate.get("size"):
                item = candidate
                break

    price = item.get("price") if isinstance(item.get("price"), dict) else None
    if not price and isinstance(raw.get("price"), dict):
        price = raw.get("price")
    if not price:
        for candidate in (item.get("nationalPrice"), raw.get("nationalPrice")):
            if isinstance(candidate, dict):
                price = candidate
                break
    price = price or {}
    regular = _to_float(price.get("regular"))
    promo = _to_float(price.get("promo"))
    if promo is not None and promo <= 0:
        promo = None
    if promo is not None and regular is not None and promo >= regular:
        promo = None
    unit_price = _to_float(price.get("promoPerUnitEstimate")) or _to_float(price.get("regularPerUnitEstimate"))

    product_id = str(raw.get("productId") or "").strip()
    upc = str(raw.get("upc") or item.get("itemId") or product_id).strip()
    if not upc:
        return None

    inventory = item.get("inventory") if isinstance(item.get("inventory"), dict) else {}
    stock_level = str(inventory.get("stockLevel") or "").strip().upper()
    fulfillment = item.get("fulfillment") if isinstance(item.get("fulfillment"), dict) else {}

    aisles = raw.get("aisleLocations")
    if not isinstance(aisles, list):
        aisles = item.get("aisleLocations") if isinstance(item.get("aisleLocations"), list) else []
    aisle = ""
    if aisles and isinstance(aisles[0], dict):
        first = aisles[0]
        aisle = str(first.get("description") or "").strip()
        if not aisle and first.get("number") not in (None, ""):
            aisle = f"Aisle {first.get('number')}"

    categories = raw.get("categories")
    if not isinstance(categories, list):
        categories = []
    categories = [str(cat) for cat in categories if cat]

    image_url = ""
    images = raw.get("images")
    if isinstance(images, list):
        for image in images:
            if not isinstance(image, dict):
                continue
            sizes = image.get("sizes")
            if not isinstance(sizes, list):
                continue
            for size in sizes:
                if isinstance(size, dict) and size.get("url"):
                    image_url = str(size["url"])
                    break
            if image_url:
                break

    page_uri = str(raw.get("productPageURI") or "").strip()
    page_url = ""
    if page_uri:
        if page_uri.startswith(("http://", "https://")):
            page_url = page_uri
        elif page_uri.startswith("/"):
            page_url = "https://www.kroger.com" + page_uri

    return {
        "upc": upc[:40],
        "productId": (product_id or upc)[:40],
        "description": _clean_text(raw.get("description") or raw.get("receiptDescription") or "Kroger product", 200),
        "brand": _clean_text(raw.get("brand"), 120),
        "size": _clean_text(item.get("size"), 80),
        "soldBy": str(item.get("soldBy") or "").strip().lower()[:40],
        "regularPrice": regular,
        "promoPrice": promo,
        "unitPrice": unit_price,
        "aisle": aisle[:80],
        "stockLevel": stock_level[:40],
        "productPageUrl": page_url[:500],
        "imageUrl": image_url[:500],
        "categories": categories[:10],
        "fulfillment": fulfillment,
    }


def normalize_store(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    location_id = str(raw.get("locationId") or "").strip()
    if not location_id:
        return None
    address = raw.get("address") if isinstance(raw.get("address"), dict) else {}
    line1 = str(address.get("addressLine1") or "").strip()
    city = str(address.get("city") or "").strip()
    state = str(address.get("state") or "").strip()
    zip_code = str(address.get("zipCode") or "").strip()
    city_state = ", ".join(part for part in (city, " ".join(part for part in (state, zip_code) if part)) if part)
    display_address = ", ".join(part for part in (line1, city_state) if part)
    geo = raw.get("geolocation") if isinstance(raw.get("geolocation"), dict) else {}
    return {
        "locationId": location_id[:16],
        "storeNumber": str(raw.get("storeNumber") or "").strip()[:40],
        "name": _clean_text(raw.get("name") or raw.get("chain") or f"Kroger {location_id}", 160),
        "chain": _clean_text(raw.get("chain"), 80),
        "address": display_address[:240],
        "city": city[:80],
        "state": state[:40],
        "zipCode": zip_code[:20],
        "phone": str(raw.get("phone") or "").strip()[:40],
        "latitude": _to_float(geo.get("latitude")),
        "longitude": _to_float(geo.get("longitude")),
    }


def build_match_row(item: dict, product: dict, location_id: str, score: float) -> dict:
    packages = estimate_packages(item.get("quantity"), item.get("unit"), product.get("size"), product.get("soldBy"))
    price = effective_price(product)
    line_total = round(price * packages, 2) if price is not None else None
    return {
        "groceryItemId": int(item["id"]),
        "locationId": location_id,
        "upc": product["upc"],
        "productId": product.get("productId") or product["upc"],
        "description": product["description"],
        "brand": product.get("brand") or "",
        "size": product.get("size") or "",
        "regularPrice": product.get("regularPrice"),
        "promoPrice": product.get("promoPrice"),
        "unitPrice": product.get("unitPrice"),
        "aisle": product.get("aisle") or "",
        "stockLevel": product.get("stockLevel") or "",
        "productPageUrl": product.get("productPageUrl") or "",
        "imageUrl": product.get("imageUrl") or "",
        "packages": packages,
        "lineTotal": line_total,
        "score": round(score, 4),
        "groceryName": _clean_text(item.get("name"), 120),
        "groceryQuantity": _to_float(item.get("quantity")),
        "groceryUnit": _clean_text(item.get("unit"), 40),
    }


def choose_best_product(products: list[dict], item: dict) -> tuple[dict | None, float]:
    term = grocery_search_term(item.get("name"))
    unit_info = _unit_info(item.get("unit")) if item.get("unit") else None
    best = None
    best_key = None
    best_score = 0.0
    for index, product in enumerate(products):
        score = match_score(term, product)
        if score < MATCH_THRESHOLD:
            continue
        available = 1 if product.get("stockLevel") != "TEMPORARILY_OUT_OF_STOCK" else 0
        has_price = 1 if effective_price(product) is not None else 0
        size_info = _parse_amount_unit(product.get("size"))
        size_bonus = 1 if unit_info and size_info and unit_info[1] == size_info[1] else 0
        key = (score, available, has_price, size_bonus, -index)
        if best_key is None or key > best_key:
            best = product
            best_key = key
            best_score = score
    return best, best_score


def build_cart_items(matches: list[dict], modality: str) -> tuple[list[dict], int]:
    """Turn stored matches into Cart API items, merging duplicate UPCs."""
    merged: dict[str, int] = {}
    for match in matches:
        upc = str(match.get("upc") or "").strip()
        if not upc:
            continue
        packages = int(match.get("packages") or 1)
        packages = max(1, min(99, packages))
        merged[upc] = min(99, merged.get(upc, 0) + packages)
    items = [{"upc": upc, "quantity": quantity, "modality": modality} for upc, quantity in merged.items()]
    return items, sum(item["quantity"] for item in items)


# --------------------------------------------------------------------- service


class KrogerService:
    def __init__(self):
        self._schema_lock = threading.Lock()
        self._schema_path: str | None = None
        self._token_lock = threading.Lock()
        self._app_token_value = ""
        self._app_token_expiry = 0.0
        self._app_token_key = ""

    # ------------------------------------------------------------------ plumbing
    def _ensure_schema(self) -> None:
        path = db.db_path()
        if self._schema_path == path:
            return
        with self._schema_lock:
            if self._schema_path == path:
                return
            with db.db() as conn:
                conn.executescript(KROGER_SCHEMA)
                columns = {row[1] for row in conn.execute("PRAGMA table_info(kroger_matches)").fetchall()}
                if "is_manual" not in columns:
                    conn.execute("ALTER TABLE kroger_matches ADD COLUMN is_manual INTEGER NOT NULL DEFAULT 0")
                conn.execute(
                    "INSERT OR IGNORE INTO kroger_config (id, updated_at) VALUES (1, ?)",
                    (db.now_iso(),),
                )
            self._schema_path = path

    def _config_row(self):
        self._ensure_schema()
        with db.db() as conn:
            row = conn.execute("SELECT * FROM kroger_config WHERE id = 1").fetchone()
            if row is None:
                conn.execute(
                    "INSERT OR IGNORE INTO kroger_config (id, updated_at) VALUES (1, ?)",
                    (db.now_iso(),),
                )
                row = conn.execute("SELECT * FROM kroger_config WHERE id = 1").fetchone()
        return row

    def _token_row(self):
        self._ensure_schema()
        with db.db() as conn:
            return conn.execute("SELECT * FROM kroger_tokens WHERE id = 1").fetchone()

    def _store_from_row(self, row) -> dict | None:
        raw = (row["store_json"] if row is not None else "") or ""
        if not raw:
            return None
        try:
            value = json.loads(raw)
        except (ValueError, TypeError):
            return None
        return value if isinstance(value, dict) and value.get("locationId") else None

    def _clear_tokens(self) -> None:
        self._ensure_schema()
        with db.db() as conn:
            conn.execute("DELETE FROM kroger_tokens WHERE id = 1")

    def _require_credentials(self):
        row = self._config_row()
        if not row["client_id"] or not row["client_secret"]:
            raise KrogerError("Add your Kroger Client ID and Client secret in Settings first.", 400)
        return row

    def _require_store(self, row=None) -> tuple[object, dict]:
        row = row or self._require_credentials()
        store = self._store_from_row(row)
        if not store:
            raise KrogerError("Choose your preferred Kroger store in Settings first.", 400)
        return row, store

    def _redirect_uri(self, row, default_redirect_uri: str = "") -> str:
        redirect = str(row["redirect_uri"] or "").strip() or str(default_redirect_uri or "").strip()
        if not redirect:
            raise KrogerError("Set the Kroger Redirect URI in Settings first.", 400)
        parsed = urllib.parse.urlparse(redirect)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise KrogerError("Kroger Redirect URI must be a valid http(s) URL.", 400)
        return redirect

    def status(self, default_redirect_uri: str = "") -> dict:
        row = self._config_row()
        store = self._store_from_row(row)
        token = self._token_row()
        redirect = str(row["redirect_uri"] or "").strip() or str(default_redirect_uri or "").strip()
        now = time.time()
        connected = bool(
            token
            and (
                (token["access_token"] and float(token["expires_at"] or 0) > now)
                or bool(token["refresh_token"])
            )
        )
        return {
            "configured": bool(row["client_id"] and row["client_secret"] and store),
            "credentialsSaved": bool(row["client_id"] and row["client_secret"]),
            "clientId": row["client_id"],
            "hasClientSecret": bool(row["client_secret"]),
            "redirectUri": redirect,
            "redirectUriIsCustom": bool(str(row["redirect_uri"] or "").strip()),
            "store": store,
            "cartConnected": connected,
            "cartConnectedAt": token["connected_at"] if token else None,
            "cartModality": row["cart_modality"] if row["cart_modality"] in CART_MODALITIES else "PICKUP",
        }

    # -------------------------------------------------------------------- config
    def save_config(self, data: dict, default_redirect_uri: str = "") -> dict:
        row = self._config_row()
        client_id = row["client_id"]
        client_secret = row["client_secret"]
        redirect_uri = row["redirect_uri"]
        cart_modality = row["cart_modality"] if row["cart_modality"] in CART_MODALITIES else "PICKUP"
        credentials_changed = False

        if "clientId" in data:
            value = re.sub(r"\s+", "", str(data.get("clientId") or ""))
            if len(value) > 200:
                raise KrogerError("Kroger Client ID is too long.", 400)
            if value != client_id:
                client_id = value
                credentials_changed = True
        if "clientSecret" in data:
            value = re.sub(r"\s+", "", str(data.get("clientSecret") or ""))
            if value:
                if len(value) > 400:
                    raise KrogerError("Kroger Client secret is too long.", 400)
                if value != client_secret:
                    client_secret = value
                    credentials_changed = True
        if "redirectUri" in data:
            value = str(data.get("redirectUri") or "").strip()
            if len(value) > 500:
                raise KrogerError("Kroger Redirect URI is too long.", 400)
            if value:
                parsed = urllib.parse.urlparse(value)
                if parsed.scheme not in ("http", "https") or not parsed.netloc:
                    raise KrogerError("Kroger Redirect URI must be a valid http(s) URL.", 400)
            redirect_uri = value
        if "cartModality" in data:
            value = str(data.get("cartModality") or "").strip().upper()
            if value not in CART_MODALITIES:
                raise KrogerError("Cart fulfillment must be PICKUP or DELIVERY.", 400)
            cart_modality = value
        if bool(client_id) != bool(client_secret):
            raise KrogerError("Enter both a Kroger Client ID and Client secret.", 400)

        with db.db() as conn:
            conn.execute(
                "UPDATE kroger_config SET client_id = ?, client_secret = ?, redirect_uri = ?, "
                "cart_modality = ?, updated_at = ? WHERE id = 1",
                (client_id, client_secret, redirect_uri, cart_modality, db.now_iso()),
            )
            if credentials_changed:
                conn.execute("DELETE FROM kroger_tokens WHERE id = 1")
                conn.execute("DELETE FROM kroger_oauth_states")
        if credentials_changed:
            with self._token_lock:
                self._app_token_value = ""
                self._app_token_expiry = 0.0
                self._app_token_key = ""
        return self.status(default_redirect_uri)

    def remove_config(self, default_redirect_uri: str = "") -> dict:
        self._ensure_schema()
        with db.db() as conn:
            conn.execute(
                "UPDATE kroger_config SET client_id = '', client_secret = '', redirect_uri = '', "
                "store_json = '', cart_modality = 'PICKUP', updated_at = ? WHERE id = 1",
                (db.now_iso(),),
            )
            conn.execute("DELETE FROM kroger_tokens WHERE id = 1")
            conn.execute("DELETE FROM kroger_oauth_states")
            conn.execute("DELETE FROM kroger_matches")
        with self._token_lock:
            self._app_token_value = ""
            self._app_token_expiry = 0.0
            self._app_token_key = ""
        return self.status(default_redirect_uri)

    # --------------------------------------------------------------------- tokens
    def _app_token(self, row, force: bool = False) -> str:
        client_id = row["client_id"]
        client_secret = row["client_secret"]
        cache_key = f"{client_id}:{client_secret}"
        now = time.time()
        with self._token_lock:
            if (
                not force
                and self._app_token_value
                and self._app_token_key == cache_key
                and self._app_token_expiry > now + 30
            ):
                return self._app_token_value
        status, payload = _http_json(
            TOKEN_URL,
            method="POST",
            headers={"Authorization": _basic_header(client_id, client_secret)},
            form={"grant_type": "client_credentials", "scope": PRODUCT_SCOPE},
        )
        if status >= 400:
            raise _api_error(status, payload, "token")
        token = str(payload.get("access_token") or "") if isinstance(payload, dict) else ""
        if not token:
            raise KrogerError("Kroger did not return an access token.", 502)
        expires_in = _to_float(payload.get("expires_in")) or 1800.0
        with self._token_lock:
            self._app_token_value = token
            self._app_token_expiry = now + expires_in
            self._app_token_key = cache_key
        return token

    def _api_call(self, row, method: str, path: str, *, query: dict | None = None, body=None):
        url = API_BASE + path
        if query:
            url += "?" + urllib.parse.urlencode(query)
        token = self._app_token(row)
        for attempt in range(2):
            status, payload = _http_json(
                url,
                method=method,
                headers={"Authorization": f"Bearer {token}"},
                body=body,
            )
            if status == 401 and attempt == 0:
                token = self._app_token(row, force=True)
                continue
            return status, payload
        return status, payload

    def _save_cart_token(self, access_token: str, refresh_token: str, expires_in: float) -> None:
        self._ensure_schema()
        expires_at = time.time() + max(60.0, expires_in)
        with db.db() as conn:
            existing = conn.execute("SELECT id FROM kroger_tokens WHERE id = 1").fetchone()
            if existing:
                conn.execute(
                    "UPDATE kroger_tokens SET access_token = ?, refresh_token = ?, expires_at = ? WHERE id = 1",
                    (access_token, refresh_token, expires_at),
                )
            else:
                conn.execute(
                    "INSERT INTO kroger_tokens (id, access_token, refresh_token, expires_at, connected_at) "
                    "VALUES (1, ?, ?, ?, ?)",
                    (access_token, refresh_token, expires_at, db.now_iso()),
                )

    def _cart_token(self, row, force_refresh: bool = False) -> str:
        token = self._token_row()
        if not token:
            raise KrogerError("Connect your Kroger account in Settings to use Add to cart.", 400)
        now = time.time()
        if not force_refresh and token["access_token"] and float(token["expires_at"] or 0) > now + 30:
            return token["access_token"]
        refresh_token = str(token["refresh_token"] or "").strip()
        if not refresh_token:
            self._clear_tokens()
            raise KrogerError("Your Kroger account connection expired. Reconnect it in Settings.", 400)
        status, payload = _http_json(
            TOKEN_URL,
            method="POST",
            headers={"Authorization": _basic_header(row["client_id"], row["client_secret"])},
            form={"grant_type": "refresh_token", "refresh_token": refresh_token},
        )
        if status >= 400:
            self._clear_tokens()
            raise KrogerError("Your Kroger account connection expired. Reconnect it in Settings.", 400)
        access_token = str(payload.get("access_token") or "") if isinstance(payload, dict) else ""
        if not access_token:
            self._clear_tokens()
            raise KrogerError("Kroger did not return a refreshed token. Reconnect your account.", 400)
        new_refresh = str(payload.get("refresh_token") or refresh_token)
        expires_in = _to_float(payload.get("expires_in")) or 1800.0
        self._save_cart_token(access_token, new_refresh, expires_in)
        return access_token

    # ------------------------------------------------------------------ oauth flow
    def start_auth(self, default_redirect_uri: str = "") -> dict:
        row = self._require_credentials()
        redirect = self._redirect_uri(row, default_redirect_uri)
        state = secrets.token_urlsafe(24)
        now = time.time()
        self._ensure_schema()
        with db.db() as conn:
            conn.execute("DELETE FROM kroger_oauth_states WHERE created_at < ?", (now - 900,))
            conn.execute(
                "INSERT INTO kroger_oauth_states (state, redirect_uri, created_at) VALUES (?, ?, ?)",
                (state, redirect, now),
            )
        query = urllib.parse.urlencode(
            {
                "scope": CART_SCOPE,
                "response_type": "code",
                "client_id": row["client_id"],
                "redirect_uri": redirect,
                "state": state,
            }
        )
        return {"url": f"{AUTHORIZE_URL}?{query}"}

    def complete_auth(self, code, state) -> dict:
        self._ensure_schema()
        code = str(code or "").strip()
        state = str(state or "").strip()
        if not code or not state:
            raise KrogerError("Kroger did not return an authorization code.", 400)
        with db.db() as conn:
            state_row = conn.execute("SELECT * FROM kroger_oauth_states WHERE state = ?", (state,)).fetchone()
            if state_row:
                conn.execute("DELETE FROM kroger_oauth_states WHERE state = ?", (state,))
        if not state_row or time.time() - float(state_row["created_at"]) > 900:
            raise KrogerError("The Kroger sign-in request expired or was invalid. Try connecting again.", 400)
        row = self._require_credentials()
        status, payload = _http_json(
            TOKEN_URL,
            method="POST",
            headers={"Authorization": _basic_header(row["client_id"], row["client_secret"])},
            form={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": state_row["redirect_uri"],
            },
        )
        if status >= 400:
            detail = _error_detail(payload)
            raise KrogerError(f"Kroger sign-in failed: {detail or f'HTTP {status}'}", 400)
        access_token = str(payload.get("access_token") or "") if isinstance(payload, dict) else ""
        if not access_token:
            raise KrogerError("Kroger did not return an account token.", 502)
        refresh_token = str(payload.get("refresh_token") or "")
        expires_in = _to_float(payload.get("expires_in")) or 1800.0
        self._save_cart_token(access_token, refresh_token, expires_in)
        return self.status()

    def disconnect_cart(self, default_redirect_uri: str = "") -> dict:
        self._clear_tokens()
        return self.status(default_redirect_uri)

    # ------------------------------------------------------------------- stores
    def _fetch_store(self, location_id: str, row) -> dict:
        status, payload = self._api_call(row, "GET", f"/locations/{urllib.parse.quote(location_id, safe='')}")
        if status >= 400:
            raise _api_error(status, payload)
        raw = payload.get("data") if isinstance(payload, dict) else None
        store = normalize_store(raw)
        if not store:
            raise KrogerError("Store not found at Kroger.", 404)
        return store

    def search_stores(self, data: dict) -> dict:
        row = self._require_credentials()
        zip_code = str(data.get("zip") or "").strip()
        location_id = str(data.get("locationId") or "").strip()
        if location_id:
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,16}", location_id):
                raise KrogerError("Enter a valid Kroger location ID.", 400)
            return {"stores": [self._fetch_store(location_id, row)], "zip": ""}
        if not re.fullmatch(r"\d{5}(?:-\d{4})?", zip_code):
            raise KrogerError("Enter a 5-digit US ZIP code to find Kroger stores.", 400)
        zip_code = zip_code[:5]
        status, payload = self._api_call(
            row,
            "GET",
            "/locations",
            query={
                "filter.zipCode.near": zip_code,
                "filter.radiusInMiles": "10",
                "filter.limit": "10",
            },
        )
        if status >= 400:
            raise _api_error(status, payload)
        rows = payload.get("data") if isinstance(payload, dict) else []
        stores = []
        if isinstance(rows, list):
            for raw in rows:
                store = normalize_store(raw)
                if store:
                    stores.append(store)
        return {"stores": stores, "zip": zip_code}

    def select_store(self, data: dict, default_redirect_uri: str = "") -> dict:
        row = self._require_credentials()
        location_id = str(data.get("locationId") or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,16}", location_id):
            raise KrogerError("Choose a store from the search results.", 400)
        store = self._fetch_store(location_id, row)
        previous = self._store_from_row(row)
        with db.db() as conn:
            conn.execute(
                "UPDATE kroger_config SET store_json = ?, updated_at = ? WHERE id = 1",
                (json.dumps(store), db.now_iso()),
            )
            if not previous or previous.get("locationId") != store["locationId"]:
                conn.execute("DELETE FROM kroger_matches")
        return self.status(default_redirect_uri)

    # ------------------------------------------------------------------ products
    def _search_products(self, row, term: str, location_id: str, limit: int = MATCH_LIMIT) -> list[dict]:
        status, payload = self._api_call(
            row,
            "GET",
            "/products",
            query={
                "filter.term": term,
                "filter.locationId": location_id,
                "filter.limit": str(max(1, min(50, limit))),
            },
        )
        if status >= 400:
            raise _api_error(status, payload)
        rows = payload.get("data") if isinstance(payload, dict) else []
        products = []
        if isinstance(rows, list):
            for raw in rows:
                product = normalize_product(raw)
                if product:
                    products.append(product)
        return products

    def _lookup_product(self, row, product_id: str, location_id: str) -> dict:
        status, payload = self._api_call(
            row,
            "GET",
            f"/products/{urllib.parse.quote(product_id, safe='')}",
            query={"filter.locationId": location_id},
        )
        if status >= 400:
            if status in (400, 404):
                raise KrogerError("That product was not found at this store.", 404)
            raise _api_error(status, payload)
        raw = payload.get("data") if isinstance(payload, dict) else None
        if isinstance(raw, list):
            raw = raw[0] if raw and isinstance(raw[0], dict) else None
        product = normalize_product(raw)
        if not product:
            raise KrogerError("That product was not found at this store.", 404)
        return product

    def search_products_for_match(self, data: dict) -> dict:
        row, store = self._require_store()
        query = str(data.get("q") or "").strip()
        if len(query) < 3:
            raise KrogerError("Enter at least 3 characters to search Kroger products.", 400)
        query = query[:120]
        products = self._search_products(row, query, store["locationId"], limit=10)
        item = None
        item_id = data.get("groceryItemId")
        if item_id not in (None, ""):
            try:
                item_id = int(item_id)
            except (TypeError, ValueError) as exc:
                raise KrogerError("Invalid grocery item.", 400) from exc
            with db.db() as conn:
                found = conn.execute("SELECT * FROM grocery_items WHERE id = ?", (item_id,)).fetchone()
            if found:
                item = dict(found)
        results = []
        for product in products:
            entry = dict(product)
            if item:
                packages = estimate_packages(item.get("quantity"), item.get("unit"), product.get("size"), product.get("soldBy"))
                price = effective_price(product)
                entry["packages"] = packages
                entry["lineTotal"] = round(price * packages, 2) if price is not None else None
            results.append(entry)
        return {"products": results, "query": query}

    # ------------------------------------------------------------------ matching
    def _active_grocery_items(self) -> list[dict]:
        with db.db() as conn:
            rows = conn.execute(
                "SELECT id, name, quantity, unit, category FROM grocery_items WHERE checked = 0 "
                "ORDER BY category COLLATE NOCASE, name COLLATE NOCASE, id"
            ).fetchall()
        return [dict(row) for row in rows]

    def _load_match_row(self, conn, grocery_item_id: int):
        return conn.execute("SELECT * FROM kroger_matches WHERE grocery_item_id = ?", (grocery_item_id,)).fetchone()

    def _save_match(self, match: dict) -> None:
        self._ensure_schema()
        with db.db() as conn:
            conn.execute(
                "INSERT INTO kroger_matches (grocery_item_id, location_id, upc, product_id, description, brand, "
                "size, regular_price, promo_price, unit_price, aisle, stock_level, product_page_url, image_url, "
                "packages, line_total, score, is_manual, grocery_name, grocery_quantity, grocery_unit, matched_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(grocery_item_id) DO UPDATE SET location_id = excluded.location_id, upc = excluded.upc, "
                "product_id = excluded.product_id, description = excluded.description, brand = excluded.brand, "
                "size = excluded.size, regular_price = excluded.regular_price, promo_price = excluded.promo_price, "
                "unit_price = excluded.unit_price, aisle = excluded.aisle, stock_level = excluded.stock_level, "
                "product_page_url = excluded.product_page_url, image_url = excluded.image_url, "
                "packages = excluded.packages, line_total = excluded.line_total, score = excluded.score, "
                "is_manual = excluded.is_manual, grocery_name = excluded.grocery_name, "
                "grocery_quantity = excluded.grocery_quantity, grocery_unit = excluded.grocery_unit, "
                "matched_at = excluded.matched_at",
                (
                    match["groceryItemId"],
                    match["locationId"],
                    match["upc"],
                    match["productId"],
                    match["description"],
                    match["brand"],
                    match["size"],
                    match["regularPrice"],
                    match["promoPrice"],
                    match["unitPrice"],
                    match["aisle"],
                    match["stockLevel"],
                    match["productPageUrl"],
                    match["imageUrl"],
                    match["packages"],
                    match["lineTotal"],
                    match["score"],
                    1 if match.get("manual") else 0,
                    match["groceryName"],
                    match["groceryQuantity"],
                    match["groceryUnit"],
                    db.now_iso(),
                ),
            )

    def _match_from_row(self, row) -> dict:
        return {
            "groceryItemId": row["grocery_item_id"],
            "locationId": row["location_id"],
            "upc": row["upc"],
            "productId": row["product_id"],
            "description": row["description"],
            "brand": row["brand"],
            "size": row["size"],
            "regularPrice": row["regular_price"],
            "promoPrice": row["promo_price"],
            "unitPrice": row["unit_price"],
            "aisle": row["aisle"],
            "stockLevel": row["stock_level"],
            "productPageUrl": row["product_page_url"],
            "imageUrl": row["image_url"],
            "packages": row["packages"],
            "lineTotal": row["line_total"],
            "score": row["score"],
            "manual": bool(row["is_manual"]),
            "matchedAt": row["matched_at"],
        }

    def grocery_state(self, default_redirect_uri: str = "") -> dict:
        status = self.status(default_redirect_uri)
        items = self._active_grocery_items()
        rows = []
        estimate = 0.0
        matched_count = 0
        unmatched_count = 0
        last_matched_at = None
        if items:
            self._ensure_schema()
            ids = [item["id"] for item in items]
            placeholders = ",".join("?" for _ in ids)
            with db.db() as conn:
                match_rows = conn.execute(
                    f"SELECT * FROM kroger_matches WHERE grocery_item_id IN ({placeholders})", ids
                ).fetchall()
            matches = {row["grocery_item_id"]: row for row in match_rows}
            for item in items:
                row = matches.get(item["id"])
                match = self._match_from_row(row) if row else None
                if match:
                    matched_count += 1
                    if match["lineTotal"] is not None:
                        estimate += float(match["lineTotal"])
                    if not last_matched_at or match["matchedAt"] > last_matched_at:
                        last_matched_at = match["matchedAt"]
                else:
                    unmatched_count += 1
                rows.append({"item": item, "match": match})
        return {
            "status": status,
            "rows": rows,
            "matchedCount": matched_count,
            "unmatchedCount": unmatched_count,
            "estimateTotal": round(estimate, 2) if matched_count else None,
            "lastMatchedAt": last_matched_at,
        }

    def sync_matches(self, data: dict | None = None, default_redirect_uri: str = "") -> dict:
        data = data or {}
        refresh = bool(data.get("refresh"))
        row, store = self._require_store()
        location_id = store["locationId"]
        items = self._active_grocery_items()
        for item in items:
            with db.db() as conn:
                existing = self._load_match_row(conn, item["id"])
            unchanged = bool(
                existing
                and existing["location_id"] == location_id
                and existing["grocery_name"] == _clean_text(item.get("name"), 120)
                and (_to_float(existing["grocery_quantity"]) == _to_float(item.get("quantity")))
                and existing["grocery_unit"] == _clean_text(item.get("unit"), 40)
            )
            if unchanged and not refresh:
                continue
            keep_existing = bool(
                existing
                and existing["location_id"] == location_id
                and (existing["is_manual"] or unchanged)
            )
            if keep_existing:
                try:
                    product = self._lookup_product(row, existing["upc"], location_id)
                except KrogerError as exc:
                    if exc.status != 404:
                        raise
                else:
                    match = build_match_row(item, product, location_id, float(existing["score"] or 1.0))
                    match["manual"] = bool(existing["is_manual"])
                    self._save_match(match)
                    continue
            term = grocery_search_term(item.get("name"))
            if len(term) < 3:
                with db.db() as conn:
                    conn.execute("DELETE FROM kroger_matches WHERE grocery_item_id = ?", (item["id"],))
                continue
            try:
                products = self._search_products(row, term, location_id, limit=MATCH_LIMIT)
            except KrogerError as exc:
                if exc.status == 404:
                    products = []
                else:
                    raise
            product, score = choose_best_product(products, item)
            if not product:
                with db.db() as conn:
                    conn.execute("DELETE FROM kroger_matches WHERE grocery_item_id = ?", (item["id"],))
                continue
            match = build_match_row(item, product, location_id, score)
            self._save_match(match)
        return self.grocery_state(default_redirect_uri)

    def select_match(self, grocery_item_id, data: dict, default_redirect_uri: str = "") -> dict:
        try:
            grocery_item_id = int(grocery_item_id)
        except (TypeError, ValueError) as exc:
            raise KrogerError("Invalid grocery item.", 400) from exc
        row, store = self._require_store()
        with db.db() as conn:
            item = conn.execute("SELECT * FROM grocery_items WHERE id = ?", (grocery_item_id,)).fetchone()
        if not item:
            raise KrogerError("Grocery item not found.", 404)
        upc = str(data.get("upc") or "").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", upc):
            raise KrogerError("Choose a Kroger product first.", 400)
        product = self._lookup_product(row, upc, store["locationId"])
        match = build_match_row(dict(item), product, store["locationId"], 1.0)
        match["manual"] = True
        self._save_match(match)
        return self.grocery_state(default_redirect_uri)

    def remove_match(self, grocery_item_id, default_redirect_uri: str = "") -> dict:
        try:
            grocery_item_id = int(grocery_item_id)
        except (TypeError, ValueError) as exc:
            raise KrogerError("Invalid grocery item.", 400) from exc
        self._ensure_schema()
        with db.db() as conn:
            conn.execute("DELETE FROM kroger_matches WHERE grocery_item_id = ?", (grocery_item_id,))
        return self.grocery_state(default_redirect_uri)

    # ---------------------------------------------------------------------- cart
    def add_matched_to_cart(self, data: dict | None = None, default_redirect_uri: str = "") -> dict:
        data = data or {}
        row, store = self._require_store()
        modality = str(data.get("modality") or row["cart_modality"] or "PICKUP").strip().upper()
        if modality not in CART_MODALITIES:
            raise KrogerError("Cart fulfillment must be PICKUP or DELIVERY.", 400)

        item_ids = data.get("groceryItemIds")
        selected_ids: set[int] | None = None
        if isinstance(item_ids, list):
            selected_ids = set()
            for value in item_ids:
                try:
                    selected_ids.add(int(value))
                except (TypeError, ValueError):
                    continue

        items = self._active_grocery_items()
        if selected_ids is not None:
            items = [item for item in items if item["id"] in selected_ids]
        if not items:
            raise KrogerError("There are no grocery items to add.", 400)
        self._ensure_schema()
        ids = [item["id"] for item in items]
        placeholders = ",".join("?" for _ in ids)
        with db.db() as conn:
            match_rows = conn.execute(
                f"SELECT * FROM kroger_matches WHERE grocery_item_id IN ({placeholders}) AND location_id = ?",
                [*ids, store["locationId"]],
            ).fetchall()
        matches = [self._match_from_row(match_row) for match_row in match_rows]
        if not matches:
            raise KrogerError("Match at least one grocery item to a Kroger product first.", 400)
        cart_items, total_packages = build_cart_items(matches, modality)
        if not cart_items:
            raise KrogerError("No matched products have a Kroger UPC to add to the cart.", 400)

        access_token = self._cart_token(row)
        status, payload = _http_json(
            f"{API_BASE}/cart/add",
            method="PUT",
            headers={"Authorization": f"Bearer {access_token}"},
            body={"items": cart_items},
        )
        if status == 401:
            try:
                access_token = self._cart_token(row, force_refresh=True)
                status, payload = _http_json(
                    f"{API_BASE}/cart/add",
                    method="PUT",
                    headers={"Authorization": f"Bearer {access_token}"},
                    body={"items": cart_items},
                )
            except KrogerError:
                raise
        if status >= 400:
            if status == 403:
                raise KrogerError(
                    "Kroger denied access to your cart. Reconnect your account and check the Cart API scope.", 400
                )
            if status == 401:
                self._clear_tokens()
                raise KrogerError("Your Kroger account connection expired. Reconnect it in Settings.", 400)
            raise _api_error(status, payload)
        state = self.grocery_state(default_redirect_uri)
        return {
            "added": len(matches),
            "packages": total_packages,
            "modality": modality,
            "state": state,
        }

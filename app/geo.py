"""Location search via Geoapify (when a key is set) or OpenStreetMap Nominatim."""

from __future__ import annotations

import json
import math
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

GEOAPIFY_URL = "https://api.geoapify.com/v1/geocode/search"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "GioCalendar/1.0 (self-hosted calendar; location search)"
CACHE_TTL = 3600
CACHE_MAX = 250

_cache: dict[tuple[str, str], tuple[float, dict]] = {}
_cache_lock = threading.Lock()


class GeoError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.message = message
        self.status = status


def _clean_query(query: str) -> str:
    text = re.sub(r"\s+", " ", str(query or "")).strip()
    if len(text) < 2:
        raise GeoError("Type at least 2 characters to search for a place.", 400)
    if len(text) > 240:
        raise GeoError("Location search is too long.", 400)
    return text


def _fetch_json(url: str, headers: dict[str, str], provider: str):
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=12) as response:
            raw = response.read(2 * 1024 * 1024 + 1)
    except urllib.error.HTTPError as exc:
        status = exc.code
        detail = ""
        try:
            body = exc.read(4096).decode("utf-8", errors="replace")
            parsed = json.loads(body)
            if isinstance(parsed, dict):
                detail = str(parsed.get("message") or parsed.get("error") or "").strip()
        except Exception:
            detail = ""
        exc.close()
        if status in (401, 403):
            raise GeoError(f"{provider} rejected the API key. Check the key in Settings → Integrations.") from None
        if status == 429:
            raise GeoError(f"{provider} rate limit reached. Try again shortly.") from None
        raise GeoError(detail or f"{provider} returned HTTP {status}.") from None
    except Exception as exc:
        raise GeoError(f"Could not reach {provider}: {exc}") from None
    if len(raw) > 2 * 1024 * 1024:
        raise GeoError(f"{provider} returned too much data.")
    try:
        return json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise GeoError(f"{provider} returned an invalid response.") from None


def _number(value) -> float | None:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num):
        return None
    return num


def _geoapify_results(data) -> list[dict]:
    results = []
    if not isinstance(data, dict):
        return results
    raw_results = data.get("results")
    if isinstance(raw_results, list):
        for item in raw_results:
            if not isinstance(item, dict):
                continue
            lat = _number(item.get("lat"))
            lon = _number(item.get("lon"))
            name = (
                str(item.get("formatted") or item.get("address_line1") or item.get("name") or "").strip()
            )
            if lat is None or lon is None or not name:
                continue
            results.append({"name": name, "lat": lat, "lon": lon})
        return results

    # GeoJSON fallback (when format=json isn't honored).
    features = data.get("features")
    if isinstance(features, list):
        for feature in features:
            if not isinstance(feature, dict):
                continue
            props = feature.get("properties") if isinstance(feature.get("properties"), dict) else {}
            coords = (feature.get("geometry") or {}).get("coordinates") if isinstance(feature.get("geometry"), dict) else None
            if not isinstance(coords, list) or len(coords) < 2:
                continue
            lon = _number(coords[0])
            lat = _number(coords[1])
            name = str(props.get("formatted") or props.get("name") or props.get("address_line1") or "").strip()
            if lat is None or lon is None or not name:
                continue
            results.append({"name": name, "lat": lat, "lon": lon})
    return results


def _nominatim_results(data) -> list[dict]:
    results = []
    if not isinstance(data, list):
        return results
    for item in data:
        if not isinstance(item, dict):
            continue
        lat = _number(item.get("lat"))
        lon = _number(item.get("lon"))
        name = str(item.get("display_name") or item.get("name") or "").strip()
        if lat is None or lon is None or not name:
            continue
        results.append({"name": name, "lat": lat, "lon": lon})
    return results


def search_places(query: str, geoapify_key: str | None = None) -> dict:
    text = _clean_query(query)
    key = str(geoapify_key or os.environ.get("GEOAPIFY_API_KEY", "")).strip()
    provider = "geoapify" if key else "openstreetmap"
    cache_key = (provider, text.lower())
    now = time.time()
    with _cache_lock:
        cached = _cache.get(cache_key)
        if cached and cached[0] > now:
            return cached[1]

    if provider == "geoapify":
        url = GEOAPIFY_URL + "?" + urllib.parse.urlencode(
            {"text": text, "limit": 6, "format": "json", "apiKey": key}
        )
        data = _fetch_json(url, {"User-Agent": USER_AGENT, "Accept": "application/json"}, "Geoapify")
        results = _geoapify_results(data)[:6]
        payload = {
            "provider": "geoapify",
            "providerLabel": "Geoapify",
            "attribution": "Powered by Geoapify",
            "results": results,
        }
    else:
        url = NOMINATIM_URL + "?" + urllib.parse.urlencode(
            {"format": "jsonv2", "q": text, "limit": 6, "addressdetails": 1}
        )
        data = _fetch_json(url, {"User-Agent": USER_AGENT, "Accept": "application/json"}, "OpenStreetMap")
        results = _nominatim_results(data)[:6]
        payload = {
            "provider": "openstreetmap",
            "providerLabel": "OpenStreetMap",
            "attribution": "© OpenStreetMap contributors",
            "results": results,
        }

    with _cache_lock:
        if len(_cache) >= CACHE_MAX:
            # Drop the oldest entry; this is a small single-user cache.
            oldest = min(_cache, key=lambda item: _cache[item][0])
            _cache.pop(oldest, None)
        _cache[cache_key] = (now + CACHE_TTL, payload)
    return payload

"""Application data operations for GioCalendar."""

from __future__ import annotations

import json
import math
import os
import re
import sqlite3
import threading
import urllib.parse
from datetime import date, datetime, time, timedelta, timezone

from . import db, geo, mealdb
from .db import DEFAULT_PALETTE_ID, PALETTES, parse_ingredients
from .geo import GeoError
from .ics import IcsError, expand_occurrences, fetch_ics, parse_ics
from .mealdb import MealDbError

HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
MEAL_TYPES = ("breakfast", "lunch", "dinner", "snack")
RECURRENCES = ("", "daily", "weekly", "biweekly", "monthly", "yearly")
THEMES = ("light", "dark", "system")


def _recurrence_rrule(recurrence: str) -> str:
    if recurrence == "biweekly":
        return "FREQ=WEEKLY;INTERVAL=2"
    if recurrence:
        return f"FREQ={str(recurrence).upper()}"
    return ""
CATEGORY_DEFAULT = "Other"
PERSON_COLORS = ("#912d21", "#665e52", "#1f5f8b", "#2f6b4f", "#7b3f73", "#b45309", "#0f766e")


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def _clean_text(value, field: str, *, required: bool = False, max_len: int = 200) -> str:
    text = str(value or "").strip()
    if required and not text:
        raise ApiError(f"{field} is required.")
    if len(text) > max_len:
        raise ApiError(f"{field} is too long (max {max_len} characters).")
    return text


def _clean_color(value, field: str = "Color", default: str | None = None) -> str | None:
    if value in (None, ""):
        return default
    text = str(value).strip()
    if not HEX_RE.match(text):
        raise ApiError(f"{field} must be a hex color like #4f6ef7.")
    return text.lower()


def _clean_url(value, field: str = "Website", max_len: int = 1000) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if len(text) > max_len:
        raise ApiError(f"{field} is too long (max {max_len} characters).")
    if "://" not in text:
        scheme_match = re.match(r"^([a-zA-Z][a-zA-Z0-9+.-]*):", text)
        if scheme_match:
            host_part = text[scheme_match.end():].split("/", 1)[0]
            if not host_part.isdigit():
                raise ApiError(f"{field} must be a valid http(s) URL.")
        text = "https://" + text
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ApiError(f"{field} must be a valid http(s) URL.")
    return text


def _coordinate(value, field: str, limit: float) -> float | None:
    if value in (None, ""):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError) as exc:
        raise ApiError(f"{field} must be a number.") from exc
    if not math.isfinite(num) or abs(num) > limit:
        raise ApiError(f"{field} is out of range.")
    return round(num, 7)


def _parse_datetime(value) -> datetime:
    if isinstance(value, datetime):
        dt = value
    else:
        text = str(value or "").strip()
        if not text:
            raise ApiError("A date and time is required.")
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
            try:
                return datetime.combine(date.fromisoformat(text), time.min)
            except ValueError as exc:
                raise ApiError("Invalid date.") from exc
        try:
            dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ApiError(f"Invalid date/time: {text}") from exc
    if dt.tzinfo is not None:
        dt = dt.astimezone().replace(tzinfo=None)
    return dt.replace(microsecond=0)


def _parse_date(value, field: str = "Date") -> date:
    text = str(value or "").strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        raise ApiError(f"{field} must look like YYYY-MM-DD.")
    try:
        return date.fromisoformat(text)
    except ValueError as exc:
        raise ApiError(f"Invalid {field.lower()}.") from exc


def _iso(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat(timespec="seconds")


def _date_iso(d: date) -> str:
    return d.isoformat()


def _number_or_none(value, field: str = "Quantity", allow_zero: bool = False) -> float | None:
    if value in (None, ""):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError) as exc:
        raise ApiError(f"{field} must be a number.") from exc
    if num != num or num in (float("inf"), float("-inf")):
        raise ApiError(f"{field} must be a number.")
    if allow_zero:
        if num < 0:
            raise ApiError(f"{field} cannot be negative.")
    elif num <= 0:
        raise ApiError(f"{field} must be greater than zero.")
    return round(num, 4)


def _format_qty(value: float | None) -> str:
    if value is None:
        return ""
    if float(value).is_integer():
        return str(int(value))
    return f"{value:.2f}".rstrip("0").rstrip(".")


class Store:
    def __init__(self):
        self._sync_lock = threading.Lock()

    # ------------------------------------------------------------------ settings
    def get_settings(self) -> dict:
        with db.db() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        values = {row["key"]: row["value"] for row in rows}
        palette = values.get("palette", DEFAULT_PALETTE_ID)
        if palette not in PALETTES:
            palette = DEFAULT_PALETTE_ID
        return {
            "accentColor": values.get("accentColor", PALETTES[palette]["primary"]),
            "palette": palette,
            "theme": values.get("theme", "light"),
            "weekStart": int(values.get("weekStart", "1")),
            "mealdbApiKey": values.get("mealdbApiKey", "1"),
            "geoapifyApiKey": values.get("geoapifyApiKey", ""),
        }

    def update_settings(self, data: dict) -> dict:
        updates: list[tuple[str, str]] = []
        if "palette" in data:
            palette_id = str(data.get("palette", "")).strip().lower()
            if palette_id not in PALETTES:
                raise ApiError("Unknown color palette.")
            updates.append(("palette", palette_id))
            # Choosing a palette also adopts its primary accent unless the caller
            # explicitly supplies a custom accent in the same request.
            if "accentColor" not in data:
                updates.append(("accentColor", PALETTES[palette_id]["primary"]))
        if "accentColor" in data:
            color = _clean_color(data.get("accentColor"), "Accent color")
            if not color:
                raise ApiError("Accent color is required.")
            updates.append(("accentColor", color))
        if "theme" in data:
            theme = str(data.get("theme", "")).strip().lower()
            if theme not in THEMES:
                raise ApiError("Theme must be light, dark, or system.")
            updates.append(("theme", theme))
        if "weekStart" in data:
            try:
                week_start = int(data.get("weekStart"))
            except (TypeError, ValueError) as exc:
                raise ApiError("Week start must be 0 (Sunday) or 1 (Monday).") from exc
            if week_start not in (0, 1):
                raise ApiError("Week start must be 0 (Sunday) or 1 (Monday).")
            updates.append(("weekStart", str(week_start)))
        if "mealdbApiKey" in data:
            key = re.sub(r"\s+", "", str(data.get("mealdbApiKey") or ""))
            if len(key) > 120:
                raise ApiError("TheMealDB API key is too long.")
            updates.append(("mealdbApiKey", key))
        if "geoapifyApiKey" in data:
            key = re.sub(r"\s+", "", str(data.get("geoapifyApiKey") or ""))
            if len(key) > 200:
                raise ApiError("Geoapify API key is too long.")
            updates.append(("geoapifyApiKey", key))
        if updates:
            with db.db() as conn:
                for key, value in updates:
                    conn.execute(
                        "INSERT INTO settings (key, value) VALUES (?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        (key, value),
                    )
        return self.get_settings()

    # ---------------------------------------------------------------------- tags
    def _tag(self, row: sqlite3.Row) -> dict:
        return {
            "id": row["id"],
            "name": row["name"],
            "color": row["color"],
            "system": bool(row["system"]),
        }

    def list_tags(self) -> list[dict]:
        with db.db() as conn:
            rows = conn.execute("SELECT * FROM tags ORDER BY id").fetchall()
        return [self._tag(row) for row in rows]

    def _get_tag(self, conn: sqlite3.Connection, tag_id: int) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM tags WHERE id = ?", (tag_id,)).fetchone()
        if not row:
            raise ApiError("Tag not found.", 404)
        return row

    def _meal_tag(self, conn: sqlite3.Connection) -> sqlite3.Row | None:
        return conn.execute(
            "SELECT * FROM tags WHERE system = 1 ORDER BY id LIMIT 1"
        ).fetchone()

    def _validate_tag_id(self, conn: sqlite3.Connection, value) -> int | None:
        if value in (None, "", 0, "0"):
            return None
        try:
            tag_id = int(value)
        except (TypeError, ValueError) as exc:
            raise ApiError("Invalid tag.") from exc
        self._get_tag(conn, tag_id)
        return tag_id

    def create_tag(self, data: dict) -> dict:
        name = _clean_text(data.get("name"), "Tag name", required=True, max_len=40)
        color = _clean_color(data.get("color"), "Tag color", default="#6366f1")
        with db.db() as conn:
            try:
                cursor = conn.execute(
                    "INSERT INTO tags (name, color, system, created_at) VALUES (?, ?, 0, ?)",
                    (name, color, db.now_iso()),
                )
            except sqlite3.IntegrityError as exc:
                raise ApiError("A tag with that name already exists.", 409) from exc
            row = self._get_tag(conn, cursor.lastrowid)
        return self._tag(row)

    def update_tag(self, tag_id: int, data: dict) -> dict:
        with db.db() as conn:
            existing = self._get_tag(conn, tag_id)
            name = (
                _clean_text(data.get("name"), "Tag name", required=True, max_len=40)
                if "name" in data
                else existing["name"]
            )
            color = (
                _clean_color(data.get("color"), "Tag color")
                if "color" in data
                else existing["color"]
            ) or existing["color"]
            try:
                conn.execute(
                    "UPDATE tags SET name = ?, color = ? WHERE id = ?",
                    (name, color, tag_id),
                )
            except sqlite3.IntegrityError as exc:
                raise ApiError("A tag with that name already exists.", 409) from exc
            row = self._get_tag(conn, tag_id)
        return self._tag(row)

    def delete_tag(self, tag_id: int) -> None:
        with db.db() as conn:
            existing = self._get_tag(conn, tag_id)
            if existing["system"]:
                raise ApiError("The Meal tag is used for planner entries and cannot be deleted.")
            conn.execute("DELETE FROM tags WHERE id = ?", (tag_id,))

    # -------------------------------------------------------------------- events
    def _person_basic(self, row: sqlite3.Row) -> dict:
        return {
            "id": row["id"],
            "name": row["name"],
            "note": row["note"],
            "color": row["color"],
        }

    def _event_people(self, conn: sqlite3.Connection, event_id: int) -> list[dict]:
        rows = conn.execute(
            "SELECT p.* FROM event_people ep JOIN people p ON p.id = ep.person_id "
            "WHERE ep.event_id = ? ORDER BY p.name COLLATE NOCASE",
            (event_id,),
        ).fetchall()
        return [self._person_basic(row) for row in rows]

    def _validate_people_ids(self, conn: sqlite3.Connection, values) -> list[int]:
        if values in (None, ""):
            return []
        if not isinstance(values, list):
            raise ApiError("peopleIds must be a list of person ids.")
        ids: list[int] = []
        for value in values:
            try:
                person_id = int(value)
            except (TypeError, ValueError) as exc:
                raise ApiError("Invalid person selection.") from exc
            if person_id not in ids:
                ids.append(person_id)
        if not ids:
            return []
        placeholders = ",".join("?" for _ in ids)
        found = {
            row["id"]
            for row in conn.execute(
                f"SELECT id FROM people WHERE id IN ({placeholders})", ids
            ).fetchall()
        }
        if len(found) != len(ids):
            raise ApiError("One or more selected people no longer exist.")
        return ids

    def _set_event_people(self, conn: sqlite3.Connection, event_id: int, person_ids: list[int]) -> None:
        conn.execute("DELETE FROM event_people WHERE event_id = ?", (event_id,))
        for person_id in person_ids:
            conn.execute(
                "INSERT INTO event_people (event_id, person_id) VALUES (?, ?)",
                (event_id, person_id),
            )

    def _event(self, row: sqlite3.Row, conn: sqlite3.Connection | None = None) -> dict:
        return {
            "id": row["id"],
            "title": row["title"],
            "description": row["description"],
            "location": row["location"],
            "website": row["website"],
            "latitude": row["latitude"],
            "longitude": row["longitude"],
            "start": row["start_at"],
            "end": row["end_at"],
            "allDay": bool(row["all_day"]),
            "tagId": row["tag_id"],
            "recurrence": row["recurrence"],
            "people": self._event_people(conn, row["id"]) if conn is not None else [],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }

    def _get_event_row(self, conn: sqlite3.Connection, event_id: int) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
        if not row:
            raise ApiError("Event not found.", 404)
        return row

    def list_events(self) -> list[dict]:
        with db.db() as conn:
            rows = conn.execute("SELECT * FROM events ORDER BY start_at").fetchall()
            return [self._event(row, conn) for row in rows]

    def _event_values(self, conn: sqlite3.Connection, data: dict, existing: sqlite3.Row | None = None) -> dict:
        def pick(key, default=None):
            if key in data:
                return data[key]
            if existing is not None and key in existing.keys():
                return existing[key]
            return default

        def pick_any(keys, default=None):
            for key in keys:
                if key in data:
                    return data[key]
            if existing is not None:
                existing_keys = existing.keys()
                for key in keys:
                    if key in existing_keys:
                        return existing[key]
            return default

        title = _clean_text(pick("title"), "Title", required=True, max_len=200)
        description = _clean_text(pick("description", ""), "Description", max_len=10000)
        location = _clean_text(pick("location", ""), "Location", max_len=300)
        website = _clean_url(pick("website", ""), "Website")
        latitude = _coordinate(pick_any(("latitude", "lat")), "Latitude", 90)
        longitude = _coordinate(pick_any(("longitude", "lon", "lng")), "Longitude", 180)
        if (latitude is None) != (longitude is None):
            raise ApiError("Both latitude and longitude are required to pin a location.")
        all_day = bool(pick_any(("allDay", "all_day"), False))
        start_raw = pick_any(("start", "start_at"))
        end_raw = pick_any(("end", "end_at"))
        if not start_raw:
            raise ApiError("Start date is required.")
        if all_day and end_raw in (None, ""):
            start_dt = _parse_datetime(start_raw)
            start_dt = datetime.combine(start_dt.date(), time.min)
            end_dt = start_dt + timedelta(days=1)
        else:
            if not end_raw:
                raise ApiError("End date is required.")
            start_dt = _parse_datetime(start_raw)
            end_dt = _parse_datetime(end_raw)
            if all_day:
                start_dt = datetime.combine(start_dt.date(), time.min)
                end_dt = datetime.combine(end_dt.date(), time.min)
                # A single-day all-day event submitted with equal start/end dates is treated as one day.
                if end_dt <= start_dt:
                    raise ApiError("End date must be on or after the start date.")
        if end_dt <= start_dt:
            raise ApiError("End must be after start.")
        recurrence = str(pick("recurrence", "") or "").strip().lower()
        if recurrence not in RECURRENCES:
            raise ApiError("Recurrence must be none, daily, weekly, biweekly, monthly, or yearly.")
        tag_id = self._validate_tag_id(conn, pick_any(("tagId", "tag_id")))
        return {
            "title": title,
            "description": description,
            "location": location,
            "website": website,
            "latitude": latitude,
            "longitude": longitude,
            "start_at": _iso(start_dt),
            "end_at": _iso(end_dt),
            "all_day": 1 if all_day else 0,
            "tag_id": tag_id,
            "recurrence": recurrence,
        }

    def create_event(self, data: dict) -> dict:
        with db.db() as conn:
            values = self._event_values(conn, data)
            person_ids = self._validate_people_ids(conn, data.get("peopleIds"))
            stamp = db.now_iso()
            cursor = conn.execute(
                "INSERT INTO events (title, description, location, website, latitude, longitude, "
                "start_at, end_at, all_day, tag_id, recurrence, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    values["title"],
                    values["description"],
                    values["location"],
                    values["website"],
                    values["latitude"],
                    values["longitude"],
                    values["start_at"],
                    values["end_at"],
                    values["all_day"],
                    values["tag_id"],
                    values["recurrence"],
                    stamp,
                    stamp,
                ),
            )
            event_id = cursor.lastrowid
            self._set_event_people(conn, event_id, person_ids)
            row = self._get_event_row(conn, event_id)
            return self._event(row, conn)

    def _event_exdates(self, row: sqlite3.Row) -> list[str]:
        try:
            data = json.loads(row["exdates"] or "[]")
        except (ValueError, TypeError):
            data = []
        if not isinstance(data, list):
            return []
        return [str(item) for item in data if item]

    def _event_overrides(self, row: sqlite3.Row) -> dict:
        try:
            data = json.loads(row["overrides"] or "{}")
        except (ValueError, TypeError):
            data = {}
        return data if isinstance(data, dict) else {}

    def _update_event_occurrence(self, conn: sqlite3.Connection, existing: sqlite3.Row, occurrence_start, data: dict) -> dict:
        values = self._event_values(conn, data, existing)
        original_dt = _parse_datetime(occurrence_start)
        original_key = _iso(original_dt)
        master_start = _parse_datetime(existing["start_at"])
        master_end = _parse_datetime(existing["end_at"])
        duration = max(master_end - master_start, timedelta(0))
        exdates = self._event_exdates(existing)
        overrides = self._event_overrides(existing)

        master_people = sorted(
            row["person_id"]
            for row in conn.execute(
                "SELECT person_id FROM event_people WHERE event_id = ?", (existing["id"],)
            ).fetchall()
        )
        payload_people = (
            sorted(self._validate_people_ids(conn, data.get("peopleIds")))
            if "peopleIds" in data
            else master_people
        )

        patch: dict = {}
        for key, column in (
            ("title", "title"),
            ("description", "description"),
            ("location", "location"),
            ("website", "website"),
            ("latitude", "latitude"),
            ("longitude", "longitude"),
            ("all_day", "all_day"),
            ("tag_id", "tag_id"),
        ):
            if values[key] != existing[column]:
                patch[key] = values[key]
        if payload_people != master_people:
            patch["peopleIds"] = payload_people

        new_start = _parse_datetime(values["start_at"])
        new_end = _parse_datetime(values["end_at"])
        moved = new_start != original_dt
        if moved or new_end != original_dt + duration:
            patch["start_at"] = values["start_at"]
            patch["end_at"] = values["end_at"]
        if moved:
            exdates = sorted(set(exdates + [original_key]))
        else:
            exdates = [item for item in exdates if item != original_key]
        if patch:
            overrides[original_key] = patch
        else:
            overrides.pop(original_key, None)

        conn.execute(
            "UPDATE events SET exdates = ?, overrides = ?, updated_at = ? WHERE id = ?",
            (json.dumps(exdates), json.dumps(overrides), db.now_iso(), existing["id"]),
        )
        row = self._get_event_row(conn, existing["id"])
        return self._event(row, conn)

    def update_event(self, event_id: int, data: dict) -> dict:
        with db.db() as conn:
            existing = self._get_event_row(conn, event_id)
            occurrence_start = data.get("occurrenceStart") or data.get("occurrence_start")
            scope = str(data.get("scope") or "").strip().lower()
            if existing["recurrence"] and occurrence_start and scope != "series":
                return self._update_event_occurrence(conn, existing, occurrence_start, data)
            values = self._event_values(conn, data, existing)
            reset_exceptions = (
                values["start_at"] != existing["start_at"]
                or values["recurrence"] != existing["recurrence"]
            )
            exdates = "[]" if reset_exceptions else (existing["exdates"] or "[]")
            overrides = "{}" if reset_exceptions else (existing["overrides"] or "{}")
            conn.execute(
                "UPDATE events SET title = ?, description = ?, location = ?, website = ?, "
                "latitude = ?, longitude = ?, start_at = ?, end_at = ?, all_day = ?, tag_id = ?, "
                "recurrence = ?, exdates = ?, overrides = ?, updated_at = ? WHERE id = ?",
                (
                    values["title"],
                    values["description"],
                    values["location"],
                    values["website"],
                    values["latitude"],
                    values["longitude"],
                    values["start_at"],
                    values["end_at"],
                    values["all_day"],
                    values["tag_id"],
                    values["recurrence"],
                    exdates,
                    overrides,
                    db.now_iso(),
                    event_id,
                ),
            )
            if "peopleIds" in data:
                person_ids = self._validate_people_ids(conn, data.get("peopleIds"))
                self._set_event_people(conn, event_id, person_ids)
            row = self._get_event_row(conn, event_id)
            return self._event(row, conn)

    def delete_event(self, event_id: int, occurrence_start=None) -> None:
        with db.db() as conn:
            row = self._get_event_row(conn, event_id)
            if occurrence_start and row["recurrence"]:
                original_key = _iso(_parse_datetime(occurrence_start))
                exdates = sorted(set(self._event_exdates(row) + [original_key]))
                overrides = self._event_overrides(row)
                overrides.pop(original_key, None)
                conn.execute(
                    "UPDATE events SET exdates = ?, overrides = ?, updated_at = ? WHERE id = ?",
                    (json.dumps(exdates), json.dumps(overrides), db.now_iso(), event_id),
                )
                return
            conn.execute("DELETE FROM events WHERE id = ?", (event_id,))

    # ----------------------------------------------------------------- calendar
    def get_calendar(self, start_text: str | None, end_text: str | None) -> list[dict]:
        if not start_text or not end_text:
            raise ApiError("start and end query parameters are required.")
        start_date = _parse_date(start_text, "Start")
        end_date = _parse_date(end_text, "End")
        if end_date <= start_date:
            raise ApiError("The calendar range end must be after the start.")
        if (end_date - start_date).days > 1100:
            raise ApiError("Calendar range is too large (max 1100 days).")
        range_start = datetime.combine(start_date, time.min)
        range_end = datetime.combine(end_date, time.min)
        start_key = _date_iso(start_date)
        end_key = _date_iso(end_date)
        items: list[dict] = []

        with db.db() as conn:
            tags = {row["id"]: row for row in conn.execute("SELECT * FROM tags").fetchall()}
            meal_tag = self._meal_tag(conn)
            people_by_event: dict[int, list[dict]] = {}
            people_by_id: dict[int, dict] = {}
            for person_row in conn.execute(
                "SELECT ep.event_id, p.* FROM event_people ep "
                "JOIN people p ON p.id = ep.person_id ORDER BY p.name COLLATE NOCASE"
            ).fetchall():
                person = self._person_basic(person_row)
                people_by_event.setdefault(person_row["event_id"], []).append(person)
                people_by_id[person["id"]] = person

            for row in conn.execute("SELECT * FROM events").fetchall():
                master_start = _parse_datetime(row["start_at"])
                master_end = _parse_datetime(row["end_at"])
                duration = max(master_end - master_start, timedelta(0))
                recurrence = row["recurrence"]
                exdates = self._event_exdates(row)
                exdate_set = set(exdates)
                overrides = self._event_overrides(row)

                def local_event_item(occ_dt, original_key, patch, *, moved=False):
                    patch = patch if isinstance(patch, dict) else {}
                    start_dt = _parse_datetime(patch["start_at"]) if "start_at" in patch else occ_dt
                    end_dt = _parse_datetime(patch["end_at"]) if "end_at" in patch else start_dt + duration
                    tag_id = patch.get("tag_id", row["tag_id"])
                    tag = tags.get(tag_id)
                    if "peopleIds" in patch and isinstance(patch["peopleIds"], list):
                        people = []
                        for pid in patch["peopleIds"]:
                            try:
                                person_id = int(pid)
                            except (TypeError, ValueError):
                                continue
                            if person_id in people_by_id:
                                people.append(people_by_id[person_id])
                    else:
                        people = people_by_event.get(row["id"], [])
                    recurring = bool(recurrence)
                    if moved:
                        item_id = f"event-{row['id']}-{original_key}-moved"
                    elif recurring:
                        item_id = f"event-{row['id']}-{original_key}"
                    else:
                        item_id = f"event-{row['id']}"
                    return {
                        "id": item_id,
                        "kind": "event",
                        "refId": row["id"],
                        "title": patch.get("title", row["title"]),
                        "start": _iso(start_dt),
                        "end": _iso(end_dt),
                        "allDay": bool(patch.get("all_day", row["all_day"])),
                        "tagId": tag_id,
                        "tagName": tag["name"] if tag else None,
                        "tagColor": tag["color"] if tag else None,
                        "location": patch.get("location", row["location"]),
                        "website": patch.get("website", row["website"]),
                        "latitude": patch.get("latitude", row["latitude"]),
                        "longitude": patch.get("longitude", row["longitude"]),
                        "people": people,
                        "description": patch.get("description", row["description"]),
                        "recurrence": recurrence,
                        "editable": True,
                        "occurrenceStart": original_key,
                        "isOverride": bool(patch),
                        "moved": moved,
                    }

                rrule = _recurrence_rrule(recurrence)
                occurrences = expand_occurrences(
                    master_start, rrule, exdates, range_start, range_end, duration
                )
                for occ in occurrences:
                    occ_key = _iso(occ)
                    item = local_event_item(occ, occ_key, overrides.get(occ_key))
                    occ_start = _parse_datetime(item["start"])
                    occ_end = _parse_datetime(item["end"])
                    if occ_end <= range_start or occ_start >= range_end:
                        continue
                    items.append(item)

                for original_key, patch in overrides.items():
                    if not isinstance(patch, dict) or original_key not in exdate_set or "start_at" not in patch:
                        continue
                    try:
                        original_dt = _parse_datetime(original_key)
                        moved_start = _parse_datetime(patch["start_at"])
                    except ApiError:
                        continue
                    if moved_start == original_dt:
                        continue
                    item = local_event_item(moved_start, original_key, patch, moved=True)
                    occ_start = _parse_datetime(item["start"])
                    occ_end = _parse_datetime(item["end"])
                    if occ_end <= range_start or occ_start >= range_end:
                        continue
                    items.append(item)

            meal_rows = conn.execute(
                "SELECT mp.*, r.name AS recipe_name, r.description AS recipe_description, "
                "r.servings AS recipe_servings, r.ingredients AS recipe_ingredients "
                "FROM meal_plans mp JOIN recipes r ON r.id = mp.recipe_id "
                "WHERE mp.date >= ? AND mp.date < ? ORDER BY mp.date, mp.id",
                (start_key, end_key),
            ).fetchall()
            for row in meal_rows:
                meal_date = _parse_date(row["date"])
                start_dt = datetime.combine(meal_date, time.min)
                end_dt = start_dt + timedelta(days=1)
                recipe = {
                    "id": row["recipe_id"],
                    "name": row["recipe_name"],
                    "description": row["recipe_description"],
                    "servings": row["recipe_servings"],
                    "ingredients": parse_ingredients(row["recipe_ingredients"]),
                }
                meal_label = row["meal_type"].capitalize()
                items.append(
                    {
                        "id": f"meal-{row['id']}",
                        "kind": "meal",
                        "refId": row["id"],
                        "title": f"{meal_label} · {recipe['name']}",
                        "start": _iso(start_dt),
                        "end": _iso(end_dt),
                        "allDay": True,
                        "tagId": meal_tag["id"] if meal_tag else None,
                        "tagName": meal_tag["name"] if meal_tag else "Meal",
                        "tagColor": meal_tag["color"] if meal_tag else "#f97316",
                        "location": "",
                        "description": row["notes"] or "",
                        "recurrence": "",
                        "editable": False,
                        "mealId": row["id"],
                        "mealType": row["meal_type"],
                        "mealDate": row["date"],
                        "notes": row["notes"],
                        "recipeId": row["recipe_id"],
                        "recipe": recipe,
                    }
                )

            synced_rows = conn.execute(
                "SELECT se.*, s.name AS sub_name, s.tag_id AS sub_tag_id, s.color AS sub_color "
                "FROM synced_events se JOIN subscriptions s ON s.id = se.subscription_id "
                "WHERE s.enabled = 1"
            ).fetchall()
            for row in synced_rows:
                tag_id = row["sub_tag_id"]
                tag = tags.get(tag_id)
                base_start = _parse_datetime(row["start_at"])
                base_end = _parse_datetime(row["end_at"])
                duration = max(base_end - base_start, timedelta(0))
                try:
                    exdates = json.loads(row["exdates"] or "[]")
                except ValueError:
                    exdates = []
                occurrences = expand_occurrences(
                    base_start, row["rrule"], exdates, range_start, range_end, duration
                )
                for occ in occurrences:
                    occ_end = occ + duration
                    if occ_end <= range_start or occ >= range_end:
                        continue
                    items.append(
                        {
                            "id": f"sync-{row['subscription_id']}-{row['id']}-{_iso(occ)}",
                            "kind": "synced",
                            "refId": row["id"],
                            "title": row["title"],
                            "start": _iso(occ),
                            "end": _iso(occ_end),
                            "allDay": bool(row["all_day"]),
                            "tagId": tag_id,
                            "tagName": tag["name"] if tag else row["sub_name"],
                            "tagColor": row["sub_color"] or (tag["color"] if tag else "#64748b"),
                            "location": row["location"],
                            "description": row["description"],
                            "recurrence": row["rrule"],
                            "editable": False,
                            "subscriptionId": row["subscription_id"],
                            "subscriptionName": row["sub_name"],
                            "occurrenceStart": _iso(occ),
                        }
                    )

        items.sort(key=lambda item: (item["start"], 0 if item["allDay"] else 1, item["title"].lower()))
        return items

    # -------------------------------------------------------------------- people
    def _person(self, row: sqlite3.Row, event_count: int | None = None) -> dict:
        data = self._person_basic(row)
        if event_count is not None:
            data["eventCount"] = event_count
        return data

    def list_people(self) -> list[dict]:
        with db.db() as conn:
            rows = conn.execute(
                "SELECT p.*, (SELECT COUNT(*) FROM event_people ep WHERE ep.person_id = p.id) "
                "AS event_count FROM people p ORDER BY p.name COLLATE NOCASE, p.id"
            ).fetchall()
        return [self._person(row, row["event_count"]) for row in rows]

    def _get_person_row(self, conn: sqlite3.Connection, person_id: int) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM people WHERE id = ?", (person_id,)).fetchone()
        if not row:
            raise ApiError("Person not found.", 404)
        return row

    def _person_event_count(self, conn: sqlite3.Connection, person_id: int) -> int:
        return conn.execute(
            "SELECT COUNT(*) AS c FROM event_people WHERE person_id = ?", (person_id,)
        ).fetchone()["c"]

    def get_person(self, person_id: int) -> dict:
        with db.db() as conn:
            row = self._get_person_row(conn, person_id)
            return self._person(row, self._person_event_count(conn, person_id))

    def _person_values(self, conn: sqlite3.Connection, data: dict, existing: sqlite3.Row | None = None) -> dict:
        def pick(key, default=None):
            if key in data:
                return data[key]
            if existing is not None and key in existing.keys():
                return existing[key]
            return default

        name = _clean_text(pick("name"), "Name", required=True, max_len=120)
        note = _clean_text(pick("note", ""), "Note", max_len=500)
        color = _clean_color(pick("color"), "Color", default=None)
        if not color:
            if existing is not None:
                color = existing["color"]
            else:
                count = conn.execute("SELECT COUNT(*) AS c FROM people").fetchone()["c"]
                color = PERSON_COLORS[count % len(PERSON_COLORS)]
        return {"name": name, "note": note, "color": color}

    def create_person(self, data: dict) -> dict:
        with db.db() as conn:
            values = self._person_values(conn, data)
            cursor = conn.execute(
                "INSERT INTO people (name, note, color, created_at) VALUES (?, ?, ?, ?)",
                (values["name"], values["note"], values["color"], db.now_iso()),
            )
            row = self._get_person_row(conn, cursor.lastrowid)
            return self._person(row, 0)

    def update_person(self, person_id: int, data: dict) -> dict:
        with db.db() as conn:
            existing = self._get_person_row(conn, person_id)
            values = self._person_values(conn, data, existing)
            conn.execute(
                "UPDATE people SET name = ?, note = ?, color = ? WHERE id = ?",
                (values["name"], values["note"], values["color"], person_id),
            )
            row = self._get_person_row(conn, person_id)
            return self._person(row, self._person_event_count(conn, person_id))

    def delete_person(self, person_id: int) -> None:
        with db.db() as conn:
            self._get_person_row(conn, person_id)
            conn.execute("DELETE FROM people WHERE id = ?", (person_id,))

    # ---------------------------------------------------- integrations: MealDB + geo
    def _mealdb_key(self) -> str:
        key = str(self.get_settings().get("mealdbApiKey") or "").strip()
        return key or os.environ.get("MEALDB_API_KEY", "").strip() or mealdb.DEV_KEY

    def _geoapify_key(self) -> str:
        key = str(self.get_settings().get("geoapifyApiKey") or "").strip()
        return key or os.environ.get("GEOAPIFY_API_KEY", "").strip()

    def search_places(self, query: str | None) -> dict:
        try:
            return geo.search_places(query or "", self._geoapify_key())
        except GeoError as exc:
            raise ApiError(exc.message, exc.status) from exc

    def mealdb_search(self, query: str | None) -> dict:
        try:
            meals = mealdb.search_meals(self._mealdb_key(), query or "")
        except MealDbError as exc:
            raise ApiError(exc.message, exc.status) from exc
        return {"meals": meals, "attribution": mealdb.ATTRIBUTION}

    def mealdb_lookup(self, meal_id: str | None) -> dict:
        try:
            meal = mealdb.lookup_meal(self._mealdb_key(), meal_id or "")
        except MealDbError as exc:
            raise ApiError(exc.message, exc.status) from exc
        meal["attribution"] = mealdb.ATTRIBUTION
        return meal

    def mealdb_random(self) -> dict:
        try:
            meal = mealdb.random_meal(self._mealdb_key())
        except MealDbError as exc:
            raise ApiError(exc.message, exc.status) from exc
        meal["attribution"] = mealdb.ATTRIBUTION
        return meal

    def mealdb_import(self, meal_id: str | None) -> dict:
        meal = self.mealdb_lookup(meal_id)
        payload = {
            "name": meal["name"],
            "description": meal["instructions"],
            "servings": None,
            "ingredients": meal["ingredients"],
            "sourceUrl": meal["sourceUrl"],
            "imageUrl": meal["thumb"],
        }
        with db.db() as conn:
            if payload["sourceUrl"]:
                existing = conn.execute(
                    "SELECT * FROM recipes WHERE source_url = ? ORDER BY id LIMIT 1",
                    (payload["sourceUrl"],),
                ).fetchone()
                if existing:
                    return {"recipe": self._recipe(existing), "existing": True}
            values = self._recipe_values(payload)
            stamp = db.now_iso()
            cursor = conn.execute(
                "INSERT INTO recipes (name, description, servings, ingredients, source_url, image_url, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    values["name"],
                    values["description"],
                    values["servings"],
                    values["ingredients"],
                    values["source_url"],
                    values["image_url"],
                    stamp,
                    stamp,
                ),
            )
            row = self._get_recipe_row(conn, cursor.lastrowid)
            return {"recipe": self._recipe(row), "existing": False}

    # ------------------------------------------------------------------- recipes
    def _recipe(self, row: sqlite3.Row) -> dict:
        return {
            "id": row["id"],
            "name": row["name"],
            "description": row["description"],
            "servings": row["servings"],
            "ingredients": parse_ingredients(row["ingredients"]),
            "sourceUrl": row["source_url"],
            "imageUrl": row["image_url"],
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
        }

    def _get_recipe_row(self, conn: sqlite3.Connection, recipe_id: int) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM recipes WHERE id = ?", (recipe_id,)).fetchone()
        if not row:
            raise ApiError("Recipe not found.", 404)
        return row

    def list_recipes(self) -> list[dict]:
        with db.db() as conn:
            rows = conn.execute(
                "SELECT * FROM recipes ORDER BY name COLLATE NOCASE"
            ).fetchall()
        return [self._recipe(row) for row in rows]

    def _recipe_values(self, data: dict, existing: sqlite3.Row | None = None) -> dict:
        def pick(key, default=None):
            if key in data:
                return data[key]
            if existing is not None:
                return existing[key]
            return default

        def pick_any(keys, default=None):
            for key in keys:
                if key in data:
                    return data[key]
            if existing is not None:
                existing_keys = existing.keys()
                for key in keys:
                    if key in existing_keys:
                        return existing[key]
            return default

        name = _clean_text(pick("name"), "Recipe name", required=True, max_len=160)
        description = _clean_text(pick("description", ""), "Description", max_len=20000)
        servings = _number_or_none(pick("servings"), "Servings")
        source_url = _clean_url(pick_any(("sourceUrl", "source_url"), ""), "Source URL")
        image_url = _clean_url(pick_any(("imageUrl", "image_url"), ""), "Image URL")
        raw_ingredients = pick("ingredients", [])
        if isinstance(raw_ingredients, str):
            try:
                raw_ingredients = json.loads(raw_ingredients)
            except ValueError:
                raw_ingredients = []
        ingredients = parse_ingredients(raw_ingredients)
        if len(ingredients) > 200:
            raise ApiError("A recipe can have at most 200 ingredients.")
        return {
            "name": name,
            "description": description,
            "servings": servings,
            "ingredients": json.dumps(ingredients, ensure_ascii=False),
            "source_url": source_url,
            "image_url": image_url,
        }

    def create_recipe(self, data: dict) -> dict:
        with db.db() as conn:
            values = self._recipe_values(data)
            stamp = db.now_iso()
            cursor = conn.execute(
                "INSERT INTO recipes (name, description, servings, ingredients, source_url, image_url, "
                "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    values["name"],
                    values["description"],
                    values["servings"],
                    values["ingredients"],
                    values["source_url"],
                    values["image_url"],
                    stamp,
                    stamp,
                ),
            )
            row = self._get_recipe_row(conn, cursor.lastrowid)
        return self._recipe(row)

    def update_recipe(self, recipe_id: int, data: dict) -> dict:
        with db.db() as conn:
            existing = self._get_recipe_row(conn, recipe_id)
            values = self._recipe_values(data, existing)
            conn.execute(
                "UPDATE recipes SET name = ?, description = ?, servings = ?, ingredients = ?, "
                "source_url = ?, image_url = ?, updated_at = ? WHERE id = ?",
                (
                    values["name"],
                    values["description"],
                    values["servings"],
                    values["ingredients"],
                    values["source_url"],
                    values["image_url"],
                    db.now_iso(),
                    recipe_id,
                ),
            )
            row = self._get_recipe_row(conn, recipe_id)
        return self._recipe(row)

    def delete_recipe(self, recipe_id: int) -> None:
        with db.db() as conn:
            self._get_recipe_row(conn, recipe_id)
            conn.execute("DELETE FROM recipes WHERE id = ?", (recipe_id,))

    # ---------------------------------------------------------------- meal plans
    def _meal_plan(self, row: sqlite3.Row) -> dict:
        return {
            "id": row["id"],
            "date": row["date"],
            "mealType": row["meal_type"],
            "recipeId": row["recipe_id"],
            "notes": row["notes"],
            "recipe": {
                "id": row["recipe_id"],
                "name": row["recipe_name"],
                "description": row["recipe_description"],
                "servings": row["recipe_servings"],
                "ingredients": parse_ingredients(row["recipe_ingredients"]),
            },
        }

    MEAL_SELECT = (
        "SELECT mp.*, r.name AS recipe_name, r.description AS recipe_description, "
        "r.servings AS recipe_servings, r.ingredients AS recipe_ingredients "
        "FROM meal_plans mp JOIN recipes r ON r.id = mp.recipe_id"
    )

    def list_meal_plans(self, start_text: str | None, end_text: str | None) -> list[dict]:
        if not start_text or not end_text:
            raise ApiError("start and end query parameters are required.")
        start_date = _parse_date(start_text, "Start")
        end_date = _parse_date(end_text, "End")
        if end_date <= start_date:
            raise ApiError("The planner range end must be after the start.")
        with db.db() as conn:
            rows = conn.execute(
                self.MEAL_SELECT
                + " WHERE mp.date >= ? AND mp.date < ? "
                "ORDER BY mp.date, CASE mp.meal_type WHEN 'breakfast' THEN 0 "
                "WHEN 'lunch' THEN 1 WHEN 'dinner' THEN 2 ELSE 3 END, mp.id",
                (_date_iso(start_date), _date_iso(end_date)),
            ).fetchall()
        return [self._meal_plan(row) for row in rows]

    def _get_meal_plan_row(self, conn: sqlite3.Connection, meal_id: int) -> sqlite3.Row:
        row = conn.execute(self.MEAL_SELECT + " WHERE mp.id = ?", (meal_id,)).fetchone()
        if not row:
            raise ApiError("Meal plan entry not found.", 404)
        return row

    def create_meal_plan(self, data: dict) -> dict:
        meal_date = _parse_date(data.get("date"), "Date")
        meal_type = str(data.get("mealType") or "").strip().lower()
        if meal_type not in MEAL_TYPES:
            raise ApiError("Meal type must be breakfast, lunch, dinner, or snack.")
        try:
            recipe_id = int(data.get("recipeId"))
        except (TypeError, ValueError) as exc:
            raise ApiError("A recipe is required.") from exc
        notes = _clean_text(data.get("notes", ""), "Notes", max_len=2000)
        with db.db() as conn:
            self._get_recipe_row(conn, recipe_id)
            cursor = conn.execute(
                "INSERT INTO meal_plans (date, meal_type, recipe_id, notes, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (_date_iso(meal_date), meal_type, recipe_id, notes, db.now_iso()),
            )
            row = self._get_meal_plan_row(conn, cursor.lastrowid)
        return self._meal_plan(row)

    def update_meal_plan(self, meal_id: int, data: dict) -> dict:
        with db.db() as conn:
            existing = self._get_meal_plan_row(conn, meal_id)
            meal_date = (
                _parse_date(data.get("date"), "Date")
                if "date" in data
                else _parse_date(existing["date"])
            )
            meal_type = (
                str(data.get("mealType") or "").strip().lower()
                if "mealType" in data
                else existing["meal_type"]
            )
            if meal_type not in MEAL_TYPES:
                raise ApiError("Meal type must be breakfast, lunch, dinner, or snack.")
            if "recipeId" in data:
                try:
                    recipe_id = int(data.get("recipeId"))
                except (TypeError, ValueError) as exc:
                    raise ApiError("A recipe is required.") from exc
            else:
                recipe_id = existing["recipe_id"]
            self._get_recipe_row(conn, recipe_id)
            notes = (
                _clean_text(data.get("notes", ""), "Notes", max_len=2000)
                if "notes" in data
                else existing["notes"]
            )
            conn.execute(
                "UPDATE meal_plans SET date = ?, meal_type = ?, recipe_id = ?, notes = ? WHERE id = ?",
                (_date_iso(meal_date), meal_type, recipe_id, notes, meal_id),
            )
            row = self._get_meal_plan_row(conn, meal_id)
        return self._meal_plan(row)

    def delete_meal_plan(self, meal_id: int) -> None:
        with db.db() as conn:
            row = conn.execute("SELECT id FROM meal_plans WHERE id = ?", (meal_id,)).fetchone()
            if not row:
                raise ApiError("Meal plan entry not found.", 404)
            conn.execute("DELETE FROM meal_plans WHERE id = ?", (meal_id,))

    # -------------------------------------------------------------------- grocery
    def _grocery(self, row: sqlite3.Row) -> dict:
        return {
            "id": row["id"],
            "name": row["name"],
            "quantity": row["quantity"],
            "unit": row["unit"],
            "category": row["category"],
            "checked": bool(row["checked"]),
            "recipeId": row["recipe_id"],
            "createdAt": row["created_at"],
        }

    def _get_grocery_row(self, conn: sqlite3.Connection, item_id: int) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM grocery_items WHERE id = ?", (item_id,)).fetchone()
        if not row:
            raise ApiError("Grocery item not found.", 404)
        return row

    def list_grocery(self) -> list[dict]:
        with db.db() as conn:
            rows = conn.execute(
                "SELECT * FROM grocery_items ORDER BY checked ASC, category COLLATE NOCASE, "
                "name COLLATE NOCASE, id"
            ).fetchall()
        return [self._grocery(row) for row in rows]

    def _grocery_values(self, data: dict, existing: sqlite3.Row | None = None) -> dict:
        def pick(key, default=None):
            if key in data:
                return data[key]
            if existing is not None:
                return existing[key]
            return default

        name = _clean_text(pick("name"), "Item name", required=True, max_len=120)
        quantity = _number_or_none(pick("quantity"), "Quantity", allow_zero=False)
        unit = _clean_text(pick("unit", ""), "Unit", max_len=40)
        category = _clean_text(pick("category", CATEGORY_DEFAULT), "Category", max_len=60) or CATEGORY_DEFAULT
        checked = bool(pick("checked", False))
        recipe_id = existing["recipe_id"] if existing is not None else None
        return {
            "name": name,
            "quantity": quantity,
            "unit": unit,
            "category": category,
            "checked": 1 if checked else 0,
            "recipe_id": recipe_id,
        }

    def create_grocery_item(self, data: dict) -> dict:
        with db.db() as conn:
            values = self._grocery_values(data)
            cursor = conn.execute(
                "INSERT INTO grocery_items (name, quantity, unit, category, checked, recipe_id, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    values["name"],
                    values["quantity"],
                    values["unit"],
                    values["category"],
                    values["checked"],
                    values["recipe_id"],
                    db.now_iso(),
                ),
            )
            row = self._get_grocery_row(conn, cursor.lastrowid)
        return self._grocery(row)

    def update_grocery_item(self, item_id: int, data: dict) -> dict:
        with db.db() as conn:
            existing = self._get_grocery_row(conn, item_id)
            values = self._grocery_values(data, existing)
            conn.execute(
                "UPDATE grocery_items SET name = ?, quantity = ?, unit = ?, category = ?, checked = ? "
                "WHERE id = ?",
                (
                    values["name"],
                    values["quantity"],
                    values["unit"],
                    values["category"],
                    values["checked"],
                    item_id,
                ),
            )
            row = self._get_grocery_row(conn, item_id)
        return self._grocery(row)

    def delete_grocery_item(self, item_id: int) -> None:
        with db.db() as conn:
            self._get_grocery_row(conn, item_id)
            conn.execute("DELETE FROM grocery_items WHERE id = ?", (item_id,))

    def clear_checked_grocery(self) -> list[dict]:
        with db.db() as conn:
            conn.execute("DELETE FROM grocery_items WHERE checked = 1")
        return self.list_grocery()

    def check_all_grocery(self) -> list[dict]:
        with db.db() as conn:
            conn.execute("UPDATE grocery_items SET checked = 1 WHERE checked = 0")
        return self.list_grocery()

    def clear_all_grocery(self) -> list[dict]:
        with db.db() as conn:
            conn.execute("DELETE FROM grocery_items")
        return self.list_grocery()

    def add_recipe_to_grocery(self, recipe_id, multiplier=1.0) -> dict:
        try:
            recipe_id = int(recipe_id)
        except (TypeError, ValueError) as exc:
            raise ApiError("A recipe is required.") from exc
        multiplier = _number_or_none(multiplier if multiplier not in (None, "") else 1, "Multiplier")
        if multiplier is None or multiplier > 100:
            raise ApiError("Multiplier must be between 0 and 100.")
        added = 0
        merged = 0
        with db.db() as conn:
            recipe = self._get_recipe_row(conn, recipe_id)
            ingredients = parse_ingredients(recipe["ingredients"])
            if not ingredients:
                raise ApiError("This recipe has no ingredients to add.")
            stamp = db.now_iso()
            for ing in ingredients:
                quantity = ing["quantity"]
                if quantity is not None:
                    quantity = round(quantity * multiplier, 4)
                unit = ing["unit"]
                existing = None
                if quantity is not None:
                    existing = conn.execute(
                        "SELECT * FROM grocery_items WHERE checked = 0 AND quantity IS NOT NULL "
                        "AND lower(name) = lower(?) AND lower(unit) = lower(?) ORDER BY id LIMIT 1",
                        (ing["name"], unit),
                    ).fetchone()
                if existing:
                    conn.execute(
                        "UPDATE grocery_items SET quantity = ?, category = ? WHERE id = ?",
                        (round((existing["quantity"] or 0) + quantity, 4), ing["category"], existing["id"]),
                    )
                    merged += 1
                else:
                    conn.execute(
                        "INSERT INTO grocery_items (name, quantity, unit, category, checked, recipe_id, created_at) "
                        "VALUES (?, ?, ?, ?, 0, ?, ?)",
                        (ing["name"], quantity, unit, ing["category"], recipe_id, stamp),
                    )
                    added += 1
        return {"added": added, "merged": merged, "items": self.list_grocery()}

    # --------------------------------------------------------------- subscriptions
    def _subscription(self, conn: sqlite3.Connection, row: sqlite3.Row) -> dict:
        tag = None
        if row["tag_id"]:
            tag_row = conn.execute("SELECT * FROM tags WHERE id = ?", (row["tag_id"],)).fetchone()
            if tag_row:
                tag = self._tag(tag_row)
        event_count = conn.execute(
            "SELECT COUNT(*) AS c FROM synced_events WHERE subscription_id = ?", (row["id"],)
        ).fetchone()["c"]
        return {
            "id": row["id"],
            "name": row["name"],
            "url": row["url"],
            "tagId": row["tag_id"],
            "tagName": tag["name"] if tag else None,
            "tagColor": tag["color"] if tag else None,
            "color": row["color"],
            "lastSyncedAt": row["last_synced_at"],
            "lastStatus": row["last_status"],
            "lastError": row["last_error"],
            "enabled": bool(row["enabled"]),
            "eventCount": event_count,
            "createdAt": row["created_at"],
        }

    def _get_subscription_row(self, conn: sqlite3.Connection, sub_id: int) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        if not row:
            raise ApiError("Synced calendar not found.", 404)
        return row

    def list_subscriptions(self) -> list[dict]:
        with db.db() as conn:
            rows = conn.execute("SELECT * FROM subscriptions ORDER BY id").fetchall()
            return [self._subscription(conn, row) for row in rows]

    def _get_subscription(self, sub_id: int) -> dict:
        with db.db() as conn:
            row = self._get_subscription_row(conn, sub_id)
            return self._subscription(conn, row)

    def _validate_feed_url(self, value) -> str:
        url = _clean_text(value, "Calendar URL", required=True, max_len=2000)
        lower = url.lower()
        if not (lower.startswith("http://") or lower.startswith("https://") or lower.startswith("webcal://")):
            raise ApiError("Calendar URL must start with http://, https://, or webcal://.")
        return url

    def create_subscription(self, data: dict) -> dict:
        name = _clean_text(data.get("name"), "Calendar name", required=True, max_len=120)
        url = self._validate_feed_url(data.get("url"))
        color = _clean_color(data.get("color"), "Color", default=None)
        enabled = 1 if data.get("enabled", True) else 0
        with db.db() as conn:
            tag_id = self._validate_tag_id(conn, data.get("tagId"))
            cursor = conn.execute(
                "INSERT INTO subscriptions (name, url, tag_id, color, enabled, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (name, url, tag_id, color, enabled, db.now_iso()),
            )
            sub_id = cursor.lastrowid
        result = self.sync_subscription(sub_id)
        return result

    def update_subscription(self, sub_id: int, data: dict) -> dict:
        with db.db() as conn:
            existing = self._get_subscription_row(conn, sub_id)
            name = (
                _clean_text(data.get("name"), "Calendar name", required=True, max_len=120)
                if "name" in data
                else existing["name"]
            )
            url = self._validate_feed_url(data.get("url")) if "url" in data else existing["url"]
            tag_id = (
                self._validate_tag_id(conn, data.get("tagId"))
                if "tagId" in data
                else existing["tag_id"]
            )
            color = (
                _clean_color(data.get("color"), "Color", default=None)
                if "color" in data
                else existing["color"]
            )
            enabled = (
                (1 if data.get("enabled") else 0) if "enabled" in data else existing["enabled"]
            )
            conn.execute(
                "UPDATE subscriptions SET name = ?, url = ?, tag_id = ?, color = ?, enabled = ? "
                "WHERE id = ?",
                (name, url, tag_id, color, enabled, sub_id),
            )
        return self._get_subscription(sub_id)

    def delete_subscription(self, sub_id: int) -> None:
        with db.db() as conn:
            self._get_subscription_row(conn, sub_id)
            conn.execute("DELETE FROM subscriptions WHERE id = ?", (sub_id,))

    def _sync_subscription_locked(self, sub_id: int) -> dict:
        with db.db() as conn:
            row = self._get_subscription_row(conn, sub_id)
            url = row["url"]
        try:
            text = fetch_ics(url)
            events = parse_ics(text)
            masters: dict[str, dict] = {}
            exceptions: list[dict] = []
            for event in events:
                if event.get("recurrence_id"):
                    exceptions.append(event)
                else:
                    uid = event["uid"]
                    if uid in masters:
                        # Duplicate UID without RECURRENCE-ID: keep both using a stable suffix.
                        uid = f"{uid}#dup-{len(masters)}"
                        event = dict(event)
                        event["uid"] = uid
                    masters[uid] = event
            for event in exceptions:
                uid = event["uid"]
                rid = event["recurrence_id"]
                if uid in masters:
                    master = masters[uid]
                    master["exdates"] = sorted(set(master.get("exdates", []) + [rid]))
                clone = dict(event)
                clone["uid"] = f"{uid}#exception-{rid}"
                clone["rrule"] = ""
                clone["exdates"] = []
                clone["recurrence_id"] = None
                masters[clone["uid"]] = clone

            with db.db() as conn:
                conn.execute("DELETE FROM synced_events WHERE subscription_id = ?", (sub_id,))
                for event in masters.values():
                    conn.execute(
                        "INSERT INTO synced_events (subscription_id, uid, title, description, location, "
                        "start_at, end_at, all_day, rrule, exdates, recurrence_id, raw_json) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (
                            sub_id,
                            event["uid"][:1000],
                            event["title"][:300],
                            event["description"][:20000],
                            event["location"][:500],
                            _iso(event["start"]),
                            _iso(event["end"]),
                            1 if event["all_day"] else 0,
                            event["rrule"],
                            json.dumps(event.get("exdates", [])),
                            event.get("recurrence_id"),
                            "{}",
                        ),
                    )
                stamp = db.now_iso()
                count = len(masters)
                conn.execute(
                    "UPDATE subscriptions SET last_synced_at = ?, last_status = ?, last_error = '' "
                    "WHERE id = ?",
                    (stamp, f"{count} event{'s' if count != 1 else ''}", sub_id),
                )
        except Exception as exc:  # keep any previous events if a refresh fails
            message = str(exc) or "Calendar sync failed."
            with db.db() as conn:
                conn.execute(
                    "UPDATE subscriptions SET last_status = 'error', last_error = ? WHERE id = ?",
                    (message[:1000], sub_id),
                )
        result = self._get_subscription(sub_id)
        return result

    def sync_subscription(self, sub_id: int) -> dict:
        with self._sync_lock:
            return self._sync_subscription_locked(sub_id)

    def sync_all(self) -> list[dict]:
        results = []
        with self._sync_lock:
            with db.db() as conn:
                rows = conn.execute(
                    "SELECT id FROM subscriptions WHERE enabled = 1 ORDER BY id"
                ).fetchall()
            for row in rows:
                results.append(self._sync_subscription_locked(row["id"]))
        return results

    # --------------------------------------------------------------------- export
    def export_ics(self) -> str:
        def esc(value: str) -> str:
            return (
                str(value or "")
                .replace("\\", "\\\\")
                .replace(";", "\\;")
                .replace(",", "\\,")
                .replace("\r\n", "\\n")
                .replace("\n", "\\n")
            )

        def fold(line: str) -> str:
            if len(line) <= 73:
                return line
            chunks = [line[:73]]
            rest = line[73:]
            while rest:
                chunks.append(" " + rest[:72])
                rest = rest[72:]
            return "\r\n".join(chunks)

        lines = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//GioCalendar//Calendar//EN",
            "CALSCALE:GREGORIAN",
            "METHOD:PUBLISH",
            "X-WR-CALNAME:GioCalendar",
        ]
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        with db.db() as conn:
            tags = {row["id"]: row for row in conn.execute("SELECT * FROM tags").fetchall()}
            for row in conn.execute("SELECT * FROM events ORDER BY start_at").fetchall():
                start_dt = _parse_datetime(row["start_at"])
                end_dt = _parse_datetime(row["end_at"])
                lines.append("BEGIN:VEVENT")
                lines.append(f"UID:event-{row['id']}@giocalendar")
                lines.append(f"DTSTAMP:{stamp}")
                if row["all_day"]:
                    lines.append(f"DTSTART;VALUE=DATE:{start_dt.strftime('%Y%m%d')}")
                    lines.append(f"DTEND;VALUE=DATE:{end_dt.strftime('%Y%m%d')}")
                else:
                    lines.append(f"DTSTART:{start_dt.strftime('%Y%m%dT%H%M%S')}")
                    lines.append(f"DTEND:{end_dt.strftime('%Y%m%dT%H%M%S')}")
                if row["recurrence"]:
                    lines.append(f"RRULE:{_recurrence_rrule(row['recurrence'])}")
                lines.append(f"SUMMARY:{esc(row['title'])}")
                if row["description"]:
                    lines.append(f"DESCRIPTION:{esc(row['description'])}")
                if row["location"]:
                    lines.append(f"LOCATION:{esc(row['location'])}")
                tag = tags.get(row["tag_id"])
                if tag:
                    lines.append(f"CATEGORIES:{esc(tag['name'])}")
                lines.append("END:VEVENT")

            meal_rows = conn.execute(
                "SELECT mp.*, r.name AS recipe_name, r.ingredients AS recipe_ingredients "
                "FROM meal_plans mp JOIN recipes r ON r.id = mp.recipe_id ORDER BY mp.date, mp.id"
            ).fetchall()
            for row in meal_rows:
                meal_date = _parse_date(row["date"])
                end_date = meal_date + timedelta(days=1)
                ingredients = parse_ingredients(row["recipe_ingredients"])
                ingredient_lines = []
                for ing in ingredients:
                    amount = " ".join(
                        p for p in (_format_qty(ing["quantity"]), ing["unit"], ing["name"]) if p
                    )
                    ingredient_lines.append(f"- {amount}")
                description = "\n".join(ingredient_lines)
                if row["notes"]:
                    description = (description + "\n\n" + row["notes"]).strip()
                lines.append("BEGIN:VEVENT")
                lines.append(f"UID:meal-{row['id']}@giocalendar")
                lines.append(f"DTSTAMP:{stamp}")
                lines.append(f"DTSTART;VALUE=DATE:{meal_date.strftime('%Y%m%d')}")
                lines.append(f"DTEND;VALUE=DATE:{end_date.strftime('%Y%m%d')}")
                lines.append(f"SUMMARY:{esc(row['meal_type'].capitalize() + ' · ' + row['recipe_name'])}")
                if description:
                    lines.append(f"DESCRIPTION:{esc(description)}")
                lines.append("CATEGORIES:Meal")
                lines.append("END:VEVENT")
        lines.append("END:VCALENDAR")
        return "\r\n".join(fold(line) for line in lines) + "\r\n"

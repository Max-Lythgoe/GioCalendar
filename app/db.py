"""SQLite storage helpers for GioCalendar."""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

DEFAULT_PALETTE_ID = "brick-blush"

# Palette channels: neutral surfaces/borders, primary accent, soft highlights, secondary text tones.
PALETTES = {
    "brick-blush": {
        "name": "Brick & Blush",
        "neutral": "#d6dce0",
        "primary": "#912d21",
        "soft": "#f4d1cd",
        "secondary": "#665e52",
    },
    "ocean-sand": {
        "name": "Ocean & Sand",
        "neutral": "#d9e4ea",
        "primary": "#1f5f8b",
        "soft": "#d8eaf4",
        "secondary": "#5b6670",
    },
    "forest-sage": {
        "name": "Forest & Sage",
        "neutral": "#dde4dc",
        "primary": "#2f6b4f",
        "soft": "#d6e7d8",
        "secondary": "#59634f",
    },
    "plum-rose": {
        "name": "Plum & Rose",
        "neutral": "#e4dee8",
        "primary": "#7b3f73",
        "soft": "#f0dde9",
        "secondary": "#60556b",
    },
    "amber-ink": {
        "name": "Amber & Ink",
        "neutral": "#e8e1d5",
        "primary": "#b45309",
        "soft": "#f6e3c5",
        "secondary": "#5c5142",
    },
    "teal-mist": {
        "name": "Teal & Mist",
        "neutral": "#d7e2e3",
        "primary": "#0f766e",
        "soft": "#d1ece7",
        "secondary": "#4d5f60",
    },
}

DEFAULT_SETTINGS = {
    "accentColor": "#912d21",
    "palette": DEFAULT_PALETTE_ID,
    "theme": "light",
    "weekStart": "1",
    "mealdbApiKey": "1",
    "geoapifyApiKey": "",
    "initialized": "1",
}

DEFAULT_TAGS = [
    ("Work", "#4f6ef7", 0),
    ("Meal", "#f97316", 1),
    ("Birthday", "#ec4899", 0),
    ("Movie", "#8b5cf6", 0),
    ("Holidays", "#10b981", 0),
    ("Events", "#0ea5e9", 0),
    ("Payday", "#15803d", 0),
]


def data_dir() -> Path:
    return Path(os.environ.get("DATA_DIR", str(BASE_DIR / "data")))


def db_path() -> str:
    override = os.environ.get("GIOCALENDAR_DB_PATH")
    if override:
        return override
    return str(data_dir() / "giocalendar.db")


def now_local() -> datetime:
    return datetime.now().replace(microsecond=0)


def now_iso() -> str:
    return now_local().isoformat(timespec="seconds")


def connect() -> sqlite3.Connection:
    path = db_path()
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


@contextmanager
def db():
    conn = connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color TEXT NOT NULL DEFAULT '#6366f1',
    system INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    website TEXT NOT NULL DEFAULT '',
    latitude REAL,
    longitude REAL,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    all_day INTEGER NOT NULL DEFAULT 0,
    tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
    recurrence TEXT NOT NULL DEFAULT '',
    exdates TEXT NOT NULL DEFAULT '[]',
    overrides TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    servings REAL,
    ingredients TEXT NOT NULL DEFAULT '[]',
    source_url TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS people (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#665e52',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS event_people (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    PRIMARY KEY (event_id, person_id)
);

CREATE INDEX IF NOT EXISTS idx_event_people_person ON event_people(person_id);

CREATE TABLE IF NOT EXISTS meal_plans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    meal_type TEXT NOT NULL,
    recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS grocery_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    quantity REAL,
    unit TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'Other',
    checked INTEGER NOT NULL DEFAULT 0,
    recipe_id INTEGER REFERENCES recipes(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    tag_id INTEGER REFERENCES tags(id) ON DELETE SET NULL,
    color TEXT,
    last_synced_at TEXT,
    last_status TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS synced_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subscription_id INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
    uid TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    all_day INTEGER NOT NULL DEFAULT 0,
    rrule TEXT NOT NULL DEFAULT '',
    exdates TEXT NOT NULL DEFAULT '[]',
    recurrence_id TEXT,
    raw_json TEXT NOT NULL DEFAULT '{}',
    UNIQUE(subscription_id, uid)
);

CREATE INDEX IF NOT EXISTS idx_events_start ON events(start_at);
CREATE INDEX IF NOT EXISTS idx_meal_plans_date ON meal_plans(date);
CREATE INDEX IF NOT EXISTS idx_synced_sub ON synced_events(subscription_id);
CREATE INDEX IF NOT EXISTS idx_grocery_checked ON grocery_items(checked);
"""


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    columns = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in columns:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db() -> None:
    with db() as conn:
        conn.executescript(SCHEMA)
        conn.execute("PRAGMA journal_mode = WAL")
        # Upgrade databases created before these optional fields existed.
        _ensure_column(conn, "events", "website", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "events", "latitude", "REAL")
        _ensure_column(conn, "events", "longitude", "REAL")
        _ensure_column(conn, "events", "exdates", "TEXT NOT NULL DEFAULT '[]'")
        _ensure_column(conn, "events", "overrides", "TEXT NOT NULL DEFAULT '{}'")
        _ensure_column(conn, "recipes", "source_url", "TEXT NOT NULL DEFAULT ''")
        _ensure_column(conn, "recipes", "image_url", "TEXT NOT NULL DEFAULT ''")
        initialized = conn.execute(
            "SELECT value FROM settings WHERE key = 'initialized'"
        ).fetchone()
        existing_palette = conn.execute(
            "SELECT value FROM settings WHERE key = 'palette'"
        ).fetchone()
        if not initialized:
            stamp = now_iso()
            for key, value in DEFAULT_SETTINGS.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                    (key, value),
                )
            for name, color, system in DEFAULT_TAGS:
                conn.execute(
                    "INSERT OR IGNORE INTO tags (name, color, system, created_at) "
                    "VALUES (?, ?, ?, ?)",
                    (name, color, system, stamp),
                )
        else:
            for key, value in DEFAULT_SETTINGS.items():
                if key != "initialized":
                    conn.execute(
                        "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                        (key, value),
                    )
            # Upgrade older databases: when the palette setting didn't exist yet,
            # move the old default indigo accent to the new default brick accent.
            if not existing_palette:
                accent = conn.execute(
                    "SELECT value FROM settings WHERE key = 'accentColor'"
                ).fetchone()
                if accent and accent["value"].lower() == "#4f6ef7":
                    conn.execute(
                        "UPDATE settings SET value = ? WHERE key = 'accentColor'",
                        (PALETTES[DEFAULT_PALETTE_ID]["primary"],),
                    )
        # Add the Payday tag once for databases created before it existed.
        payday_marker = conn.execute(
            "SELECT value FROM settings WHERE key = 'paydayTagSeeded'"
        ).fetchone()
        if not payday_marker:
            existing_payday = conn.execute(
                "SELECT id FROM tags WHERE name = 'Payday' COLLATE NOCASE"
            ).fetchone()
            if not existing_payday:
                conn.execute(
                    "INSERT INTO tags (name, color, system, created_at) "
                    "VALUES ('Payday', '#15803d', 0, ?)",
                    (now_iso(),),
                )
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES ('paydayTagSeeded', '1')"
            )
        # The meal tag is structural: meal plans are shown through it.
        meal = conn.execute("SELECT id FROM tags WHERE system = 1").fetchone()
        if not meal:
            existing = conn.execute(
                "SELECT id FROM tags WHERE name = 'Meal' COLLATE NOCASE"
            ).fetchone()
            if existing:
                conn.execute("UPDATE tags SET system = 1 WHERE id = ?", (existing["id"],))
            else:
                conn.execute(
                    "INSERT INTO tags (name, color, system, created_at) "
                    "VALUES ('Meal', '#f97316', 1, ?)",
                    (now_iso(),),
                )


def parse_ingredients(raw: str | list | None) -> list[dict]:
    if isinstance(raw, list):
        data = raw
    else:
        try:
            data = json.loads(raw or "[]")
        except (ValueError, TypeError):
            data = []
    result = []
    if not isinstance(data, list):
        return result
    for item in data:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name", "")).strip()
        if not name:
            continue
        qty = item.get("quantity")
        try:
            qty = float(qty) if qty not in (None, "") else None
        except (ValueError, TypeError):
            qty = None
        if qty is not None and qty <= 0:
            qty = None
        result.append(
            {
                "name": name[:120],
                "quantity": qty,
                "unit": str(item.get("unit", "") or "").strip()[:40],
                "category": str(item.get("category", "") or "Other").strip()[:60]
                or "Other",
            }
        )
    return result

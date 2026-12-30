"""End-to-end and unit tests for GioCalendar (stdlib unittest only)."""

from __future__ import annotations

import http.cookiejar
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from app import db, mealdb
from app.ics import expand_occurrences, parse_ics
from app.server import create_server
from app.store import Store

FEED_TEXT = """BEGIN:VCALENDAR\r
VERSION:2.0\r
PRODID:-//Test//Feed//EN\r
BEGIN:VEVENT\r
UID:holiday-1\r
SUMMARY:New Year's Day\r
DTSTART;VALUE=DATE:20260101\r
DTEND;VALUE=DATE:20260102\r
RRULE:FREQ=YEARLY\r
END:VEVENT\r
BEGIN:VEVENT\r
UID:standup\r
SUMMARY:Team standup\r
DESCRIPTION:Weekly sync\\, bring notes\r
DTSTART:20261228T090000\r
DTEND:20261228T093000\r
RRULE:FREQ=WEEKLY;COUNT=4\r
END:VEVENT\r
END:VCALENDAR\r
"""


class FeedHandler(BaseHTTPRequestHandler):
    feed_text = FEED_TEXT
    fail = False

    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path != "/feed.ics" or FeedHandler.fail:
            body = b"Server error"
            self.send_response(500)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = FeedHandler.feed_text.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/calendar; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class BaseApiTest(unittest.TestCase):
    env_keys = ("GIOCALENDAR_DB_PATH", "APP_PASSWORD", "APP_SECRET", "GIOCALENDAR_LOG")

    def setUp(self):
        self._old_env = {key: os.environ.get(key) for key in self.env_keys}
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["GIOCALENDAR_DB_PATH"] = os.path.join(self.tmp.name, "test.db")
        os.environ["GIOCALENDAR_LOG"] = "0"
        os.environ.pop("APP_PASSWORD", None)
        os.environ.pop("APP_SECRET", None)
        db.init_db()
        self.server = create_server("127.0.0.1", 0)
        self.thread = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.03}, daemon=True
        )
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        for key, value in self._old_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.tmp.cleanup()

    def request(self, method, path, body=None, base=None, opener=None):
        data = None
        headers = {}
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request((base or self.base) + path, data=data, method=method, headers=headers)
        try:
            with (opener or self.opener).open(req, timeout=10) as resp:
                raw = resp.read()
                status = resp.status
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            exc.close()
            status = exc.code
        if raw and raw.lstrip()[:1] in (b"{", b"["):
            return status, json.loads(raw.decode("utf-8"))
        return status, raw.decode("utf-8")

    def tag_by_name(self, name):
        status, tags = self.request("GET", "/api/tags")
        self.assertEqual(status, 200)
        return next(tag for tag in tags if tag["name"] == name)


class ApiTests(BaseApiTest):
    def test_bootstrap_and_health(self):
        status, data = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])

        status, data = self.request("GET", "/api/bootstrap")
        self.assertEqual(status, 200)
        self.assertEqual(data["settings"]["accentColor"], "#912d21")
        self.assertEqual(data["settings"]["palette"], "brick-blush")
        self.assertEqual(data["settings"]["weekStart"], 1)
        self.assertEqual(data["settings"]["mealdbApiKey"], "1")
        self.assertEqual(data["settings"]["geoapifyApiKey"], "")
        self.assertEqual(data["people"], [])
        names = [tag["name"] for tag in data["tags"]]
        for expected in ("Work", "Meal", "Birthday", "Movie", "Holidays", "Events", "Payday"):
            self.assertIn(expected, names)
        meal = next(tag for tag in data["tags"] if tag["name"] == "Meal")
        self.assertTrue(meal["system"])

    def test_static_icons_are_served(self):
        for name in ("calendar", "star", "gear", "cart-shopping", "party-horn", "magnifying-glass-solid-full", "plus-solid-full", "giocalendar", "giocalendar-app"):
            status, body = self.request("GET", f"/icons/{name}.svg")
            self.assertEqual(status, 200)
            self.assertIn("<svg", body)

    def test_settings_validation_and_update(self):
        status, data = self.request(
            "PUT", "/api/settings", {"accentColor": "#E11D48", "theme": "dark", "weekStart": 0}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["accentColor"], "#e11d48")
        self.assertEqual(data["theme"], "dark")
        self.assertEqual(data["weekStart"], 0)
        self.assertEqual(data["palette"], "brick-blush")

        # Selecting a palette adopts its primary color as the accent.
        status, data = self.request("PUT", "/api/settings", {"palette": "forest-sage"})
        self.assertEqual(status, 200)
        self.assertEqual(data["palette"], "forest-sage")
        self.assertEqual(data["accentColor"], "#2f6b4f")

        # A custom accent in the same request overrides the palette primary.
        status, data = self.request(
            "PUT", "/api/settings", {"palette": "ocean-sand", "accentColor": "#123456"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["palette"], "ocean-sand")
        self.assertEqual(data["accentColor"], "#123456")

        status, error = self.request("PUT", "/api/settings", {"palette": "neon-dreams"})
        self.assertEqual(status, 400)
        self.assertIn("palette", error["error"].lower())

        status, error = self.request("PUT", "/api/settings", {"accentColor": "red"})
        self.assertEqual(status, 400)
        self.assertIn("hex", error["error"].lower())

        status, error = self.request("PUT", "/api/settings", {"theme": "neon"})
        self.assertEqual(status, 400)

        status, data = self.request(
            "PUT", "/api/settings", {"mealdbApiKey": "  test-meal-key  ", "geoapifyApiKey": "geo-key"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["mealdbApiKey"], "test-meal-key")
        self.assertEqual(data["geoapifyApiKey"], "geo-key")

        status, _ = self.request("PUT", "/api/settings", {"mealdbApiKey": "x" * 121})
        self.assertEqual(status, 400)

    def test_tags_crud_and_system_protection(self):
        status, tag = self.request("POST", "/api/tags", {"name": "Travel", "color": "#0ea5e9"})
        self.assertEqual(status, 201)
        self.assertEqual(tag["name"], "Travel")

        status, _ = self.request("POST", "/api/tags", {"name": "travel", "color": "#000000"})
        self.assertEqual(status, 409)

        status, updated = self.request(
            "PUT", f"/api/tags/{tag['id']}", {"name": "Trips", "color": "#10b981"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(updated["name"], "Trips")
        self.assertEqual(updated["color"], "#10b981")

        status, _ = self.request("DELETE", f"/api/tags/{tag['id']}")
        self.assertEqual(status, 200)

        meal = self.tag_by_name("Meal")
        status, error = self.request("DELETE", f"/api/tags/{meal['id']}")
        self.assertEqual(status, 400)
        self.assertIn("cannot be deleted", error["error"])

    def test_event_crud_calendar_and_validation(self):
        work = self.tag_by_name("Work")
        payload = {
            "title": "Dentist",
            "description": "Bring insurance card",
            "location": "Main St",
            "start": "2026-12-28T09:00:00",
            "end": "2026-12-28T10:00:00",
            "allDay": False,
            "tagId": work["id"],
            "recurrence": "",
        }
        status, event = self.request("POST", "/api/events", payload)
        self.assertEqual(status, 201)
        self.assertEqual(event["title"], "Dentist")

        status, events = self.request("GET", "/api/calendar?start=2026-12-28&end=2026-12-29")
        self.assertEqual(status, 200)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["kind"], "event")
        self.assertEqual(events[0]["refId"], event["id"])
        self.assertEqual(events[0]["tagName"], "Work")
        self.assertEqual(events[0]["start"], "2026-12-28T09:00:00")

        status, error = self.request(
            "POST",
            "/api/events",
            {**payload, "start": "2026-12-28T11:00:00", "end": "2026-12-28T10:00:00"},
        )
        self.assertEqual(status, 400)
        self.assertIn("after start", error["error"])

        # Switching an event to all-day keeps the start date and makes a one-day event.
        status, updated = self.request(
            "PUT", f"/api/events/{event['id']}", {"title": "Dentist (moved)", "allDay": True, "end": None}
        )
        self.assertEqual(status, 200)
        self.assertEqual(updated["title"], "Dentist (moved)")
        self.assertTrue(updated["allDay"])
        self.assertEqual(updated["start"], "2026-12-28T00:00:00")
        self.assertEqual(updated["end"], "2026-12-29T00:00:00")

        status, _ = self.request("DELETE", f"/api/events/{event['id']}")
        self.assertEqual(status, 200)
        status, events = self.request("GET", "/api/calendar?start=2026-12-28&end=2026-12-29")
        self.assertEqual(events, [])

    def test_people_crud_and_event_link(self):
        status, person = self.request("POST", "/api/people", {"name": "Sam", "note": "Loves movies"})
        self.assertEqual(status, 201)
        self.assertEqual(person["name"], "Sam")
        self.assertEqual(person["note"], "Loves movies")
        self.assertEqual(person["eventCount"], 0)
        self.assertRegex(person["color"], r"^#[0-9a-fA-F]{6}$")

        status, people = self.request("GET", "/api/people")
        self.assertEqual(status, 200)
        self.assertEqual(len(people), 1)

        status, updated = self.request(
            "PUT", f"/api/people/{person['id']}", {"name": "Samantha", "note": "Movie buddy"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(updated["name"], "Samantha")

        name_tag = self.tag_by_name("Work")
        status, event = self.request(
            "POST",
            "/api/events",
            {
                "title": "Cinema night",
                "start": "2026-12-28T19:00:00",
                "end": "2026-12-28T21:00:00",
                "allDay": False,
                "tagId": name_tag["id"],
                "location": "Downtown Cinema",
                "website": "example.com/movie",
                "latitude": 51.5007,
                "longitude": -0.1246,
                "peopleIds": [person["id"]],
            },
        )
        self.assertEqual(status, 201)
        self.assertEqual(event["website"], "https://example.com/movie")
        self.assertAlmostEqual(event["latitude"], 51.5007)
        self.assertAlmostEqual(event["longitude"], -0.1246)
        self.assertEqual([item["name"] for item in event["people"]], ["Samantha"])

        status, events = self.request("GET", "/api/calendar?start=2026-12-28&end=2026-12-29")
        self.assertEqual(status, 200)
        self.assertEqual(events[0]["website"], "https://example.com/movie")
        self.assertEqual(events[0]["people"][0]["name"], "Samantha")

        # Partial updates keep existing place, website, and people.
        status, updated_event = self.request("PUT", f"/api/events/{event['id']}", {"title": "Cinema night!"})
        self.assertEqual(status, 200)
        self.assertEqual(updated_event["title"], "Cinema night!")
        self.assertEqual(updated_event["website"], "https://example.com/movie")
        self.assertEqual(len(updated_event["people"]), 1)

        status, people = self.request("GET", "/api/people")
        self.assertEqual(people[0]["eventCount"], 1)

        status, updated_event = self.request("PUT", f"/api/events/{event['id']}", {"peopleIds": []})
        self.assertEqual(status, 200)
        self.assertEqual(updated_event["people"], [])

        status, deleted = self.request("DELETE", f"/api/people/{person['id']}")
        self.assertEqual(status, 200)
        self.assertTrue(deleted["ok"])

        status, error = self.request(
            "POST",
            "/api/events",
            {
                "title": "Bad coords",
                "start": "2026-12-28T19:00:00",
                "end": "2026-12-28T20:00:00",
                "latitude": 12,
            },
        )
        self.assertEqual(status, 400)
        self.assertIn("both", error["error"].lower())

        status, error = self.request(
            "POST",
            "/api/events",
            {
                "title": "Bad site",
                "start": "2026-12-28T19:00:00",
                "end": "2026-12-28T20:00:00",
                "website": "javascript:alert(1)",
            },
        )
        self.assertEqual(status, 400)
        self.assertIn("url", error["error"].lower())

    def test_integration_input_validation(self):
        status, _ = self.request("GET", "/api/geo/search?q=a")
        self.assertEqual(status, 400)
        status, _ = self.request("GET", "/api/geo/search")
        self.assertEqual(status, 400)
        status, _ = self.request("GET", "/api/mealdb/lookup?id=bad%20id")
        self.assertEqual(status, 400)

    def test_recurring_and_multiday_events_expand(self):
        status, recurring = self.request(
            "POST",
            "/api/events",
            {
                "title": "Weekly review",
                "start": "2026-12-28T09:00:00",
                "end": "2026-12-28T10:00:00",
                "allDay": False,
                "tagId": self.tag_by_name("Work")["id"],
                "recurrence": "weekly",
            },
        )
        self.assertEqual(status, 201)
        status, events = self.request("GET", "/api/calendar?start=2027-01-04&end=2027-01-05")
        weekly = [event for event in events if event["refId"] == recurring["id"] and event["kind"] == "event"]
        self.assertEqual(len(weekly), 1)
        self.assertEqual(weekly[0]["start"], "2027-01-04T09:00:00")
        self.assertNotEqual(weekly[0]["id"], f"event-{recurring['id']}")

        status, _ = self.request(
            "POST",
            "/api/events",
            {
                "title": "Winter trip",
                "start": "2026-12-30",
                "end": "2027-01-02",
                "allDay": True,
                "tagId": self.tag_by_name("Holidays")["id"],
            },
        )
        self.assertEqual(status, 201)
        status, events = self.request("GET", "/api/calendar?start=2027-01-01&end=2027-01-02")
        trip = [event for event in events if event["title"] == "Winter trip"]
        self.assertEqual(len(trip), 1)
        self.assertTrue(trip[0]["allDay"])

    def test_biweekly_payday_and_occurrence_overrides(self):
        payday = self.tag_by_name("Payday")
        status, event = self.request(
            "POST",
            "/api/events",
            {
                "title": "Payday",
                "start": "2026-12-28T00:00:00",
                "end": "2026-12-29T00:00:00",
                "allDay": True,
                "tagId": payday["id"],
                "recurrence": "biweekly",
            },
        )
        self.assertEqual(status, 201)
        self.assertEqual(event["recurrence"], "biweekly")

        def payday_events():
            status, events = self.request("GET", "/api/calendar?start=2026-12-28&end=2027-02-01")
            self.assertEqual(status, 200)
            return [
                item
                for item in events
                if item["refId"] == event["id"] and item["kind"] == "event"
            ]

        paydays = payday_events()
        self.assertEqual(
            [item["start"][:10] for item in paydays],
            ["2026-12-28", "2027-01-11", "2027-01-25"],
        )
        self.assertEqual(paydays[0]["tagName"], "Payday")
        self.assertFalse(paydays[0]["isOverride"])

        # Move one payday around a holiday without changing the series.
        status, _ = self.request(
            "PUT",
            f"/api/events/{event['id']}",
            {
                "title": "Payday",
                "start": "2027-01-12T00:00:00",
                "end": "2027-01-13T00:00:00",
                "allDay": True,
                "tagId": payday["id"],
                "recurrence": "biweekly",
                "scope": "occurrence",
                "occurrenceStart": "2027-01-11T00:00:00",
            },
        )
        self.assertEqual(status, 200)
        paydays = payday_events()
        self.assertEqual(
            [item["start"][:10] for item in paydays],
            ["2026-12-28", "2027-01-12", "2027-01-25"],
        )
        moved = next(item for item in paydays if item["start"].startswith("2027-01-12"))
        self.assertTrue(moved["moved"])
        self.assertEqual(moved["occurrenceStart"], "2027-01-11T00:00:00")
        self.assertFalse(any(item["start"].startswith("2027-01-11") for item in paydays))

        # Change just the title of another occurrence.
        status, _ = self.request(
            "PUT",
            f"/api/events/{event['id']}",
            {
                "title": "Payday (early)",
                "start": "2027-01-25T00:00:00",
                "end": "2027-01-26T00:00:00",
                "allDay": True,
                "tagId": payday["id"],
                "recurrence": "biweekly",
                "scope": "occurrence",
                "occurrenceStart": "2027-01-25T00:00:00",
            },
        )
        self.assertEqual(status, 200)
        paydays = {item["start"][:10]: item for item in payday_events()}
        self.assertEqual(paydays["2027-01-25"]["title"], "Payday (early)")
        self.assertEqual(paydays["2026-12-28"]["title"], "Payday")

        # Remove the customized occurrence only.
        status, _ = self.request(
            "DELETE", f"/api/events/{event['id']}?occurrenceStart=2027-01-25T00%3A00%3A00"
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            [item["start"][:10] for item in payday_events()],
            ["2026-12-28", "2027-01-12"],
        )

        # A title-only series edit keeps existing moved/skipped occurrences.
        status, _ = self.request(
            "PUT",
            f"/api/events/{event['id']}",
            {
                "title": "Payday!",
                "start": "2026-12-28T00:00:00",
                "end": "2026-12-29T00:00:00",
                "allDay": True,
                "tagId": payday["id"],
                "recurrence": "biweekly",
            },
        )
        self.assertEqual(status, 200)
        paydays = payday_events()
        self.assertEqual([item["start"][:10] for item in paydays], ["2026-12-28", "2027-01-12"])
        self.assertTrue(all(item["title"] == "Payday!" for item in paydays))

        # Changing the series anchor clears old occurrence exceptions.
        status, _ = self.request(
            "PUT",
            f"/api/events/{event['id']}",
            {
                "title": "Payday!",
                "start": "2026-12-29T00:00:00",
                "end": "2026-12-30T00:00:00",
                "allDay": True,
                "tagId": payday["id"],
                "recurrence": "biweekly",
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(
            [item["start"][:10] for item in payday_events()],
            ["2026-12-29", "2027-01-12", "2027-01-26"],
        )

        status, ics = self.request("GET", "/api/export.ics")
        self.assertEqual(status, 200)
        self.assertIn("RRULE:FREQ=WEEKLY;INTERVAL=2", ics)

    def test_recipe_meal_plan_and_grocery_flow(self):
        status, recipe = self.request(
            "POST",
            "/api/recipes",
            {
                "name": "Pancakes",
                "description": "Weekend breakfast",
                "servings": 4,
                "ingredients": [
                    {"name": "Flour", "quantity": 2, "unit": "cup", "category": "Pantry"},
                    {"name": "Egg", "quantity": 1, "unit": "", "category": "Dairy"},
                ],
            },
        )
        self.assertEqual(status, 201)
        self.assertEqual(len(recipe["ingredients"]), 2)

        status, meal = self.request(
            "POST",
            "/api/meal-plans",
            {"date": "2026-12-28", "mealType": "breakfast", "recipeId": recipe["id"], "notes": "Extra syrup"},
        )
        self.assertEqual(status, 201)
        self.assertEqual(meal["recipe"]["name"], "Pancakes")

        status, plans = self.request("GET", "/api/meal-plans?start=2026-12-28&end=2026-12-29")
        self.assertEqual(len(plans), 1)
        self.assertEqual(plans[0]["recipe"]["ingredients"][0]["name"], "Flour")

        status, events = self.request("GET", "/api/calendar?start=2026-12-28&end=2026-12-29")
        self.assertEqual(status, 200)
        meal_events = [event for event in events if event["kind"] == "meal"]
        self.assertEqual(len(meal_events), 1)
        self.assertEqual(meal_events[0]["title"], "Breakfast · Pancakes")
        self.assertEqual(meal_events[0]["tagName"], "Meal")
        self.assertEqual(len(meal_events[0]["recipe"]["ingredients"]), 2)
        self.assertTrue(meal_events[0]["allDay"])
        self.assertFalse(meal_events[0]["editable"])

        status, result = self.request(
            "POST", "/api/grocery/from-recipe", {"recipeId": recipe["id"], "multiplier": 2}
        )
        self.assertEqual(status, 201)
        self.assertEqual(result["added"], 2)
        flour = next(item for item in result["items"] if item["name"] == "Flour")
        egg = next(item for item in result["items"] if item["name"] == "Egg")
        self.assertEqual(flour["quantity"], 4)
        self.assertEqual(egg["quantity"], 2)

        status, result = self.request(
            "POST", "/api/grocery/from-recipe", {"recipeId": recipe["id"], "multiplier": 1}
        )
        self.assertEqual(result["added"], 0)
        self.assertEqual(result["merged"], 2)
        flour = next(item for item in result["items"] if item["name"] == "Flour")
        self.assertEqual(flour["quantity"], 6)

        status, manual = self.request(
            "POST", "/api/grocery", {"name": "Paper towels", "quantity": 1, "unit": "roll", "category": "Household"}
        )
        self.assertEqual(status, 201)
        status, toggled = self.request("PUT", f"/api/grocery/{manual['id']}", {"checked": True})
        self.assertEqual(status, 200)
        self.assertTrue(toggled["checked"])
        status, items = self.request("POST", "/api/grocery/clear-checked", {})
        self.assertEqual(status, 200)
        self.assertTrue(all(not item["checked"] for item in items))
        self.assertFalse(any(item["name"] == "Paper towels" for item in items))

        # Marking all picked up keeps every item on the list.
        status, checked_items = self.request("POST", "/api/grocery/check-all", {})
        self.assertEqual(status, 200)
        self.assertEqual(len(checked_items), len(items))
        self.assertTrue(all(item["checked"] for item in checked_items))

        # Clearing all removes every item.
        status, cleared_items = self.request("POST", "/api/grocery/clear-all", {})
        self.assertEqual(status, 200)
        self.assertEqual(cleared_items, [])
        status, items = self.request("GET", "/api/grocery")
        self.assertEqual(status, 200)
        self.assertEqual(items, [])

        status, _ = self.request("DELETE", f"/api/recipes/{recipe['id']}")
        self.assertEqual(status, 200)
        status, plans = self.request("GET", "/api/meal-plans?start=2026-12-28&end=2026-12-29")
        self.assertEqual(plans, [])

    def test_ics_sync_and_refresh_failure_keeps_events(self):
        FeedHandler.feed_text = FEED_TEXT
        FeedHandler.fail = False
        feed_server = ThreadingHTTPServer(("127.0.0.1", 0), FeedHandler)
        feed_thread = threading.Thread(target=feed_server.serve_forever, kwargs={"poll_interval": 0.03}, daemon=True)
        feed_thread.start()
        try:
            feed_url = f"http://127.0.0.1:{feed_server.server_address[1]}/feed.ics"
            holidays = self.tag_by_name("Holidays")
            status, sub = self.request(
                "POST",
                "/api/subscriptions",
                {"name": "Holidays", "url": feed_url, "tagId": holidays["id"]},
            )
            self.assertEqual(status, 201)
            self.assertEqual(sub["lastError"], "")
            self.assertEqual(sub["lastStatus"], "2 events")
            self.assertEqual(sub["eventCount"], 2)
            sub_id = sub["id"]

            status, events = self.request("GET", "/api/calendar?start=2027-01-01&end=2027-01-02")
            synced = [event for event in events if event["title"] == "New Year's Day"]
            self.assertEqual(len(synced), 1)
            self.assertEqual(synced[0]["kind"], "synced")
            self.assertTrue(synced[0]["allDay"])
            self.assertEqual(synced[0]["tagName"], "Holidays")
            self.assertFalse(synced[0]["editable"])

            status, events = self.request("GET", "/api/calendar?start=2026-12-28&end=2026-12-29")
            standup = [event for event in events if event["title"] == "Team standup"]
            self.assertEqual(len(standup), 1)
            self.assertEqual(standup[0]["start"], "2026-12-28T09:00:00")

            # COUNT=4 -> Jan 18 exists, Jan 25 does not.
            status, events = self.request("GET", "/api/calendar?start=2027-01-25&end=2027-01-26")
            self.assertFalse(any(event["title"] == "Team standup" for event in events))

            # A failed refresh must keep the previously synced events.
            FeedHandler.fail = True
            status, failed = self.request("POST", f"/api/subscriptions/{sub_id}/sync", {})
            self.assertEqual(status, 200)
            self.assertNotEqual(failed["lastError"], "")
            status, events = self.request("GET", "/api/calendar?start=2026-12-28&end=2026-12-29")
            self.assertTrue(any(event["title"] == "Team standup" for event in events))

            status, _ = self.request("DELETE", f"/api/subscriptions/{sub_id}")
            self.assertEqual(status, 200)
            status, events = self.request("GET", "/api/calendar?start=2026-12-28&end=2026-12-29")
            self.assertFalse(any(event["title"] == "Team standup" for event in events))
        finally:
            feed_server.shutdown()
            feed_server.server_close()
            feed_thread.join(timeout=3)
            FeedHandler.fail = False

    def test_ics_recurrence_override_and_subscription_update(self):
        FeedHandler.feed_text = (
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"
            "BEGIN:VEVENT\r\nUID:series\r\nSUMMARY:Weekly sync\r\n"
            "DTSTART:20261228T090000\r\nDTEND:20261228T100000\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nEND:VEVENT\r\n"
            "BEGIN:VEVENT\r\nUID:series\r\nRECURRENCE-ID:20270104T090000\r\nSUMMARY:Weekly sync (moved)\r\n"
            "DTSTART:20270104T110000\r\nDTEND:20270104T120000\r\nEND:VEVENT\r\n"
            "END:VCALENDAR\r\n"
        )
        FeedHandler.fail = False
        feed_server = ThreadingHTTPServer(("127.0.0.1", 0), FeedHandler)
        feed_thread = threading.Thread(target=feed_server.serve_forever, kwargs={"poll_interval": 0.03}, daemon=True)
        feed_thread.start()
        try:
            feed_url = f"http://127.0.0.1:{feed_server.server_address[1]}/feed.ics"
            status, sub = self.request("POST", "/api/subscriptions", {"name": "Team", "url": feed_url})
            self.assertEqual(status, 201)
            self.assertEqual(sub["lastStatus"], "2 events")

            status, events = self.request("GET", "/api/calendar?start=2027-01-04&end=2027-01-05")
            on_jan4 = [event for event in events if event["title"].startswith("Weekly sync")]
            self.assertEqual(len(on_jan4), 1)
            self.assertEqual(on_jan4[0]["title"], "Weekly sync (moved)")
            self.assertEqual(on_jan4[0]["start"], "2027-01-04T11:00:00")

            movie = self.tag_by_name("Movie")
            status, updated = self.request(
                "PUT",
                f"/api/subscriptions/{sub['id']}",
                {"name": "Team renamed", "tagId": movie["id"], "color": "#ff0000", "enabled": True},
            )
            self.assertEqual(status, 200)
            self.assertEqual(updated["name"], "Team renamed")
            self.assertEqual(updated["tagId"], movie["id"])
            self.assertEqual(updated["tagColor"], "#8b5cf6")
            self.assertEqual(updated["color"], "#ff0000")

            status, synced = self.request("POST", f"/api/subscriptions/{sub['id']}/sync", {})
            self.assertEqual(status, 200)
            self.assertEqual(synced["lastError"], "")
            status, events = self.request("GET", "/api/calendar?start=2027-01-04&end=2027-01-05")
            moved = next(event for event in events if event["title"] == "Weekly sync (moved)")
            self.assertEqual(moved["tagName"], "Movie")
            self.assertEqual(moved["tagColor"], "#ff0000")
        finally:
            feed_server.shutdown()
            feed_server.server_close()
            feed_thread.join(timeout=3)

    def test_export_ics(self):
        self.request(
            "POST",
            "/api/events",
            {"title": "Dentist", "start": "2026-12-28T09:00:00", "end": "2026-12-28T10:00:00", "allDay": False},
        )
        status, recipe = self.request(
            "POST",
            "/api/recipes",
            {"name": "Pancakes", "ingredients": [{"name": "Flour", "quantity": 2, "unit": "cup"}]},
        )
        self.assertEqual(status, 201)
        self.request(
            "POST", "/api/meal-plans", {"date": "2026-12-28", "mealType": "breakfast", "recipeId": recipe["id"]}
        )
        status, text = self.request("GET", "/api/export.ics")
        self.assertEqual(status, 200)
        self.assertIn("BEGIN:VCALENDAR", text)
        self.assertIn("SUMMARY:Dentist", text)
        self.assertIn("UID:event-", text)
        self.assertIn("UID:meal-", text)
        self.assertIn("Flour", text)
        self.assertIn("END:VCALENDAR", text)


class AuthTests(BaseApiTest):
    def setUp(self):
        super().setUp()
        # Recreate the server with a password required.
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        os.environ["APP_PASSWORD"] = "correct-horse"
        os.environ["APP_SECRET"] = "test-secret"
        self.server = create_server("127.0.0.1", 0)
        self.thread = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.03}, daemon=True
        )
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def test_password_login_logout_flow(self):
        status, data = self.request("GET", "/api/auth/status")
        self.assertEqual(status, 200)
        self.assertTrue(data["required"])
        self.assertFalse(data["authenticated"])

        status, error = self.request("GET", "/api/bootstrap")
        self.assertEqual(status, 401)

        status, _ = self.request("POST", "/api/login", {"password": "wrong"})
        self.assertEqual(status, 401)

        status, data = self.request("POST", "/api/login", {"password": "correct-horse"})
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])

        status, data = self.request("GET", "/api/bootstrap")
        self.assertEqual(status, 200)
        self.assertIn("settings", data)

        status, data = self.request("GET", "/api/auth/status")
        self.assertTrue(data["authenticated"])

        status, _ = self.request("POST", "/api/logout", {})
        self.assertEqual(status, 200)
        status, _ = self.request("GET", "/api/bootstrap")
        self.assertEqual(status, 401)


class IcsUnitTests(unittest.TestCase):
    def test_parse_folded_text_alarm_and_dates(self):
        ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:abc\r\nSUMMARY:Long ti\r\n tle\\, here\r\nDTSTART:20261228T090000\r\nDTEND:20261228T103000\r\nDESCRIPTION:Line 1\\nLine 2\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Reminder\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
        events = parse_ics(ics)
        self.assertEqual(len(events), 1)
        event = events[0]
        self.assertEqual(event["title"], "Long title, here")
        self.assertEqual(event["description"], "Line 1\nLine 2")
        self.assertEqual(event["start"], datetime(2026, 12, 28, 9, 0))
        self.assertEqual(event["end"], datetime(2026, 12, 28, 10, 30))
        self.assertFalse(event["all_day"])

    def test_weekly_rrule_with_exdate_and_count(self):
        base = datetime(2026, 12, 28, 9, 0)
        exdates = ["2027-01-04T09:00:00"]
        rrule = "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4"
        starts = list(
            expand_occurrences(
                base,
                rrule,
                exdates,
                datetime(2026, 12, 28),
                datetime(2027, 1, 20),
                duration=timedelta(hours=1),
            )
        )
        # COUNT=4 generates Mon 12/28, Wed 12/30, Mon 1/4 (excluded), Wed 1/6.
        self.assertEqual(
            starts,
            [
                datetime(2026, 12, 28, 9, 0),
                datetime(2026, 12, 30, 9, 0),
                datetime(2027, 1, 6, 9, 0),
            ],
        )

    def test_yearly_byday_and_until(self):
        base = datetime(2026, 11, 26, 0, 0)
        rrule = "FREQ=YEARLY;BYMONTH=11;BYDAY=4TH"
        starts = list(
            expand_occurrences(
                base,
                rrule,
                [],
                datetime(2027, 1, 1),
                datetime(2029, 1, 1),
                duration=timedelta(hours=1),
            )
        )
        self.assertEqual(
            starts,
            [datetime(2027, 11, 25, 0, 0), datetime(2028, 11, 23, 0, 0)],
        )

    def test_store_sync_handles_exceptions(self):
        # A RECURRENCE-ID override should replace the original occurrence.
        ics = "BEGIN:VCALENDAR\r\n" \
            "BEGIN:VEVENT\r\nUID:series\r\nSUMMARY:Weekly\r\nDTSTART:20261228T090000\r\nDTEND:20261228T100000\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nEND:VEVENT\r\n" \
            "BEGIN:VEVENT\r\nUID:series\r\nRECURRENCE-ID:20270104T090000\r\nSUMMARY:Weekly (moved)\r\nDTSTART:20270104T110000\r\nDTEND:20270104T120000\r\nEND:VEVENT\r\n" \
            "END:VCALENDAR\r\n"
        events = parse_ics(ics)
        self.assertEqual(len(events), 2)
        self.assertEqual(events[1]["recurrence_id"], "2027-01-04T09:00:00")


class MealDbUnitTests(unittest.TestCase):
    def test_parse_measure(self):
        self.assertEqual(mealdb.parse_measure("1 1/2 tbsp"), (1.5, "tbsp"))
        self.assertEqual(mealdb.parse_measure("1/2 cup"), (0.5, "cup"))
        self.assertEqual(mealdb.parse_measure("½ tsp"), (0.5, "tsp"))
        self.assertEqual(mealdb.parse_measure("200g"), (200.0, "g"))
        self.assertEqual(mealdb.parse_measure("pinch"), (None, "pinch"))
        self.assertEqual(mealdb.parse_measure(""), (None, ""))

    def test_normalize_meal(self):
        raw = {
            "idMeal": "52772",
            "strMeal": "  Spicy   Arrabiata ",
            "strCategory": "Pasta",
            "strArea": "Italian",
            "strInstructions": "Boil water.\r\n\r\n\r\nCook pasta.",
            "strMealThumb": "https://www.themealdb.com/images/media/meals/abc.jpg",
            "strIngredient1": "Olive Oil",
            "strMeasure1": "2 tbsp",
            "strIngredient2": "Garlic",
            "strMeasure2": "2 cloves",
            "strIngredient3": "Chicken Breast",
            "strMeasure3": "200g",
            "strIngredient4": "",
            "strMeasure4": "",
        }
        meal = mealdb.normalize_meal(raw)
        self.assertEqual(meal["id"], "52772")
        self.assertEqual(meal["name"], "Spicy Arrabiata")
        self.assertEqual(meal["instructions"], "Boil water.\n\nCook pasta.")
        self.assertEqual(meal["sourceUrl"], "https://www.themealdb.com/meal/52772")
        self.assertEqual(len(meal["ingredients"]), 3)
        self.assertEqual(meal["ingredients"][0], {"name": "Olive Oil", "quantity": 2, "unit": "tbsp", "category": "Pantry"})
        self.assertEqual(meal["ingredients"][1]["category"], "Produce")
        self.assertEqual(meal["ingredients"][2], {"name": "Chicken Breast", "quantity": 200, "unit": "g", "category": "Meat & Seafood"})


if __name__ == "__main__":
    unittest.main()

"""Small, dependency-free iCalendar reader plus recurrence helpers."""

from __future__ import annotations

import calendar
import hashlib
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from typing import Iterator

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore[assignment]

WEEKDAYS = {"MO": 0, "TU": 1, "WE": 2, "TH": 3, "FR": 4, "SA": 5, "SU": 6}


class IcsError(Exception):
    pass


def _unfold(text: str) -> list[str]:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    result: list[str] = []
    for line in text.split("\n"):
        if line.startswith((" ", "\t")) and result:
            result[-1] += line[1:]
        else:
            result.append(line)
    return result


def _split_property(line: str) -> tuple[str, dict[str, str], str] | None:
    in_quotes = False
    colon = -1
    for i, ch in enumerate(line):
        if ch == '"':
            in_quotes = not in_quotes
        elif ch == ":" and not in_quotes:
            colon = i
            break
    if colon < 1:
        return None
    left, value = line[:colon], line[colon + 1 :]
    parts: list[str] = []
    current = []
    in_quotes = False
    for ch in left:
        if ch == '"':
            in_quotes = not in_quotes
            current.append(ch)
        elif ch == ";" and not in_quotes:
            parts.append("".join(current))
            current = []
        else:
            current.append(ch)
    parts.append("".join(current))
    name = parts[0].strip().upper()
    params: dict[str, str] = {}
    for part in parts[1:]:
        if "=" in part:
            key, val = part.split("=", 1)
            params[key.strip().upper()] = val.strip().strip('"')
    return name, params, value


def _unescape_text(value: str) -> str:
    out: list[str] = []
    i = 0
    while i < len(value):
        ch = value[i]
        if ch == "\\" and i + 1 < len(value):
            nxt = value[i + 1]
            if nxt in ("n", "N"):
                out.append("\n")
            elif nxt in (",", ";", "\\", ":"):
                out.append(nxt)
            else:
                out.append(nxt)
            i += 2
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _clean_line(value: str) -> str:
    return value.strip()


def parse_dt(value: str, params: dict[str, str] | None = None) -> tuple[datetime, bool]:
    """Parse an ICS date/date-time into a naive local datetime."""
    params = params or {}
    raw = value.strip()
    if not raw:
        raise ValueError("Empty date")
    if params.get("VALUE", "").upper() == "DATE" or re.fullmatch(r"\d{8}", raw):
        try:
            d = datetime.strptime(raw[:8], "%Y%m%d")
        except ValueError as exc:
            raise ValueError(f"Bad date: {raw}") from exc
        return d, True

    is_utc = raw.endswith("Z") or raw.endswith("z")
    core = raw[:-1] if is_utc else raw
    dt: datetime | None = None
    for fmt in ("%Y%m%dT%H%M%S", "%Y%m%dT%H%M", "%Y%m%dT%H"):
        try:
            dt = datetime.strptime(core, fmt)
            break
        except ValueError:
            continue
    if dt is None:
        raise ValueError(f"Bad date-time: {raw}")

    if is_utc:
        return dt.replace(tzinfo=timezone.utc).astimezone().replace(tzinfo=None), False
    tzid = params.get("TZID")
    if tzid and ZoneInfo is not None:
        try:
            zone = ZoneInfo(tzid)
            return dt.replace(tzinfo=zone).astimezone().replace(tzinfo=None), False
        except Exception:
            # Unknown timezone: treat as floating local time rather than failing the feed.
            return dt, False
    return dt, False


_DURATION_RE = re.compile(
    r"^(?P<sign>[+-])?P(?:(?P<weeks>\d+)W)?(?:(?P<days>\d+)D)?"
    r"(?:T(?:(?P<hours>\d+)H)?(?:(?P<minutes>\d+)M)?(?:(?P<seconds>\d+)S)?)?$"
)


def parse_duration(value: str) -> timedelta:
    match = _DURATION_RE.match(value.strip().upper())
    if not match:
        return timedelta(0)
    delta = timedelta(
        weeks=int(match.group("weeks") or 0),
        days=int(match.group("days") or 0),
        hours=int(match.group("hours") or 0),
        minutes=int(match.group("minutes") or 0),
        seconds=int(match.group("seconds") or 0),
    )
    if match.group("sign") == "-":
        delta = -delta
    return delta


def _iso_key(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat(timespec="seconds")


def _parse_rrule(rule: str) -> dict[str, str]:
    parts: dict[str, str] = {}
    for chunk in rule.strip().upper().split(";"):
        if "=" in chunk:
            key, value = chunk.split("=", 1)
            parts[key.strip()] = value.strip()
    return parts


def _parse_byday(raw: str | None) -> list[tuple[int | None, int]]:
    if not raw:
        return []
    result: list[tuple[int | None, int]] = []
    for token in raw.split(","):
        token = token.strip().upper()
        match = re.fullmatch(r"([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)", token)
        if match:
            ordinal = int(match.group(1)) if match.group(1) else None
            result.append((ordinal, WEEKDAYS[match.group(2)]))
    return result


def _days_in_month(year: int, month: int) -> int:
    return calendar.monthrange(year, month)[1]


def _nth_weekday(year: int, month: int, weekday: int, ordinal: int | None) -> list[int]:
    dim = _days_in_month(year, month)
    matching = [
        day
        for day in range(1, dim + 1)
        if date(year, month, day).weekday() == weekday
    ]
    if ordinal is None:
        return matching
    if ordinal > 0:
        return [matching[ordinal - 1]] if ordinal <= len(matching) else []
    if ordinal < 0:
        return [matching[ordinal]] if -ordinal <= len(matching) else []
    return []


def expand_occurrences(
    base_start: datetime,
    rrule_str: str,
    exdates: list[str] | None,
    range_start: datetime,
    range_end: datetime,
    duration: timedelta = timedelta(0),
) -> Iterator[datetime]:
    """Yield occurrence start datetimes that can overlap [range_start, range_end)."""
    exclusions = {str(x) for x in (exdates or [])}

    if not rrule_str or not rrule_str.strip():
        if base_start < range_end and base_start + duration > range_start:
            if _iso_key(base_start) not in exclusions:
                yield base_start
        return

    rule = _parse_rrule(rrule_str)
    freq = rule.get("FREQ", "")
    try:
        interval = max(1, int(rule.get("INTERVAL", "1")))
    except ValueError:
        interval = 1
    count = None
    if rule.get("COUNT"):
        try:
            count = max(0, int(rule["COUNT"]))
        except ValueError:
            count = None
    until: datetime | None = None
    if rule.get("UNTIL"):
        try:
            until, _ = parse_dt(rule["UNTIL"])
        except ValueError:
            until = None
    byday = _parse_byday(rule.get("BYDAY"))
    bymonth: list[int] = []
    for token in rule.get("BYMONTH", "").split(","):
        if token.strip().isdigit():
            value = int(token)
            if 1 <= value <= 12:
                bymonth.append(value)
    bymonthday: list[int] = []
    for token in rule.get("BYMONTHDAY", "").split(","):
        try:
            value = int(token)
        except ValueError:
            continue
        if value != 0:
            bymonthday.append(value)
    try:
        wkst = WEEKDAYS.get(rule.get("WKST", "MO"), 0)
    except Exception:
        wkst = 0

    effective_start = range_start - max(duration, timedelta(0))
    emitted = 0
    done = False

    def accept(candidate: datetime) -> bool:
        nonlocal emitted, done
        if candidate < base_start:
            return False
        if until is not None and candidate > until:
            done = True
            return False
        if count is not None and emitted >= count:
            done = True
            return False
        emitted += 1
        return True

    def want(candidate: datetime) -> bool:
        if candidate >= range_end:
            return False
        if candidate + duration <= range_start:
            return False
        return _iso_key(candidate) not in exclusions

    if freq == "DAILY":
        step = interval
        start_step = 0
        if count is None and effective_start > base_start:
            start_step = max(0, (effective_start - base_start).days // step - 1)
        i = start_step
        while not done:
            candidate = base_start + timedelta(days=i * step)
            if candidate >= range_end:
                break
            if count is None and candidate > effective_start + timedelta(days=step * 2 + 1):
                # Safety for malformed rules; normally loop breaks earlier.
                pass
            if not byday or candidate.weekday() in {wd for _, wd in byday}:
                if accept(candidate):
                    if count is not None and emitted >= count:
                        done = True
                    if want(candidate):
                        yield candidate
            i += 1
            if i > start_step + 200000:
                break

    elif freq == "WEEKLY":
        weekdays = sorted({wd for _, wd in byday}) if byday else [base_start.weekday()]
        week_start = (base_start - timedelta(days=(base_start.weekday() - wkst) % 7)).date()
        offsets = sorted(((wd - wkst) % 7, wd) for wd in weekdays)
        start_week = 0
        if count is None and effective_start.date() > week_start:
            weeks_diff = (effective_start.date() - week_start).days // 7
            start_week = max(0, weeks_diff // interval - 1)
        week_index = start_week
        guard = 0
        while not done:
            current_week = week_start + timedelta(days=week_index * interval * 7)
            if datetime.combine(current_week, datetime.min.time()) >= range_end:
                break
            for offset, _wd in offsets:
                day = current_week + timedelta(days=offset)
                candidate = datetime.combine(day, base_start.time())
                if candidate >= range_end and current_week > range_end.date():
                    done = True
                    break
                if candidate < base_start:
                    continue
                if accept(candidate):
                    if count is not None and emitted >= count:
                        done = True
                    if want(candidate):
                        yield candidate
                if done:
                    break
            week_index += 1
            guard += 1
            if guard > 200000:
                break

    elif freq == "MONTHLY":
        base_month = base_start.year * 12 + (base_start.month - 1)
        start_step = 0
        if count is None and effective_start > base_start:
            diff = (effective_start.year * 12 + effective_start.month - 1) - base_month
            start_step = max(0, diff // interval - 1)
        step = start_step
        while not done:
            month_index = base_month + step * interval
            year, month0 = divmod(month_index, 12)
            month = month0 + 1
            if datetime(year, month, 1) >= range_end:
                break
            dim = _days_in_month(year, month)
            days: list[int] = []
            if bymonthday:
                for md in bymonthday:
                    day = md if md > 0 else dim + 1 + md
                    if 1 <= day <= dim:
                        days.append(day)
            elif byday:
                for ordinal, wd in byday:
                    days.extend(_nth_weekday(year, month, wd, ordinal))
            else:
                if base_start.day <= dim:
                    days.append(base_start.day)
            for day in sorted(set(days)):
                candidate = datetime(year, month, day, base_start.hour, base_start.minute, base_start.second)
                if candidate < base_start:
                    continue
                if accept(candidate):
                    if count is not None and emitted >= count:
                        done = True
                    if want(candidate):
                        yield candidate
                if done:
                    break
            step += 1
            if step > start_step + 100000:
                break

    elif freq == "YEARLY":
        months = sorted(set(bymonth)) if bymonth else [base_start.month]
        start_step = 0
        if count is None and effective_start.year > base_start.year:
            start_step = max(0, (effective_start.year - base_start.year) // interval - 1)
        step = start_step
        while not done:
            year = base_start.year + step * interval
            if year > range_end.year + 1:
                break
            for month in months:
                dim = _days_in_month(year, month)
                days: list[int] = []
                if bymonthday:
                    for md in bymonthday:
                        day = md if md > 0 else dim + 1 + md
                        if 1 <= day <= dim:
                            days.append(day)
                elif byday:
                    for ordinal, wd in byday:
                        days.extend(_nth_weekday(year, month, wd, ordinal))
                else:
                    if base_start.day <= dim:
                        days.append(base_start.day)
                for day in sorted(set(days)):
                    candidate = datetime(year, month, day, base_start.hour, base_start.minute, base_start.second)
                    if candidate < base_start:
                        continue
                    if accept(candidate):
                        if count is not None and emitted >= count:
                            done = True
                        if want(candidate):
                            yield candidate
                    if done:
                        break
                if done:
                    break
            if done:
                break
            step += 1
            if step > start_step + 100000:
                break
    else:
        # Unknown FREQ: show the original occurrence so the event is not silently lost.
        if base_start < range_end and base_start + duration > range_start:
            yield base_start


def parse_ics(text: str) -> list[dict]:
    """Parse VEVENTs from an iCalendar document."""
    lines = _unfold(text)
    raw_events: list[dict] = []
    current: dict | None = None
    nested = 0

    for line in lines:
        if not line.strip():
            continue
        upper = line.strip().upper()
        if upper == "BEGIN:VEVENT":
            current = {"props": {}, "exdates": [], "rdates": []}
            nested = 0
            continue
        if current is None:
            continue
        if upper.startswith("BEGIN:"):
            nested += 1
            continue
        if upper.startswith("END:"):
            if upper == "END:VEVENT" and nested == 0:
                raw_events.append(current)
                current = None
            elif nested > 0:
                nested -= 1
            continue
        if nested > 0:
            continue

        parsed = _split_property(line)
        if not parsed:
            continue
        name, params, value = parsed
        if name in ("EXDATE", "RDATE"):
            for chunk in value.split(","):
                chunk = chunk.strip()
                if not chunk:
                    continue
                try:
                    dt, _all_day = parse_dt(chunk, params)
                    current["exdates" if name == "EXDATE" else "rdates"].append(_iso_key(dt))
                except ValueError:
                    continue
            current["props"].setdefault(name + "_PARAMS", params)
        else:
            current["props"][name] = value
            current["props"].setdefault(name + "_PARAMS", params)

    events: list[dict] = []
    for raw in raw_events:
        props: dict = raw["props"]
        try:
            start, all_day = parse_dt(props.get("DTSTART", ""), props.get("DTSTART_PARAMS"))
        except ValueError:
            continue
        end: datetime | None = None
        if props.get("DTEND"):
            try:
                end, end_all_day = parse_dt(props["DTEND"], props.get("DTEND_PARAMS"))
                if end_all_day:
                    all_day = all_day or end_all_day
            except ValueError:
                end = None
        if end is None and props.get("DURATION"):
            duration = parse_duration(props["DURATION"])
            end = start + duration
        if end is None or end <= start:
            end = start + (timedelta(days=1) if all_day else timedelta(hours=1))
        if all_day:
            start = start.replace(hour=0, minute=0, second=0, microsecond=0)
            end = end.replace(hour=0, minute=0, second=0, microsecond=0)
            if end <= start:
                end = start + timedelta(days=1)

        uid = _clean_line(props.get("UID", ""))
        if not uid:
            digest = hashlib.sha1(
                f"{props.get('SUMMARY', '')}|{_iso_key(start)}".encode("utf-8")
            ).hexdigest()[:16]
            uid = f"generated-{digest}"

        recurrence_id = None
        if props.get("RECURRENCE-ID"):
            try:
                rid, _ = parse_dt(props["RECURRENCE-ID"], props.get("RECURRENCE-ID_PARAMS"))
                recurrence_id = _iso_key(rid)
            except ValueError:
                recurrence_id = None

        exdates = sorted(set(raw["exdates"]))
        base_event = {
            "uid": uid,
            "title": _unescape_text(props.get("SUMMARY", "")).strip() or "(Untitled event)",
            "description": _unescape_text(props.get("DESCRIPTION", "")).strip(),
            "location": _unescape_text(props.get("LOCATION", "")).strip(),
            "start": start,
            "end": end,
            "all_day": all_day,
            "rrule": props.get("RRULE", "").strip(),
            "exdates": exdates,
            "recurrence_id": recurrence_id,
        }
        events.append(base_event)

        # RDATE entries are additional occurrence starts. Store each as a standalone
        # event so the expansion code stays simple.
        duration = end - start
        for index, extra_key in enumerate(raw.get("rdates", [])):
            try:
                extra_start = datetime.fromisoformat(extra_key)
            except ValueError:
                continue
            clone = dict(base_event)
            clone["uid"] = f"{uid}#rdate-{index}-{extra_key}"
            clone["start"] = extra_start
            clone["end"] = extra_start + duration
            clone["rrule"] = ""
            clone["exdates"] = []
            clone["recurrence_id"] = None
            events.append(clone)
    return events


def fetch_ics(url: str, timeout: float = 20.0) -> str:
    url = url.strip()
    if url.lower().startswith("webcal://"):
        url = "https://" + url[len("webcal://") :]
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise IcsError("Calendar URL must start with http://, https:// or webcal://")
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "GioCalendar/1.0 (+self-hosted calendar)",
            "Accept": "text/calendar, text/plain;q=0.9, */*;q=0.5",
            "Accept-Encoding": "identity",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            data = response.read(8 * 1024 * 1024 + 1)
    except urllib.error.HTTPError as exc:
        status = exc.code
        exc.close()
        raise IcsError(f"Calendar server returned HTTP {status}.") from None
    except Exception as exc:
        raise IcsError(f"Could not fetch calendar: {exc}") from exc
    if len(data) > 8 * 1024 * 1024:
        raise IcsError("Calendar feed is larger than 8 MB")
    return data.decode("utf-8", errors="replace")

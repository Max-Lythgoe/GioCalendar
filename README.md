# GioCalendar — self-hosted calendar & planner

A lightweight, single-user, fully self-hosted calendar, meal planner, recipe library, and grocery list. It runs happily in one tiny Docker container on your Ubuntu server and looks and feels good on desktop and mobile.

Built with **zero third-party dependencies**: a Python standard-library HTTP server, SQLite, and a plain vanilla JS/CSS frontend (no build step, no npm install, no external CDNs or fonts).

---

## What’s inside

- **Google Calendar–style calendar** with Month, Week, Day, and Agenda views — including a quick search bar in Agenda for filtering the next 30 days by event title, tag, person, place, or notes. Day and Week views support pinch-to-zoom / Ctrl-scroll time-grid zoom, saved per browser
- **Three-step event wizard** — set the event basics, then optionally pin a location (Geoapify or OpenStreetMap search, or plain text), add a website, and attach people, then confirm details. Tag selection is a dropdown, event location links open in Apple Maps, and repeating events support **Every 2 weeks** with per-occurrence moves/skips for holiday-shifted dates
- **People / contacts** — a simple shared contact list you can attach to events (for your own reference; no invites or notifications are sent)
- **Custom event tags** with colors, sidebar visibility filters, and seeded tags: Work, Meal, Birthday, Movie, Holidays, Events, and **Payday**
- **Planner** with a weekly meal plan (breakfast, lunch, dinner, snack) and a categorized grocery list
- **Recipes** with an ingredient list (quantity, unit, name, aisle/category)
- **TheMealDB recipe lookup** — search or pick a random dish from inside Recipes or the meal planner and import it with ingredients and instructions. Add your own API key in Settings → Integrations (the development key `1` works for trying it out)
- **Meals on the calendar** — planned meals appear automatically as all-day events. Click one to see the full ingredient list and add everything to the grocery list in one click
- **Grocery smart merge** — adding a recipe merges matching unchecked ingredients by name + unit
- **Optional Kroger integration** — in **Settings → Kroger**, add your Client ID/secret, pick your preferred store by ZIP, match grocery items to real Kroger products with live prices and estimates, and optionally connect your Kroger account to add matched items to your cart. Fully isolated so it can be removed easily
- **ICS calendar sync** — subscribe to Google Calendar secret iCal links, holiday feeds, or any `.ics` URL. Events refresh automatically and display under a tag you choose. Supports recurrence rules (`RRULE`), `EXDATE`, `RDATE`, `RECURRENCE-ID` overrides, all-day events, UTC, and `TZID` times
- **Color palettes + custom accent + theme** — six four-color palettes with **Brick & Blush** as the default (`#D6DCE0` neutral, `#912D21` accent, `#F4D1CD` soft highlight, `#665E52` deep tone), plus custom accent fine-tuning, Light / Dark / System themes, and Sunday/Monday week start. Appearance choices are saved in each browser’s local storage, so everyone using the shared workspace can have their own palette/theme without affecting anyone else
- **Solid SVG icon set throughout** — the icons in `/icons` (calendar, utensils, notebook, cart, gear, pencil, trash, star, and more) are used across navigation, tags, event chips, meal cards, grocery actions, and buttons, and tint automatically with the active palette and theme
- **One shared workspace** — no per-person accounts; one calendar, meal plan, and grocery list. Optional shared password lock via `APP_PASSWORD`
- **Phone-first mobile UI** — bottom tab navigation, a two-row touch-friendly topbar, bottom-sheet dialogs, safe-area padding, 16px inputs to avoid iOS zoom, comfortable tap targets, swipe-to-dismiss sheets, and fluid view transitions. Includes a web app manifest and GioCalendar app icons for Add to Home Screen / installed PWA use. **Extras** — `.ics` export, keyboard-friendly modals, login attempt throttling. External requests are limited to explicit actions: ICS sync, MealDB lookups, optional location search, and (when configured) Kroger lookups. The browser only loads images from TheMealDB when you use recipe lookup.

---

## Preview locally first (no Docker)

Requires only **Python 3.10+** (no `pip install` needed).

```bash
# from the project folder
python app/server.py
```

Open **http://localhost:8080**.

- Local data is stored in `./data/giocalendar.db` (git-ignored).
- To preview the password screen locally:
  - PowerShell: `$env:APP_PASSWORD='my-password'; python app/server.py`
  - macOS/Linux: `APP_PASSWORD='my-password' python app/server.py`
- To use another port: `PORT=3000 python app/server.py` (PowerShell: `$env:PORT='3000'; python app/server.py`).
- Optional local override for the database path: `GIOCALENDAR_DB_PATH=/tmp/giocalendar.db python app/server.py`.

Run the automated tests:

```bash
python -m unittest discover -s tests -v
```

---

## Self-host on Ubuntu with Docker (full walkthrough)

This is the recommended way to run GioCalendar on an always-on Ubuntu server. You need a server (physical, VM, or VPS) with Docker and Docker Compose v2.

### 1. Install Docker and Docker Compose v2

On Ubuntu 22.04/24.04, the Ubuntu packages are enough for this app:

```bash
sudo apt update
sudo apt install -y docker.io docker-compose-v2
sudo usermod -aG docker "$USER"
newgrp docker
```

Check that both work:

```bash
docker --version
docker compose version
```

If `newgrp` is not available, log out and back in after `usermod`.

### 2. Get the project onto the server

**Option A — clone from GitHub (recommended once you publish):**

```bash
git clone https://github.com/<your-github-username>/GioCalendar.git ~/giocalendar
cd ~/giocalendar
```

**Option B — copy this folder from your computer:**

```bash
scp -r self-hosted-cal your-user@your-server:~/giocalendar
ssh your-user@your-server
cd ~/giocalendar
```

### 3. Create your environment file

```bash
cp .env.example .env
nano .env
```

At minimum set your timezone, host port, and a long shared password. A complete example:

```env
TZ=America/New_York
PORT=8080
APP_PASSWORD=change-me-to-a-long-shared-password
APP_SECRET=
SYNC_INTERVAL_MINUTES=30
MEALDB_API_KEY=
GEOAPIFY_API_KEY=
```

Notes:

- `APP_PASSWORD` locks the workspace behind a shared login. Leave it empty only on a trusted LAN or local preview.
- `APP_SECRET` is optional. If blank, it is derived from `APP_PASSWORD`; changing it signs everyone out.
- `TZ` controls “today”, all-day events, meal dates, and synced calendar times. Use your household timezone.
- `PORT` is the **host** port; the app always listens on `8080` inside the container.
- `MEALDB_API_KEY`, `GEOAPIFY_API_KEY`, and Kroger credentials are optional and can also be set in **Settings** later.
- Never commit `.env` to GitHub. It is already listed in `.gitignore`.

### 4. Build and start the container

```bash
docker compose up -d --build
```

Check that it is running and healthy:

```bash
docker compose ps
docker compose logs -f giocalendar
curl http://localhost:8080/api/health
```

The health check should return JSON like `{"ok":true,"app":"giocalendar"}`. Open **http://your-server-ip:8080** (or whatever `PORT` you chose). If you set `APP_PASSWORD`, sign in with that password.

### 5. First-time setup inside the app

1. Open **Settings → Appearance** and choose your palette, accent, and theme. These are saved in your browser only.
2. Set **Settings → Integrations** keys if you want TheMealDB recipe search and Geoapify place search.
3. Optionally add **Settings → Kroger** credentials and select your preferred store.
4. Add **Settings → Synced calendars** feeds if you want Google/Apple/holiday events.
5. Create your first event or meal plan. Everything shared (events, recipes, grocery list, tags, people) is stored in the server database.

### 6. Firewall and port exposure

If you are using UFW, allow the host port (or keep it closed and use a reverse proxy on the same machine):

```bash
sudo ufw allow 8080/tcp
sudo ufw status
```

For public access, prefer binding the container to localhost and putting HTTPS in front of it. In `docker-compose.yml`, change:

```yaml
ports:
  - "127.0.0.1:8080:8080"
```

Then expose it through Caddy/Nginx/Traefik (see the HTTPS section below).

### 7. Updating to a newer version

```bash
cd ~/giocalendar
git pull
# or replace the files with the newer copy
docker compose up -d --build
docker compose ps
```

Your data lives in the `giocalendar_data` Docker volume and survives rebuilds. If you use a bind mount instead, keep your `./data` folder.

### 8. Stop, restart, and remove

```bash
# restart after an .env change
docker compose up -d

# stop without deleting data
docker compose down

# remove the container and network (database volume remains)
docker compose down
```

Only delete data if you explicitly remove the volume (`docker compose down -v` or `docker volume rm ...`).

---

## HTTPS / reverse proxy (recommended for public access)

GioCalendar serves plain HTTP on port 8080. For internet access, terminate TLS with Caddy, Nginx, or Traefik and bind GioCalendar to `127.0.0.1`.

### Caddy example (automatic HTTPS)

```caddyfile
calendar.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Install Caddy on Ubuntu and reload it, then point your DNS `A`/`AAAA` record at the server. Caddy obtains certificates automatically.

### Nginx example

```nginx
server {
    listen 80;
    server_name calendar.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name calendar.example.com;
    ssl_certificate     /etc/letsencrypt/live/calendar.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/calendar.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Also consider:

- Setting a long `APP_PASSWORD` and an optional random `APP_SECRET`.
- Restricting access with a VPN / Tailscale / Cloudflare Access if it’s only for your household.
- Registering the public Kroger redirect URI (`https://calendar.example.com/api/kroger/callback`) if you use Kroger cart connect.

When `APP_PASSWORD` is empty, the app is intentionally open (handy for local preview and trusted LAN use). The login system is a single shared workspace password, not a multi-account user system.

---

## Connecting synced calendars (Google, Apple, holidays, etc.)

1. Open **Settings → Synced calendars → Add calendar**.
2. Give it a name, paste an ICS URL, and pick a **tag** (e.g. Holidays or Work). You can also set a custom color.
3. Save. GioCalendar fetches the feed immediately and shows its events on the calendar.

**Google Calendar:** Settings → Integrate calendar → *Secret address in iCal format* → copy that URL.

**Other feeds:** any `https://…/calendar.ics` link works; `webcal://` links are converted automatically. A typical public holiday feed from `ical.marudot.com` or your provider’s ICS URL can be added as `Holidays`.

How syncing behaves:

- Synced events are read-only inside GioCalendar (edit them in the source calendar).
- They reuse your selected tag’s color, or a custom color if set.
- The server syncs enabled subscriptions shortly after startup and every `SYNC_INTERVAL_MINUTES` minutes. You can also press **Sync now** or **Sync all** in Settings.
- If a refresh fails, the previous events remain on your calendar and the error appears on that subscription card.
- Recurring events are expanded on the fly. Daily, weekly, monthly, and yearly rules are supported, including `COUNT`, `UNTIL`, `INTERVAL`, `BYDAY`, `BYMONTH`, `BYMONTHDAY`, `EXDATE`, and moved occurrences (`RECURRENCE-ID`).

> ICS URLs can contain private tokens. They are stored in your local SQLite database and only fetched by your server.

---

## Optional Kroger integration

GioCalendar can match your grocery list against real products at a Kroger store, show live prices and an estimated total, and add matched items to your Kroger cart. Everything is optional and lives in `app/kroger.py`, `app/static/js/kroger.js`, and `app/static/kroger.css` so it is easy to remove later.

### Set it up

1. Create an app in the [Kroger developer portal](https://developer.kroger.com/api-products) and enable the **Products**, **Locations**, and **Cart** APIs (Cart is only needed for Add to cart).
2. Register a redirect URI in your Kroger app. For local preview that is exactly:
   - `http://127.0.0.1:8080/api/kroger/callback`
   - (if you open GioCalendar at `http://localhost:8080`, register `http://localhost:8080/api/kroger/callback` instead — `localhost` and `127.0.0.1` are not interchangeable to Kroger)
   - On your server, use your real URL, e.g. `https://calendar.example.com/api/kroger/callback`.
3. Open **Settings → Kroger**, paste your Client ID and Client secret, make the Redirect URI match exactly what you registered in Kroger, and save.
4. Search for your store by ZIP code and select it. That store is used for product availability and prices.
5. Open **Planner → Grocery list** and press **Match with Kroger** / **Refresh prices**. Each row shows the matched product, package estimate, price, and line total. Use the search icon on any row to pick a different product manually.

### Add to cart (optional)

1. In **Settings → Kroger**, under **Kroger account cart**, choose **Pickup** or **Delivery** and press **Connect Kroger account**.
2. Sign in to Kroger and approve the `cart.basic:write` scope. You return to GioCalendar with the account connected.
3. On the grocery list, press **Add N to cart**. Matched items are merged by UPC and added to your Kroger cart with the chosen fulfillment method.

Notes:

- Prices are estimates from the product API for your selected store and can differ at checkout. Package counts are heuristic estimates based on your grocery quantity/unit and the product size; use the manual product picker when a match is off.
- Kroger credentials, tokens, selected store, and matches are stored only in your local SQLite database. The app never shows the saved client secret again over the API.
- **Remove integration** in Settings clears the credentials, tokens, store, and matches; your grocery list stays untouched.
- To remove the feature from the code entirely, delete `app/kroger.py`, `app/static/js/kroger.js`, `app/static/kroger.css`, and `tests/test_kroger.py`, then remove the small hooks: `from .kroger import KrogerError, KrogerService` and the `/api/kroger/...` routes/callback in `app/server.py`; the import + `mountKrogerSettings(root)` + placeholder in `app/static/js/settings.js`; the import + `mountKrogerGrocery(root)` + placeholder in `app/static/js/planner.js`; `consumeKrogerReturn()` and its import in `app/static/js/app.js`; and the `kroger.css` link in `app/static/index.html`.

---

## A quick tour

1. **Create events** with the **New event** button, or click any empty day in Month view (all-day event) or any time slot in Week/Day view (timed event). Click a date number in Month view to jump to that day. A short three-step wizard keeps it easy: **Event**, **Place & people**, **Details**. Switch to **Agenda** to scan the next 30 days and use the search bar to filter by title, tag, person, place, or notes.
2. **Tag events** from the built-in or custom tags. Click tags in the sidebar to show/hide those events.
3. **Add people** under **People**, or quick-add someone while creating an event. Attached people show up on the event detail; they’re just a handy reference.
4. **Add recipes** under **Recipes**: name, servings, notes/instructions, and ingredient rows with quantity, unit, name, and grocery category — or use **Search TheMealDB** to import one.
5. **Plan meals** under **Planner → Meal plan**: click a day’s **+** or **Add meal**, choose a recipe, and add notes if you like. You can also jump straight to **Search TheMealDB** from the meal picker. The meal shows up on the calendar automatically under the Meal tag.
6. **Click the meal event on the calendar** to see its recipe, servings, and full ingredient list in one place. From there you can **Add ingredients to list**, **Open in planner**, or **Remove meal**.
7. **Shop** under **Planner → Grocery list**: add items manually, check things off, filter by All / To buy / Picked up, press **Mark all picked up** when you grab everything, and use **Clear picked up** or **Clear all** to remove items when you’re done. Items are grouped by aisle/category.
8. **Make it yours** under **Settings → Appearance**: choose one of the four-color palettes (Brick & Blush is the default), optionally fine-tune the accent with a preset or custom hex color, switch Light/Dark/System theme, and choose whether the week starts on Sunday or Monday. These appearance choices are saved in this browser only, so each person in the shared workspace gets their own look while events, recipes, and lists stay shared.
9. **Optional integrations**: under **Settings → Integrations**, paste a TheMealDB API key for recipe lookup and/or a Geoapify API key for location search (without a Geoapify key, location search uses OpenStreetMap’s Nominatim service). Under **Settings → Kroger**, optionally connect Kroger for real grocery matches, price estimates, and cart adding.

Recurring local events can be Daily, Weekly, Every 2 weeks, Monthly, or Yearly. For recurring events like **Payday**, editing or deleting lets you choose **This occurrence** (to move or skip a holiday-shifted date while keeping the rest of the series) or **All events** for the whole series. Meal plans use the built-in **Meal** tag, which can be renamed or recolored but not deleted.

---

## Configuration reference

| Variable | Default | Purpose |
|---|---|---|
| `TZ` | `UTC` (compose) | Local timezone for events, “today”, meals, and converting synced `TZID`/UTC times. Example: `America/Chicago` |
| `PORT` | `8080` | Host port in `docker-compose.yml`; server port for local preview (`PORT=3000 python app/server.py`) |
| `APP_PASSWORD` | empty | Shared workspace password. Empty disables the login screen. |
| `APP_SECRET` | empty | Extra secret mixed into login cookie signing. If empty, derived from `APP_PASSWORD`. Changing it signs everyone out. |
| `SYNC_INTERVAL_MINUTES` | `30` | Background ICS refresh interval, minimum 60 seconds enforced |
| `HOST` | `0.0.0.0` in Docker, `0.0.0.0` in `main()` | Bind address |
| `DATA_DIR` | `/data` in Docker, `./data` locally | Folder containing `giocalendar.db` |
| `GIOCALENDAR_DB_PATH` | unset | Optional full path override for the SQLite file (used by tests) |
| `MEALDB_API_KEY` | empty | Fallback TheMealDB API key when none is saved in Settings → Integrations. The app falls back to the public development key `1` if both are empty |
| `GEOAPIFY_API_KEY` | empty | Fallback Geoapify key when none is saved in Settings → Integrations. Without one, location search uses OpenStreetMap Nominatim |

> **Appearance is per browser.** Palette, accent color, theme, and week start are saved in browser `localStorage` (`giocalendar.appearance`). The server still stores defaults for new browsers, but one person changing their theme will not change anyone else’s. Clear site data in your browser to reset your appearance to the server defaults.

---

## Data, backup, and restore

Everything — events, tags, recipes, meal plans, grocery items, synced subscriptions, settings — lives in one SQLite file: `/data/giocalendar.db` inside the container.

**Default named volume (works out of the box):**

```bash
# Find the volume name (usually <folder>_giocalendar_data)
docker volume ls | grep giocalendar

# Back up the whole volume to a tarball
docker run --rm -v <volume-name>:/data -v "$PWD:/backup" alpine \
  tar czf /backup/giocalendar-backup.tgz -C /data .

# Restore
docker compose down
docker run --rm -v <volume-name>:/data -v "$PWD:/backup" alpine \
  sh -c "rm -rf /data/* && tar xzf /backup/giocalendar-backup.tgz -C /data"
docker compose up -d
```

**Prefer a bind mount?** Replace the `volumes:` entry in `docker-compose.yml` with `./data:/data` and make sure the folder is writable by UID `1000` (the container runs as the non-root `giocalendar` user):

```bash
mkdir -p data && sudo chown -R 1000:1000 data
```

Then back up with `cp data/giocalendar.db ~/giocalendar-$(date +%F).db`.

SQLite runs in WAL mode; for a live copy prefer the tarball method above or copy all three files (`giocalendar.db`, `giocalendar.db-wal`, `giocalendar.db-shm`) after stopping the container.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `docker compose` command not found | Install Docker Compose v2 (`sudo apt install docker-compose-v2`) or use the current Docker Engine package that bundles Compose. |
| `permission denied` talking to Docker | Add your user to the Docker group (`sudo usermod -aG docker "$USER"`), then log out/in or run `newgrp docker`. |
| Port 8080 is already in use | Change `PORT=` in `.env` to another host port (for example `8090`) and run `docker compose up -d`. |
| Login screen rejects the password | Make sure `APP_PASSWORD` is set in `.env`, then recreate the container: `docker compose up -d`. Check `docker compose logs giocalendar`. |
| “today” or synced times are wrong | Set `TZ` in `.env` to your real timezone (e.g. `America/Chicago`) and restart with `docker compose up -d`. |
| Icons or styling look stale after an update | Hard-refresh the browser. Static CSS/JS are served with `no-cache`; the browser may still hold an old tab open. |
| My theme changed for someone else | Appearance is local to each browser. If you want the server default changed for new browsers, set it in Settings and remember existing browsers with local overrides keep their own choice; clear site data to reset. |
| Synced calendar shows an error | Check the subscription card in Settings; Google “secret” ICS URLs can be revoked, and private feeds must be reachable from the server. |
| Kroger says redirect URI mismatch | Register the exact URI in Kroger, e.g. `http://127.0.0.1:8080/api/kroger/callback` or `https://calendar.example.com/api/kroger/callback`. |
| Docker volume was deleted | Restore from your backup tarball (see Data, backup, and restore). The database lives at `/data/giocalendar.db` inside the container. |

---

## Pushing this project to GitHub

The repository is already set up with `.gitignore`, `.dockerignore`, `.env.example`, Docker packaging, and a test workflow. Before pushing:

1. Make sure `.env` is not tracked (it is ignored). Never commit real API keys or your `APP_PASSWORD`.
2. Check `git status` — runtime files in `data/`, `*.db`, `__pycache__/`, and `.env` should not appear.
3. Run tests locally if you changed code: `python -m unittest discover -s tests -v`.

If this folder is not a git repository yet:

```bash
git init -b main
git add .
git commit -m "Initial commit: GioCalendar self-hosted calendar"
```

Create an empty repository named `GioCalendar` on GitHub, then connect and push:

```bash
git remote add origin https://github.com/<your-github-username>/GioCalendar.git
git push -u origin main
```

Or with the GitHub CLI:

```bash
gh repo create GioCalendar --private --source=. --remote=origin --push
```

GitHub Actions will run the test suite on pushes and pull requests using `.github/workflows/tests.yml`.

---

## Project structure

```text
.
├── app/
│   ├── server.py        # stdlib HTTP server, routing, auth, static files
│   ├── store.py         # SQLite data operations + calendar expansion
│   ├── db.py            # schema, seed data, connection helpers
│   ├── ics.py           # dependency-free ICS parser, RRULE expansion, fetcher
│   ├── mealdb.py        # TheMealDB client, measure parsing, ingredient categories
│   ├── geo.py           # Geoapify / OpenStreetMap Nominatim location search
│   ├── kroger.py        # optional Kroger OAuth, stores, product matching, cart
│   └── static/
│       ├── index.html
│       ├── styles.css   # design tokens, palette/theme system, responsive UI
│       ├── kroger.css   # optional Kroger integration styles
│       ├── favicon.svg
│       ├── icons/       # project SVG icons served as CSS masks (currentColor)
│       └── js/
│           ├── app.js       # boot, auth screen, shell, topbar, navigation
│           ├── calendar.js  # month/week/day/agenda, event modals
│           ├── planner.js   # meal week, meal picker, grocery list
│           ├── recipes.js   # recipe library, editor, TheMealDB lookup modal
│           ├── people.js    # contacts page and person editor
│           ├── settings.js  # appearance, tags, integrations, synced calendars, workspace
│           ├── kroger.js    # optional Kroger settings + grocery price panel
│           ├── api.js, state.js, bus.js, ui.js, icons.js, utils.js
├── tests/test_app.py    # API + ICS + auth integration tests
├── tests/test_kroger.py # Kroger helper + mocked API tests
├── .github/workflows/tests.yml # GitHub Actions test run
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── LICENSE
└── README.md
```

### API overview

All endpoints are JSON except `/api/export.ics`. Auth cookie required when `APP_PASSWORD` is set.

- `GET /api/health`, `GET /api/auth/status`, `POST /api/login`, `POST /api/logout`
- `GET /api/bootstrap` — settings + tags + people
- `GET|PUT /api/settings` (includes `mealdbApiKey` and `geoapifyApiKey`)
- `GET|POST /api/tags`, `PUT|DELETE /api/tags/:id`
- `GET|POST /api/people`, `PUT|DELETE /api/people/:id`
- `GET /api/geo/search?q=` — place lookup via Geoapify or OpenStreetMap
- `GET /api/mealdb/search?q=`, `GET /api/mealdb/lookup?id=`, `GET /api/mealdb/random`, `POST /api/mealdb/import`
- `GET /api/calendar?start=YYYY-MM-DD&end=YYYY-MM-DD` — local events, recurring occurrences, meal plans, and synced events
- `GET|POST /api/events`, `PUT|DELETE /api/events/:id`
- `GET|POST /api/recipes`, `PUT|DELETE /api/recipes/:id`
- `GET|POST /api/meal-plans?start=&end=`, `PUT|DELETE /api/meal-plans/:id`
- `GET|POST /api/grocery`, `PUT|DELETE /api/grocery/:id`, `POST /api/grocery/from-recipe`, `POST /api/grocery/clear-checked`, `POST /api/grocery/check-all`, `POST /api/grocery/clear-all`
- Kroger (optional): `GET /api/kroger/status`, `PUT|DELETE /api/kroger/config`, `POST /api/kroger/stores/search`, `POST /api/kroger/store`, `POST /api/kroger/auth/url`, `GET /api/kroger/callback`, `DELETE /api/kroger/cart`, `GET /api/kroger/grocery`, `POST /api/kroger/matches/sync`, `GET /api/kroger/products`, `POST|DELETE /api/kroger/matches/:itemId`, `POST /api/kroger/cart/add`
- `GET|POST /api/subscriptions`, `PUT|DELETE /api/subscriptions/:id`, `POST /api/subscriptions/:id/sync`, `POST /api/subscriptions/sync-all`
- `GET /api/export.ics`

---

## Palettes & icons

**Color palettes.** Six four-color palettes ship with GioCalendar. Each one has four roles: neutral (backgrounds and borders), primary (accent and actions), soft (highlights and selected states), and secondary (text tones and dark surfaces).

| Palette | Neutral | Accent | Soft | Deep |
|---|---|---|---|---|
| **Brick & Blush (default)** | `#D6DCE0` | `#912D21` | `#F4D1CD` | `#665E52` |
| Ocean & Sand | `#D9E4EA` | `#1F5F8B` | `#D8EAF4` | `#5B6670` |
| Forest & Sage | `#DDE4DC` | `#2F6B4F` | `#D6E7D8` | `#59634F` |
| Plum & Rose | `#E4DEE8` | `#7B3F73` | `#F0DDE9` | `#60556B` |
| Amber & Ink | `#E8E1D5` | `#B45309` | `#F6E3C5` | `#5C5142` |
| Teal & Mist | `#D7E2E3` | `#0F766E` | `#D1ECE7` | `#4D5F60` |

Choosing a palette adopts its accent automatically; the custom accent control can still fine-tune the primary color without changing the rest of the palette. Appearance settings (palette, accent, theme, week start) are stored locally in each browser (`localStorage`), while the server keeps defaults for new browsers. Older databases automatically migrate to the new default palette and accent on first start.

**Icons.** The SVGs from the project’s `/icons` folder are copied into `app/static/icons/` so they’re included in the Docker image, then rendered as tintable CSS masks by `js/icons.js`. Built-in tag icons are Work → building, Meal → burger & fries, Birthday → cake, Movie → movie camera, Holidays → party horn, Events → star; the GioCalendar brand mark and favicon use the supplied calendar + G icon (`giocalendar.svg`). Icons are Font Awesome SVGs (license headers are retained in the files).

## Notes & limitations

- **Single workspace by design.** Anyone who can open the app shares the same data. Use `APP_PASSWORD` plus network controls for privacy.
- **Server-side timezone.** Events are stored as local wall-clock times using the server’s `TZ`. Set `TZ` to your household timezone so “today”, reminders, and synced times line up.
- **Read-only synced feeds.** Synced events can’t be edited in GioCalendar by design; edit them at the source.
- **Local recurring events** repeat indefinitely (no end date/COUNT UI). Daily, Weekly, Every 2 weeks, Monthly, and Yearly are supported; individual occurrences can be moved or skipped, and changing the series start or recurrence resets those exceptions.
- **Slot picking in Week/Day view** creates a 1-hour event (or 23:00–23:59 for the last hour) that you can adjust in the form.
- **ICS security.** The sync feature fetches URLs you provide from your server. Only add feeds you trust, since a malicious URL could target hosts reachable from your server.
- **TheMealDB attribution & key.** Recipe data and imagery come from [TheMealDB](https://www.themealdb.com/) and are credited in the lookup modal and imported recipes. The development key `1` is intended for testing; for a public app, add your own key in Settings → Integrations. Imported recipe images load from `themealdb.com` (allowlisted in the app’s CSP).
- **Kroger (optional).** Requires your own Kroger developer app credentials and a redirect URI registered in Kroger. Product matching is heuristic and manual override is available; price and package estimates can differ from checkout. Add to cart requires connecting a Kroger account with the `cart.basic:write` scope and may depend on API access approved for your Kroger app. Kroger credentials and tokens stay in your local database and are only sent to `api.kroger.com` when you use the integration.
- **Docker not required for preview.** `python app/server.py` gives the exact same app on localhost; Docker is only packaging for the server.

---

## License

GioCalendar is open source software released under the [MIT License](LICENSE). You are free to use, modify, and self-host it, including for commercial purposes, provided the copyright notice and permission notice are included in copies or substantial portions of the software. See [LICENSE](LICENSE) for the full text.

Third-party assets and integrations retain their own licenses and terms: Font Awesome SVG icons keep their embedded license headers, TheMealDB data and imagery are attributed in the app, and optional Kroger integration use is subject to Kroger’s developer terms.

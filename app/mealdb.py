"""TheMealDB lookup helpers (recipe search, details, and normalization)."""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

BASE_URL = "https://www.themealdb.com/api/json/v1"
ATTRIBUTION = "Recipe data and imagery: TheMealDB (https://www.themealdb.com/)"
DEV_KEY = "1"


class MealDbError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.message = message
        self.status = status


UNICODE_FRACTIONS = {
    "½": 0.5,
    "¼": 0.25,
    "¾": 0.75,
    "⅓": 1 / 3,
    "⅔": 2 / 3,
    "⅛": 0.125,
    "⅜": 0.375,
    "⅝": 0.625,
    "⅞": 0.875,
}

PRODUCE_WORDS = (
    "onion", "garlic", "tomato", "lemon", "lime", "potato", "carrot", "celery", "mushroom",
    "spinach", "lettuce", "cucumber", "broccoli", "cauliflower", "cabbage", "zucchini",
    "courgette", "aubergine", "eggplant", "bell pepper", "capsicum", "chilli", "chili",
    "ginger", "parsley", "coriander", "cilantro", "basil", "thyme", "rosemary", "mint",
    "dill", "spring onion", "scallion", "leek", "avocado", "apple", "banana", "orange",
    "berry", "strawberr", "blueberr", "raspberr", "grape", "mango", "peach", "pear",
    "pineapple", "watermelon", "corn", "peas", "green bean", "asparagus", "beetroot",
    "radish", "squash", "pumpkin", "sweet potato", "salad", "rocket", "arugula", "fennel",
    "shallot", "lemongrass", "bean sprout", "pak choi", "bok choy", "cassava", "plantain",
)

DAIRY_WORDS = (
    "milk", "butter", "cheese", "cream", "yogurt", "yoghurt", "egg", "mascarpone",
    "ricotta", "parmesan", "cheddar", "mozzarella", "feta", "creme fraiche", "crème fraîche",
)

MEAT_WORDS = (
    "chicken", "beef", "pork", "lamb", "bacon", "sausage", "ham", "turkey", "duck", "fish",
    "salmon", "tuna", "prawn", "shrimp", "cod", "haddock", "mince", "steak", "anchov",
    "seafood", "mussel", "clam", "squid", "crab", "lobster", "meatball", "chorizo",
    "prosciutto", "salami", "trout", "mackerel", "sardine",
)

BAKERY_WORDS = (
    "bread", "baguette", "bun", "roll", "tortilla", "pita", "naan", "pastry", "filo",
    "croissant", "bagel", "brioche", "wrap",
)

PANTRY_WORDS = (
    "salt", "pepper", "flour", "sugar", "oil", "rice", "pasta", "spaghetti", "noodle",
    "macaroni", "penne", "fusilli", "rigatoni", "fettuccine", "linguine", "lasagne", "orzo", "gnocchi",
    "sauce", "puree", "paste", "ketchup", "seasoning", "stock", "broth", "vinegar", "honey", "syrup",
    "spice", "cumin", "paprika", "cinnamon", "nutmeg", "oregano", "bay leaf", "vanilla",
    "baking", "yeast", "lentil", "chickpea", "bean", "canned", "tin", "coconut milk",
    "coconut cream", "peanut butter", "breadcrumb", "couscous", "quinoa", "oats", "cereal",
    "cornflour", "cornstarch", "curry", "cardamom", "clove", "turmeric", "sesame", "almond",
    "walnut", "cashew", "peanut", "raisin", "sultana", "tomato puree", "sun-dried",
    "bicarbonate", "baking powder", "saffron", "cayenne", "garam masala", "miso", "tahini",
)

DRINKS_WORDS = (
    "wine", "beer", "juice", "soda", "sparkling", "coffee", "tea", "cola", "lemonade",
    "cider", "brandy", "rum", "whisky", "vodka", "liqueur",
)


def _api_url(api_key: str | None, endpoint: str, params: dict | None = None) -> str:
    key = str(api_key or "").strip() or DEV_KEY
    url = f"{BASE_URL}/{urllib.parse.quote(key, safe='')}/{endpoint}"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    return url


def _request_json(url: str) -> object:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "GioCalendar/1.0 (self-hosted recipe lookup)",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            raw = response.read(6 * 1024 * 1024 + 1)
    except urllib.error.HTTPError as exc:
        status = exc.code
        exc.close()
        if status in (401, 403):
            raise MealDbError(
                "TheMealDB rejected the API key. Check the key in Settings → Integrations."
            ) from None
        if status == 429:
            raise MealDbError("TheMealDB rate limit reached. Try again in a little while.") from None
        raise MealDbError(f"TheMealDB returned HTTP {status}.") from None
    except Exception as exc:
        raise MealDbError(f"Could not reach TheMealDB: {exc}") from None
    if len(raw) > 6 * 1024 * 1024:
        raise MealDbError("TheMealDB response was too large.")
    try:
        return json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise MealDbError("TheMealDB returned an invalid response.") from None


def _extract_meals(data: object) -> list[dict]:
    if not isinstance(data, dict):
        raise MealDbError("TheMealDB returned an unexpected response. Check the API key.")
    meals = data.get("meals")
    if meals is None:
        return []
    if not isinstance(meals, list):
        raise MealDbError("TheMealDB returned an unexpected response.")
    return [meal for meal in meals if isinstance(meal, dict)]


def parse_measure(measure: str | None) -> tuple[float | None, str]:
    """Split a free-form measure like '1 1/2 tbsp' into quantity and unit text.

    When no numeric amount is present the measure is kept verbatim as the unit,
    so nothing from the original recipe is invented or dropped.
    """
    raw = re.sub(r"\s+", " ", str(measure or "").replace("\u00a0", " ")).strip()
    if not raw:
        return None, ""

    match = re.match(r"^(\d+)\s+(\d+)\s*/\s*(\d+)\b\s*(.*)$", raw)
    if match and int(match.group(3)) != 0:
        quantity = int(match.group(1)) + int(match.group(2)) / int(match.group(3))
        return round(quantity, 4), match.group(4).strip()[:40]

    match = re.match(r"^(\d+)\s*/\s*(\d+)\b\s*(.*)$", raw)
    if match and int(match.group(2)) != 0:
        return round(int(match.group(1)) / int(match.group(2)), 4), match.group(3).strip()[:40]

    if raw[0] in UNICODE_FRACTIONS:
        return UNICODE_FRACTIONS[raw[0]], raw[1:].strip()[:40]

    match = re.match(r"^(\d+(?:[.,]\d+)?)\s*(.*)$", raw)
    if match:
        try:
            quantity = float(match.group(1).replace(",", "."))
        except ValueError:
            quantity = None
        if quantity is not None and quantity > 0:
            return round(quantity, 4), match.group(2).strip()[:40]

    return None, raw[:40]


def categorize_ingredient(name: str) -> str:
    text = str(name or "").lower()
    if "frozen" in text:
        return "Frozen"
    if any(word in text for word in ("paper towel", "foil", "cling film", "washing")):
        return "Household"
    if any(
        word in text
        for word in (
            "bell pepper", "red pepper", "green pepper", "yellow pepper", "capsicum", "chilli",
            "chili", "scotch bonnet", "jalapeno", "jalapeño",
        )
    ):
        return "Produce"
    if any(word in text for word in PANTRY_WORDS):
        return "Pantry"
    if any(word in text for word in PRODUCE_WORDS):
        return "Produce"
    if any(word in text for word in DAIRY_WORDS):
        return "Dairy"
    if any(word in text for word in MEAT_WORDS):
        return "Meat & Seafood"
    if any(word in text for word in BAKERY_WORDS):
        return "Bakery"
    if any(word in text for word in DRINKS_WORDS):
        return "Drinks"
    return "Other"


def _clean_instructions(value) -> str:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def normalize_meal(raw: dict) -> dict:
    if not isinstance(raw, dict):
        raise MealDbError("TheMealDB returned an unexpected meal record.")
    meal_id = str(raw.get("idMeal") or "").strip()
    name = re.sub(r"\s+", " ", str(raw.get("strMeal") or "")).strip() or "Imported meal"

    ingredients = []
    for index in range(1, 21):
        ingredient_name = re.sub(r"\s+", " ", str(raw.get(f"strIngredient{index}") or "")).strip()
        if not ingredient_name:
            continue
        quantity, unit = parse_measure(str(raw.get(f"strMeasure{index}") or ""))
        ingredients.append(
            {
                "name": ingredient_name[:120],
                "quantity": quantity,
                "unit": unit,
                "category": categorize_ingredient(ingredient_name),
            }
        )

    source_url = ""
    if meal_id:
        source_url = f"https://www.themealdb.com/meal/{urllib.parse.quote(meal_id, safe='')}"

    return {
        "id": meal_id,
        "name": name[:160],
        "category": str(raw.get("strCategory") or "").strip(),
        "area": str(raw.get("strArea") or "").strip(),
        "instructions": _clean_instructions(raw.get("strInstructions")),
        "thumb": str(raw.get("strMealThumb") or "").strip(),
        "source": str(raw.get("strSource") or "").strip(),
        "youtube": str(raw.get("strYoutube") or "").strip(),
        "tags": str(raw.get("strTags") or "").strip(),
        "ingredients": ingredients,
        "sourceUrl": source_url,
    }


def search_meals(api_key: str | None, query: str) -> list[dict]:
    text = re.sub(r"\s+", " ", str(query or "")).strip()
    if not text:
        return []
    data = _request_json(_api_url(api_key, "search.php", {"s": text}))
    results = []
    for raw in _extract_meals(data):
        meal_id = str(raw.get("idMeal") or "").strip()
        if not meal_id:
            continue
        results.append(
            {
                "id": meal_id,
                "name": str(raw.get("strMeal") or "Unnamed meal").strip(),
                "category": str(raw.get("strCategory") or "").strip(),
                "area": str(raw.get("strArea") or "").strip(),
                "thumb": str(raw.get("strMealThumb") or "").strip(),
            }
        )
    return results


def lookup_meal(api_key: str | None, meal_id: str) -> dict:
    mid = str(meal_id or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", mid):
        raise MealDbError("Invalid meal id.", 400)
    data = _request_json(_api_url(api_key, "lookup.php", {"i": mid}))
    meals = _extract_meals(data)
    if not meals:
        raise MealDbError("Meal not found on TheMealDB.", 404)
    return normalize_meal(meals[0])


def random_meal(api_key: str | None) -> dict:
    data = _request_json(_api_url(api_key, "random.php"))
    meals = _extract_meals(data)
    if not meals:
        raise MealDbError("TheMealDB did not return a meal.")
    return normalize_meal(meals[0])


def fetched_at() -> str:
    return datetime.now().replace(microsecond=0).isoformat(timespec="seconds")

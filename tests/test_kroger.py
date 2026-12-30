from __future__ import annotations

import unittest
import urllib.parse
from unittest.mock import patch

from app import kroger
from app.kroger import KrogerError
from test_app import BaseApiTest


def raw_product(upc, description, size, regular, promo=None, stock="HIGH"):
    return {
        "productId": upc,
        "upc": upc,
        "description": description,
        "brand": description.split(" ")[0],
        "productPageURI": f"/p/test/{upc}",
        "categories": ["Pantry"],
        "aisleLocations": [{"description": "Aisle 5"}],
        "images": [{"sizes": [{"size": "medium", "url": f"https://www.kroger.com/product/images/medium/front/{upc}"}]}],
        "items": [
            {
                "itemId": upc,
                "size": size,
                "soldBy": "UNIT",
                "price": {"regular": regular, "promo": promo, "regularPerUnitEstimate": 0.25},
                "inventory": {"stockLevel": stock},
                "fulfillment": {"instore": True, "curbside": True},
            }
        ],
    }


class KrogerHelperTests(unittest.TestCase):
    def test_estimate_packages(self):
        self.assertEqual(kroger.estimate_packages(10, "lb", "5 lb"), 2)
        self.assertEqual(kroger.estimate_packages(6, "cups", "1 gal"), 1)
        self.assertEqual(kroger.estimate_packages(12, "each", "12 ct"), 1)
        self.assertEqual(kroger.estimate_packages(2, "", "1 ct"), 2)
        self.assertEqual(kroger.estimate_packages(2, "cans", "14 oz"), 2)
        self.assertEqual(kroger.estimate_packages(2, "cups", "5 lb"), 1)
        self.assertEqual(kroger.estimate_packages(None, "", "16 oz"), 1)
        self.assertEqual(kroger.estimate_packages(24, "count", "12 ct"), 2)

    def test_normalize_product_and_effective_price(self):
        product = kroger.normalize_product(raw_product("0001111041700", "Kroger 2% Milk", "1 gal", 3.49, 2.99))
        self.assertEqual(product["upc"], "0001111041700")
        self.assertEqual(product["description"], "Kroger 2% Milk")
        self.assertEqual(product["size"], "1 gal")
        self.assertEqual(product["regularPrice"], 3.49)
        self.assertEqual(product["promoPrice"], 2.99)
        self.assertEqual(product["stockLevel"], "HIGH")
        self.assertEqual(product["aisle"], "Aisle 5")
        self.assertEqual(product["productPageUrl"], "https://www.kroger.com/p/test/0001111041700")
        self.assertEqual(kroger.effective_price(product), 2.99)
        no_promo = kroger.normalize_product(raw_product("0001111041701", "Kroger Eggs", "12 ct", 4.99))
        self.assertEqual(kroger.effective_price(no_promo), 4.99)

    def test_match_score_and_choice(self):
        milk = kroger.normalize_product(raw_product("0001111041700", "Kroger 2% Reduced Fat Milk", "1 gal", 3.49))
        butter = kroger.normalize_product(raw_product("0001111041701", "Kroger Salted Butter", "1 lb", 5.99))
        self.assertGreaterEqual(kroger.match_score("milk", milk), 0.6)
        self.assertLess(kroger.match_score("salt", butter), 0.6)

        chosen, score = kroger.choose_best_product([butter, milk], {"name": "Milk", "unit": ""})
        self.assertEqual(chosen["upc"], milk["upc"])
        self.assertGreaterEqual(score, 0.6)
        chosen_none, _ = kroger.choose_best_product([butter], {"name": "Salt", "unit": ""})
        self.assertIsNone(chosen_none)

    def test_fractional_sizes_and_weight_estimates(self):
        self.assertEqual(kroger.estimate_packages(1, "gal", "1/2 gal"), 2)
        self.assertEqual(kroger.estimate_packages(8, "oz", "8 oz (227 g)"), 1)
        self.assertEqual(kroger.estimate_packages(1.5, "lb", "1 lb", "weight"), 2)

    def test_prefers_plain_product_over_deli_variant(self):
        deli = kroger.normalize_product(
            raw_product("0001111041700", "Oscar Mayer Deli Fresh Rotisserie Seasoned Chicken Breast Thin Sliced Lunchmeat", "9 oz", 4.49)
        )
        fresh = kroger.normalize_product(
            raw_product("0001111041701", "Heritage Farm Boneless Skinless Chicken Breasts", "1 lb", 2.59)
        )
        self.assertLess(kroger.match_score("chicken breast", deli), 0.6)
        chosen, _ = kroger.choose_best_product([deli, fresh], {"name": "Chicken breast", "unit": "lb"})
        self.assertEqual(chosen["description"], fresh["description"])

        flavored = kroger.normalize_product(
            raw_product("0001111041702", "Pillars Strawberry Drinkable Greek Yogurt", "12 fl oz", 2.99)
        )
        plain = kroger.normalize_product(
            raw_product("0001111041703", "Kroger Plain Greek Yogurt", "32 oz", 4.99)
        )
        chosen_yogurt, _ = kroger.choose_best_product([flavored, plain], {"name": "Greek yogurt", "unit": "tub"})
        self.assertEqual(chosen_yogurt["description"], plain["description"])

    def test_build_cart_items_merges_duplicate_upcs(self):
        matches = [
            {"upc": "0001111041700", "packages": 2},
            {"upc": "0001111041700", "packages": 3},
            {"upc": "0001111041701", "packages": 1},
        ]
        items, total = kroger.build_cart_items(matches, "DELIVERY")
        self.assertEqual(total, 6)
        by_upc = {item["upc"]: item for item in items}
        self.assertEqual(by_upc["0001111041700"]["quantity"], 5)
        self.assertEqual(by_upc["0001111041700"]["modality"], "DELIVERY")


class KrogerApiTests(BaseApiTest):
    def test_status_and_config_validation(self):
        status, data = self.request("GET", "/api/kroger/status")
        self.assertEqual(status, 200)
        self.assertFalse(data["configured"])
        self.assertFalse(data["credentialsSaved"])
        self.assertFalse(data["hasClientSecret"])
        self.assertTrue(data["redirectUri"].endswith("/api/kroger/callback"))

        status, error = self.request("POST", "/api/kroger/stores/search", {"zip": "45044"})
        self.assertEqual(status, 400)
        self.assertIn("client id", error["error"].lower())

        status, data = self.request(
            "PUT",
            "/api/kroger/config",
            {
                "clientId": "client-123",
                "clientSecret": "secret-456",
                "redirectUri": "https://giocalendar.example/api/kroger/callback",
            },
        )
        self.assertEqual(status, 200)
        self.assertTrue(data["credentialsSaved"])
        self.assertTrue(data["hasClientSecret"])
        self.assertEqual(data["clientId"], "client-123")
        self.assertNotIn("clientSecret", data)
        self.assertFalse(data["configured"])

        status, error = self.request("PUT", "/api/kroger/config", {"redirectUri": "javascript:alert(1)"})
        self.assertEqual(status, 400)

        status, data = self.request("PUT", "/api/kroger/config", {"clientSecret": ""})
        self.assertEqual(status, 200)
        self.assertTrue(data["hasClientSecret"])

        status, error = self.request("PUT", "/api/kroger/config", {"clientSecret": "secret-456"})
        self.assertEqual(status, 200)

        status, data = self.request("DELETE", "/api/kroger/config")
        self.assertEqual(status, 200)
        self.assertFalse(data["credentialsSaved"])
        self.assertFalse(data["hasClientSecret"])
        self.assertEqual(data["clientId"], "")

    def test_mock_full_kroger_flow(self):
        status, _ = self.request(
            "PUT",
            "/api/kroger/config",
            {
                "clientId": "client-123",
                "clientSecret": "secret-456",
                "redirectUri": "https://giocalendar.example/api/kroger/callback",
            },
        )
        self.assertEqual(status, 200)

        status, flour = self.request(
            "POST", "/api/grocery", {"name": "Flour", "quantity": 2, "unit": "cup", "category": "Pantry"}
        )
        self.assertEqual(status, 201)
        status, milk = self.request(
            "POST", "/api/grocery", {"name": "Milk", "quantity": 2, "unit": "gal", "category": "Dairy"}
        )
        self.assertEqual(status, 201)
        status, paper = self.request(
            "POST", "/api/grocery", {"name": "Paper towels", "quantity": 1, "unit": "roll", "category": "Household"}
        )
        self.assertEqual(status, 201)
        self.request("POST", "/api/grocery", {"name": "Checked milk", "quantity": 1, "unit": "gal"})
        checked = next(item for item in self.request("GET", "/api/grocery")[1] if item["name"] == "Checked milk")
        self.request("PUT", f"/api/grocery/{checked['id']}", {"checked": True})

        calls = []
        flour_product = raw_product("0001111041500", "Kroger All-Purpose Flour", "5 lb", 4.99, 3.99)
        milk_product = raw_product("0001111041700", "Kroger 2% Reduced Fat Milk", "1 gal", 3.49)
        milk_alt_product = raw_product("0001111041709", "Kroger Whole Milk", "1 gal", 4.49)
        store_raw = {
            "locationId": "01400376",
            "storeNumber": "00376",
            "name": "Kroger Landen",
            "chain": "KROGER",
            "phone": "5135551234",
            "address": {"addressLine1": "123 Main St", "city": "Maineville", "state": "OH", "zipCode": "45039"},
            "geolocation": {"latitude": 39.3, "longitude": -84.2},
        }

        def fake_http(url, *, method="GET", headers=None, body=None, form=None, timeout=15):
            calls.append({"url": url, "method": method, "headers": headers or {}, "body": body, "form": form})
            parsed = urllib.parse.urlparse(url)
            path = parsed.path
            query = urllib.parse.parse_qs(parsed.query)
            if path.endswith("/connect/oauth2/token"):
                grant = (form or {}).get("grant_type")
                if grant == "client_credentials":
                    return 200, {"access_token": "app-token", "expires_in": 1800, "token_type": "bearer"}
                if grant == "authorization_code":
                    return 200, {
                        "access_token": "cart-token",
                        "refresh_token": "refresh-1",
                        "expires_in": 1800,
                        "token_type": "bearer",
                    }
                if grant == "refresh_token":
                    return 200, {
                        "access_token": "cart-token-2",
                        "refresh_token": "refresh-2",
                        "expires_in": 1800,
                        "token_type": "bearer",
                    }
                return 400, {"error": "unsupported_grant_type"}
            if path == "/v1/locations":
                return 200, {"data": [store_raw]}
            if path.startswith("/v1/locations/"):
                return 200, {"data": store_raw}
            if path == "/v1/products":
                term = (query.get("filter.term") or [""])[0].lower()
                if "flour" in term:
                    return 200, {"data": [flour_product]}
                if "milk" in term:
                    return 200, {"data": [milk_product]}
                return 200, {"data": []}
            if path.startswith("/v1/products/"):
                product_upc = path.rsplit("/", 1)[-1]
                if product_upc == "0001111041500":
                    return 200, {"data": flour_product}
                if product_upc == "0001111041700":
                    return 200, {"data": milk_product}
                if product_upc == "0001111041709":
                    return 200, {"data": milk_alt_product}
                return 400, {"reason": "product not found"}
            if path == "/v1/cart/add":
                return 204, None
            return 404, {"error": "unexpected"}

        with patch("app.kroger._http_json", side_effect=fake_http):
            status, data = self.request("POST", "/api/kroger/stores/search", {"zip": "45044"})
            self.assertEqual(status, 200)
            self.assertEqual(len(data["stores"]), 1)
            self.assertEqual(data["stores"][0]["locationId"], "01400376")

            status, data = self.request("POST", "/api/kroger/store", {"locationId": "01400376"})
            self.assertEqual(status, 200)
            self.assertTrue(data["configured"])
            self.assertEqual(data["store"]["name"], "Kroger Landen")

            status, data = self.request("POST", "/api/kroger/matches/sync", {})
            self.assertEqual(status, 200)
            self.assertEqual(data["matchedCount"], 2)
            self.assertEqual(data["unmatchedCount"], 1)
            self.assertAlmostEqual(data["estimateTotal"], 10.97)
            rows = {row["item"]["id"]: row for row in data["rows"]}
            self.assertEqual(rows[flour["id"]]["match"]["description"], "Kroger All-Purpose Flour")
            self.assertEqual(rows[flour["id"]]["match"]["packages"], 1)
            self.assertAlmostEqual(rows[flour["id"]]["match"]["lineTotal"], 3.99)
            self.assertEqual(rows[milk["id"]]["match"]["packages"], 2)
            self.assertAlmostEqual(rows[milk["id"]]["match"]["lineTotal"], 6.98)
            self.assertIsNone(rows[paper["id"]]["match"])

            # Add to cart requires an account connection first.
            status, error = self.request("POST", "/api/kroger/cart/add", {})
            self.assertEqual(status, 400)
            self.assertIn("connect", error["error"].lower())

            # Start OAuth and complete it with a mocked token exchange.
            status, auth = self.request("POST", "/api/kroger/auth/url", {})
            self.assertEqual(status, 200)
            auth_query = urllib.parse.parse_qs(urllib.parse.urlparse(auth["url"]).query)
            self.assertEqual(auth_query["scope"], ["cart.basic:write"])
            self.assertEqual(auth_query["client_id"], ["client-123"])
            state = auth_query["state"][0]
            result = self.server.kroger.complete_auth("auth-code", state)
            self.assertTrue(result["cartConnected"])

            status, error = self.request("POST", "/api/kroger/matches/sync", {"refresh": True})
            self.assertEqual(status, 200)
            status, added = self.request("POST", "/api/kroger/cart/add", {})
            self.assertEqual(status, 200)
            self.assertEqual(added["added"], 2)
            self.assertEqual(added["modality"], "PICKUP")
            cart_call = next(call for call in calls if call["url"].endswith("/v1/cart/add"))
            self.assertEqual(cart_call["method"], "PUT")
            self.assertEqual(cart_call["headers"]["Authorization"], "Bearer cart-token")
            payload_by_upc = {item["upc"]: item for item in cart_call["body"]["items"]}
            self.assertEqual(payload_by_upc["0001111041500"]["quantity"], 1)
            self.assertEqual(payload_by_upc["0001111041700"]["quantity"], 2)
            self.assertEqual(payload_by_upc["0001111041700"]["modality"], "PICKUP")

            # Manually choose a different product for one item.
            status, data = self.request("POST", f"/api/kroger/matches/{milk['id']}", {"upc": "0001111041709"})
            self.assertEqual(status, 200)
            self.assertEqual(data["matchedCount"], 2)
            milk_row = next(row for row in data["rows"] if row["item"]["id"] == milk["id"])
            self.assertEqual(milk_row["match"]["upc"], "0001111041709")
            self.assertEqual(milk_row["match"]["description"], "Kroger Whole Milk")
            self.assertTrue(milk_row["match"]["manual"])

            # Refreshing prices keeps the manual pick instead of overwriting it.
            status, data = self.request("POST", "/api/kroger/matches/sync", {"refresh": True})
            self.assertEqual(status, 200)
            milk_row = next(row for row in data["rows"] if row["item"]["id"] == milk["id"])
            self.assertEqual(milk_row["match"]["upc"], "0001111041709")
            self.assertTrue(milk_row["match"]["manual"])

            # Change cart modality and check state.
            status, data = self.request("PUT", "/api/kroger/config", {"cartModality": "DELIVERY"})
            self.assertEqual(status, 200)
            self.assertEqual(data["cartModality"], "DELIVERY")

            # Remove one match and disconnect the cart account.
            status, data = self.request("DELETE", f"/api/kroger/matches/{milk['id']}")
            self.assertEqual(status, 200)
            self.assertEqual(data["matchedCount"], 1)
            self.assertEqual(data["unmatchedCount"], 2)

            status, data = self.request("DELETE", "/api/kroger/cart")
            self.assertEqual(status, 200)
            self.assertFalse(data["cartConnected"])

        # Invalid OAuth state is rejected.
        with self.assertRaises(KrogerError):
            self.server.kroger.complete_auth("code", "missing-state")


if __name__ == "__main__":
    unittest.main()

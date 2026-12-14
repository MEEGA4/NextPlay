from datetime import datetime, timezone
from http.client import IncompleteRead
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
from urllib.error import URLError
from uuid import UUID

from wikidata import Wikidata


class WikidataFallbackTests(TestCase):
    def setUp(self):
        self.game = SimpleNamespace(
            id=UUID("adc2f356-d488-51cb-86f1-4545f11bfc41"),
            wikidataId="Q279446",
            title="Portal 2",
            description="Solve puzzles with a portal gun.",
            officialWebsite=None,
        )
        self.cache = Mock()
        self.cache.find_one.return_value = {
            "fetchedAt": datetime.now(timezone.utc),
            "metadata": {"description": "Description from Wikidata."},
        }

    @patch.dict("os.environ", {"WIKIDATA_ENABLED": "0"})
    @patch("wikidata.fetch_entity")
    def test_disabled_enrichment_uses_local_fields_with_a_warm_cache(self, fetch):
        result = Wikidata(self.cache).enrich(self.game)
        self.assertEqual(result.status, "local")
        self.assertEqual(result.description, self.game.description)
        self.assertEqual(result.wikidataFields, [])
        self.cache.find_one.assert_not_called()
        fetch.assert_not_called()

    @patch.dict("os.environ", {"WIKIDATA_ENABLED": "1"})
    @patch("wikidata.fetch_entity")
    def test_enabled_enrichment_reuses_fresh_cached_metadata(self, fetch):
        result = Wikidata(self.cache).enrich(self.game)
        self.assertEqual(result.status, "cache")
        self.assertEqual(result.description, "Description from Wikidata.")
        self.assertEqual(result.wikidataFields, ["description"])
        self.cache.find_one.assert_called_once_with({"_id": str(self.game.id), "wikidataId": "Q279446"})
        fetch.assert_not_called()

    @patch.dict("os.environ", {"WIKIDATA_ENABLED": "1"})
    @patch("wikidata.fetch_entity", side_effect=URLError("Wikidata unavailable"))
    def test_outage_returns_local_metadata_and_delays_retries(self, fetch):
        self.cache.find_one.return_value = None

        def store_retry(_key, document, *, upsert):
            self.assertTrue(upsert)
            self.cache.find_one.return_value = document

        self.cache.replace_one.side_effect = store_retry
        source = Wikidata(self.cache)
        for _ in range(2):
            result = source.enrich(self.game)
            self.assertEqual(result.status, "local")
            self.assertEqual(result.label, self.game.title)
            self.assertEqual(result.description, self.game.description)
        fetch.assert_called_once_with("Q279446", source.user_agent)
        self.cache.replace_one.assert_called_once()

    @patch.dict("os.environ", {"WIKIDATA_ENABLED": "1"})
    @patch("wikidata.urlopen")
    def test_interrupted_entity_download_uses_the_local_game(self, urlopen):
        self.cache.find_one.return_value = None
        response = urlopen.return_value.__enter__.return_value
        response.read.side_effect = IncompleteRead(b"partial")
        result = Wikidata(self.cache).enrich(self.game)
        self.assertEqual(result.status, "local")
        self.assertEqual(result.description, self.game.description)
        self.assertEqual(result.wikidataFields, [])
        self.assertIn("retryAfter", self.cache.replace_one.call_args.args[1])

    @patch.dict("os.environ", {"WIKIDATA_ENABLED": "1"})
    @patch("wikidata.fetch_entity", return_value={"label": "Portal II", "description": None})
    def test_partial_metadata_identifies_only_the_remote_fields(self, fetch):
        self.cache.find_one.return_value = None
        result = Wikidata(self.cache).enrich(self.game)
        self.assertEqual(result.label, "Portal II")
        self.assertEqual(result.description, self.game.description)
        self.assertEqual(result.wikidataFields, ["label"])
        self.assertEqual(result.status, "wikidata")

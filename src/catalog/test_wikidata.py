from datetime import datetime, timezone
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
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

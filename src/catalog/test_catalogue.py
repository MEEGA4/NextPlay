import json
from pathlib import Path
from unittest import TestCase

from main import validate_catalogue


class CatalogueSeedTests(TestCase):
    def setUp(self):
        self.rows = json.loads(Path(__file__).with_name("games.json").read_text(encoding="utf-8"))

    def test_seed_ids_survive_reordering_and_artwork_has_a_source(self):
        games = validate_catalogue(self.rows)
        self.assertEqual(len(games), len(self.rows))
        self.assertEqual(games, validate_catalogue(reversed(self.rows)))
        for game in games.values():
            self.assertEqual(game.artwork.sourceUrl.scheme, "https")

    def test_duplicate_slug_cannot_replace_another_game(self):
        with self.assertRaisesRegex(ValueError, "Duplicate catalogue slug"):
            validate_catalogue([*self.rows, self.rows[0]])

    def test_every_game_has_distinct_platform_choices(self):
        for platforms in ([], ["PC", "PC"]):
            with self.subTest(platforms=platforms), self.assertRaisesRegex(ValueError, "distinct platforms"):
                validate_catalogue([{**self.rows[0], "platforms": platforms}])

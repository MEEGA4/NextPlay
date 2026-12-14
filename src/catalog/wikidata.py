import json
import os
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from http.client import HTTPException
from threading import Lock
from typing import Literal
from urllib.request import Request, urlopen

from pydantic import BaseModel, HttpUrl, TypeAdapter, ValidationError


ENTITY_DATA = "https://www.wikidata.org/wiki/Special:EntityData/"
ENTITY_PAGE = "https://www.wikidata.org/wiki/"
CACHE_AGE = timedelta(hours=24)
RETRY_DELAY = timedelta(minutes=5)
MAX_ENTITY_BYTES = 2 * 1024 * 1024
WEB_URL = TypeAdapter(HttpUrl)
FIELD_NAMES = ("label", "description", "officialWebsite")
FieldName = Literal["label", "description", "officialWebsite"]


class Enrichment(BaseModel):
    status: Literal["wikidata", "cache", "local"]
    wikidataId: str | None = None
    sourceUrl: HttpUrl | None = None
    fetchedAt: datetime | None = None
    label: str
    description: str
    officialWebsite: HttpUrl | None = None
    wikidataFields: list[FieldName]


def localized(fields):
    for language in ("en", "mul", "es"):
        value = fields.get(language, {}).get("value")
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def website(claims):
    ranked = sorted(claims, key=lambda claim: claim.get("rank") != "preferred")
    for claim in ranked:
        if claim.get("rank") == "deprecated":
            continue
        value = claim.get("mainsnak", {}).get("datavalue", {}).get("value")
        if not isinstance(value, str):
            continue
        try:
            url = WEB_URL.validate_python(value)
        except ValidationError:
            continue
        if not url.username and not url.password:
            return str(url)
    return None


def fetch_entity(wikidata_id, user_agent):
    request = Request(ENTITY_DATA + wikidata_id + ".json", headers={
        "User-Agent": user_agent, "Accept": "application/json",
    })
    with urlopen(request, timeout=2.5) as response:
        payload = response.read(MAX_ENTITY_BYTES + 1)
    if len(payload) > MAX_ENTITY_BYTES:
        raise ValueError("Wikidata entity exceeded the response size limit.")
    entity = json.loads(payload)["entities"][wikidata_id]
    if entity.get("id") != wikidata_id:
        raise ValueError("Wikidata returned a different entity.")
    return {
        "label": localized(entity.get("labels", {})),
        "description": localized(entity.get("descriptions", {})),
        "officialWebsite": website(entity.get("claims", {}).get("P856", [])),
    }


class Wikidata:
    def __init__(self, cache):
        self.cache = cache
        self.enabled = os.getenv("WIKIDATA_ENABLED", "1") != "0"
        self.user_agent = (os.getenv("WIKIDATA_USER_AGENT")
                           or "NextPlayAcademicCatalogue/1.0 (academic game catalogue)")
        self.game_locks = defaultdict(Lock)

    def enrich(self, game):
        wikidata_id = game.wikidataId
        if not wikidata_id or not self.enabled:
            return self.result(game)
        key = {"_id": str(game.id), "wikidataId": wikidata_id}
        with self.game_locks[game.id]:
            now = datetime.now(timezone.utc)
            saved = self.cache.find_one(key) or {}
            fetched_at = saved.get("fetchedAt")
            if fetched_at and now - fetched_at < CACHE_AGE:
                return self.result(game, saved["metadata"], "cache", fetched_at)
            if saved.get("retryAfter", now) > now:
                return self.result(game)
            source = {**key, "provider": "Wikidata", "sourceUrl": ENTITY_PAGE + wikidata_id}
            try:
                metadata = fetch_entity(wikidata_id, self.user_agent)
            except (HTTPException, OSError, ValueError, KeyError, TypeError, AttributeError):
                self.cache.replace_one({"_id": key["_id"]}, {
                    **saved, **source, "retryAfter": now + RETRY_DELAY,
                }, upsert=True)
                return self.result(game)
            fetched_at = datetime.now(timezone.utc)
            self.cache.replace_one({"_id": key["_id"]}, {
                **source, "fetchedAt": fetched_at, "metadata": metadata,
            }, upsert=True)
            return self.result(game, metadata, "wikidata", fetched_at)

    @staticmethod
    def result(game, metadata=None, status="local", fetched_at=None):
        metadata = metadata or {}
        fields = [name for name in FIELD_NAMES if metadata.get(name)]
        return Enrichment(
            status=status if fields else "local",
            wikidataId=game.wikidataId,
            sourceUrl=ENTITY_PAGE + game.wikidataId if game.wikidataId else None,
            fetchedAt=fetched_at,
            label=metadata.get("label") or game.title,
            description=metadata.get("description") or game.description,
            officialWebsite=metadata.get("officialWebsite") or game.officialWebsite,
            wikidataFields=fields,
        )

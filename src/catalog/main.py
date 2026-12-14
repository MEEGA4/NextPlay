import json
import os
import re
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, HttpUrl
from pymongo import MongoClient
from pymongo.errors import PyMongoError
from wikidata import Enrichment, Wikidata


class Artwork(BaseModel):
    url: HttpUrl
    sourceUrl: HttpUrl


class Game(BaseModel):
    id: UUID
    title: str
    year: int
    genre: str
    platforms: list[str]
    description: str
    artwork: Artwork
    wikidataId: str | None = Field(default=None, pattern=r"^Q[1-9][0-9]*$")
    officialWebsite: HttpUrl | None = None


class GamePage(BaseModel):
    items: list[Game]
    page: int
    pageSize: int
    total: int


class GameLookup(BaseModel):
    ids: list[UUID] = Field(max_length=100)


class ApiError(BaseModel):
    code: str
    message: str


def problem(status, code, message):
    return JSONResponse(status_code=status, content={"code": code, "message": message})


def validate_catalogue(rows):
    validated = {}
    for row in rows:
        seed = row.copy()
        game_id = str(uuid5(NAMESPACE_URL, f'https://nextplay.local/games/{seed.pop("slug")}'))
        if game_id in validated:
            raise ValueError(f"Duplicate catalogue slug: {row['slug']}")
        steam_app_id = seed.pop("steamAppId", None)
        if steam_app_id is not None:
            seed["artwork"] = {
                "url": f"https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/{steam_app_id}/library_hero.jpg",
                "sourceUrl": f"https://store.steampowered.com/app/{steam_app_id}/",
            }
        game = Game(id=game_id, **seed)
        if not game.platforms or len(set(game.platforms)) != len(game.platforms):
            raise ValueError(f"Expected distinct platforms for {game.title}")
        validated[game_id] = game
    return validated


@asynccontextmanager
async def lifespan(app: FastAPI):
    with MongoClient(os.getenv("MONGO_URL", "mongodb://127.0.0.1:27017"),
                     serverSelectionTimeoutMS=2500, timeoutMS=3500, tz_aware=True) as client:
        client.admin.command("ping")
        games = client["nextplay_catalog"]["games"]
        games.create_index([("title", 1), ("_id", 1)])
        imported_at = datetime.now(timezone.utc)
        rows = json.loads(Path(__file__).with_name("games.json").read_text(encoding="utf-8"))
        for game_id, game in validate_catalogue(rows).items():
            games.update_one({"_id": game_id}, {
                "$set": game.model_dump(mode="json", exclude={"id"}),
                "$setOnInsert": {"createdAt": imported_at},
            }, upsert=True)
        games.update_many({"createdAt": {"$exists": False}}, {"$set": {"createdAt": imported_at}})
        app.state.client = client
        app.state.games = games
        app.state.wikidata = Wikidata(client["nextplay_catalog"]["source_cache"])
        yield


app = FastAPI(title="NextPlay Catalogue API", version="1.0.0", lifespan=lifespan,
              responses={422: {"model": ApiError}, 503: {"model": ApiError}})


@app.exception_handler(RequestValidationError)
async def invalid_request(_request, _error):
    return problem(422, "invalid_input", "Check the game ID or search parameters.")


@app.exception_handler(PyMongoError)
async def database_unavailable(_request, _error):
    return problem(503, "catalog_unavailable", "The catalogue database is unavailable. Try again shortly.")


def game_from_document(document):
    return Game(id=document["_id"], **document)


@app.get("/health")
def health(request: Request):
    request.app.state.client.admin.command("ping")
    return {"status": "ok"}


@app.get("/v1/games", response_model=GamePage)
def list_games(request: Request, q: str = Query(default="", max_length=80),
               page: int = Query(default=1, ge=1, le=10000),
               pageSize: int = Query(default=12, ge=1, le=24),
               genre: str = Query(default="", max_length=60)):
    query = {}
    if q.strip():
        words = q.strip().replace("\u2019", "'").split("'")
        pattern = "['\u2019]".join(re.escape(word) for word in words)
        search = {"$regex": pattern, "$options": "i"}
        query = {"$or": [{"title": search}, {"platforms": search}]}
    if genre.strip():
        query["genre"] = genre.strip()
    games = request.app.state.games
    rows = games.find(query).sort([("title", 1), ("_id", 1)]).skip((page - 1) * pageSize).limit(pageSize)
    return {"items": [game_from_document(row) for row in rows], "page": page,
            "pageSize": pageSize, "total": games.count_documents(query)}


@app.get("/v1/games/genres", response_model=list[str])
def list_genres(request: Request):
    return sorted(request.app.state.games.distinct("genre"), key=str.casefold)


@app.get("/v1/games/platforms", response_model=list[str])
def list_platforms(request: Request):
    return sorted(request.app.state.games.distinct("platforms"), key=str.casefold)


@app.post("/v1/games/lookup", response_model=list[Game])
def lookup_games(request: Request, lookup: GameLookup):
    rows = request.app.state.games.find({"_id": {"$in": [str(game_id) for game_id in lookup.ids]}})
    return [game_from_document(row) for row in rows]


@app.get("/v1/games/{game_id}", response_model=Game, responses={404: {"model": ApiError}})
def get_game(request: Request, game_id: UUID):
    row = request.app.state.games.find_one({"_id": str(game_id)})
    if row is None:
        return problem(404, "game_not_found", "This game is not in the catalogue.")
    return game_from_document(row)


@app.get("/v1/games/{game_id}/wikidata", response_model=Enrichment, responses={404: {"model": ApiError}})
def game_wikidata(request: Request, game_id: UUID):
    row = request.app.state.games.find_one({"_id": str(game_id)})
    if row is None:
        return problem(404, "game_not_found", "This game is not in the catalogue.")
    return request.app.state.wikidata.enrich(game_from_document(row))

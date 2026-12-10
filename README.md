# NextPlay

NextPlay is a project for keeping a private video game backlog on PC and consoles. This revision includes the public game catalogue and the API for accounts and private lists.

## Run the catalogue

Use Python 3.12 or 3.13 and MongoDB 8. Start MongoDB on 127.0.0.1:27017. To use a different local instance, set the MONGO_URL environment variable before launching the catalogue.

From the repository root, run these commands in an active Python virtual environment:

```sh
python -m pip install -r src/catalog/requirements.txt
python -m uvicorn main:app --app-dir src/catalog --host 127.0.0.1 --port 8001
```

Open the [interactive API docs](http://127.0.0.1:8001/docs/) or [search for Portal 2](http://127.0.0.1:8001/v1/games?q=Portal%202). The service seeds 30 games from local JSON. It supports title and platform search, genre filters, and individual game details.

The Wikidata endpoint enriches game details where metadata is available. Set WIKIDATA_ENABLED to 0 to use local metadata without fetching from Wikidata.

## Run the private backlog service

Start the catalogue first and keep MongoDB running. The backlog service uses Node.js 24 and its own MongoDB database. From the repository root:

```sh
cd src
npm ci --ignore-scripts
npm run backlog
```

The service listens on port 8002. It calls the catalogue at http://127.0.0.1:8001 to check game IDs and supported platforms. Set CATALOG_URL or MONGO_URL if your services use different addresses.

To try the API, create an account with POST /v1/users, then send the same credentials to POST /v1/auth/token. Use the returned bearer token for /v1/backlogs and its item endpoints. Each account can read and modify only its own lists. If JWT_SECRET is unset, the service creates a signing key at startup, so a service restart requires signing in again.

# NextPlay

NextPlay is a web app for organizing private video game backlogs on PC and consoles. Browse the catalogue, choose a platform, and keep track of each game's progress, rating, and notes. You can filter a list, resume a game, or export the whole list as CSV.

## Start with Docker Compose

With Docker running, execute this from the repository root:

```sh
docker compose up --build --wait
```

Open [NextPlay](http://127.0.0.1:8080) or [Swagger UI](http://127.0.0.1:8080/docs/). The first startup downloads the runtime images. Run docker compose down to stop the stack. The named volumes store the databases.

To enable the local recommendation model, start with docker compose --profile smart up --build --wait. The model downloads on first use. The catalogue can suggest a game while the model is unavailable.

## Run without Docker

Install Node.js 24 and Python 3.12 or 3.13. Start MongoDB 8 on 127.0.0.1:27017, or set MONGO_URL in the catalogue and backlog terminals. The services use separate databases.

In an active Python virtual environment, run the catalogue from the repository root:

```sh
python -m pip install -r src/catalog/requirements.txt
python -m uvicorn main:app --app-dir src/catalog --host 127.0.0.1 --port 8001
```

Install the Node.js dependencies and build the web client:

```sh
cd src
npm ci --ignore-scripts
npm run build
```

From src, run npm run backlog and npm run gateway in separate terminals. The default ports are 8002 and 8080. Open the same application and Swagger URLs as above. In PowerShell, use npm.cmd if the npm script alias is blocked.

The gateway uses CATALOG_URL and BACKLOG_URL to reach the services. The backlog service uses JWT_SECRET for signing tokens. Set a random secret of at least 32 bytes to keep sessions valid across restarts. Set WIKIDATA_ENABLED to 0 to demonstrate the local catalogue fallback. For a separate local model endpoint, set SMART_API_BASE_URL to its OpenAI-compatible /v1 URL.

## Try the API

The [OpenAPI document](http://127.0.0.1:8080/openapi.json) describes the routes under /api/v1. Search for a game with GET /games?q=Portal%202. Register with POST /users, sign in with POST /auth/token, and use the returned bearer token for the backlog endpoints. The backlog service checks both the token and the list owner.

With the stack running, execute npm test from src. The tests create sample accounts and lists, so use a separate test database. Set NEXTPLAY_URL if you changed the gateway address.

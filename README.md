# NextPlay

NextPlay is a web app for organizing private video game backlogs on PC and consoles. Browse the catalogue, choose a platform, and keep track of each game's progress, rating, and notes. You can filter a list, resume a game, or export the whole list as CSV.

The [five-slide presentation](presentation/NextPlay_Alejandro_Martinez_Final.pptx) describes the project, architecture, trade-offs and demo. The React PWA talks to a single Fastify gateway. FastAPI serves the catalogue, and Express manages accounts and private backlogs. The two services store data in separate MongoDB databases.

## Start with Docker Compose

With Docker Engine or Docker Desktop and the Compose plugin running, execute this from the repository root:

```sh
docker compose up --build --wait
```

Open [NextPlay](http://127.0.0.1:8080) or [Swagger UI](http://127.0.0.1:8080/docs/). The first startup downloads the runtime images. Run docker compose down to stop the stack. The named volumes store the databases.

To enable the local recommendation model, start with docker compose --profile smart up --build --wait. The model downloads on first use. The catalogue can suggest a game while the model is unavailable.

## Run without Docker

Install Node.js 24 and Python 3.12 or 3.13. Start MongoDB 8 on 127.0.0.1:27017, or set MONGO_URL in the catalogue and backlog terminals. The services use separate databases.

From the repository root, create a Python virtual environment with `python -m venv .venv`. Activate it with `source .venv/bin/activate` in Bash or `& .\.venv\Scripts\Activate.ps1` in PowerShell, then run the catalogue:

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

From `src`, run `npm run backlog` and `npm run gateway` in separate terminals. Start the catalogue before these two services. The default ports are 8002 and 8080. Open [NextPlay](http://127.0.0.1:8080) or [Swagger UI](http://127.0.0.1:8080/docs/). In PowerShell, use `npm.cmd` if the npm script alias is blocked.

## Configuration and data sources

For Compose, set overrides in the shell or in an untracked `.env` file at the repository root. For a native run, set each variable in the terminal that starts the corresponding service.

| Variable | Service | Purpose |
| --- | --- | --- |
| `MONGO_URL` | Catalogue and backlog, native runs | Defaults to `mongodb://127.0.0.1:27017`. The services use `nextplay_catalog` and `nextplay_backlog` respectively. Compose configures both connections. |
| `CATALOG_URL`, `BACKLOG_URL` | Node.js services, native runs | Override the catalogue and backlog addresses when they differ from ports 8001 and 8002. Compose resolves them by service name. |
| `JWT_SECRET` | Backlog | Set a random value of at least 32 bytes to keep tokens valid across service restarts. Without this setting, the service creates a new signing key at startup. |
| `WIKIDATA_ENABLED`, `WIKIDATA_USER_AGENT` | Catalogue | Wikidata enrichment is enabled by default. Set `WIKIDATA_ENABLED=0` to use local metadata, or configure the User-Agent of requests to Wikidata. |
| `SMART_API_BASE_URL`, `SMART_API_MODEL`, `SMART_API_KEY` | Gateway | Configure an OpenAI-compatible endpoint ending in `/v1`, its model name and an optional bearer token. Compose's `smart` profile runs Qwen locally. |
| `NEXTPLAY_PORT` | Compose | Change the published loopback port from 8080. Open the app and Swagger UI on the new port. |

The initial catalogue ships with the source in [games.json](src/catalog/games.json). Artwork loads from Steam, Remedy and Nintendo. The game details show attribution links and the app can browse the local catalogue when external services are unavailable.

## Try the app

1. Open **Sign in**, choose **Create an account**, and sign in with the new account.
2. In **Catalogue**, select **Puzzle** as the genre and search for **Portal 2**. Open the game, create or choose a backlog, select **Nintendo Switch**, and add it.
3. In **My backlogs**, edit Portal 2. Set it to **Playing**, give it **4 / 5**, and write a note. Save, reload, and select **Open progress** under **Resume playing** to reopen the editor.
4. Return to **Catalogue** and set **Genre** back to **All genres** before searching for **Tunic**. Add it on Nintendo Switch and leave it **Planned**. In the backlog, **What to play next** can suggest Tunic, and **Export CSV** downloads the full list.
5. In another browser profile, sign in with a second account and open the first account's backlog URL. The app reports that the list is unavailable.

An online visit saves a public catalogue copy. To check offline browsing, open NextPlay online first, then switch the browser's network setting to **Offline** and search for a game. On reconnect, the current search and the saved catalogue update automatically. If the catalogue or gateway is temporarily unavailable while the browser is online, NextPlay can show saved results and offer **Retry**. Private lists and edits require a live connection.

## Progress and recommendations

The editor marks unsaved changes while you browse other games in the same tab. Use **Discard changes** to restore the saved status, platform, rating and notes. Signing out with edits pending asks for confirmation.

In **What to play**, choose a platform from the current catalogue. The gateway reads the platform list from [the catalogue API](http://127.0.0.1:8080/api/v1/games/platforms). A saved catalogue also supplies the platform choices offline. Generating a recommendation requires a connection to the gateway.

## Try the API

The [OpenAPI document](http://127.0.0.1:8080/openapi.json) describes the routes under /api/v1. Search for a game with GET /games?q=Portal%202. Register with POST /users, sign in with POST /auth/token, and use the returned bearer token for the backlog endpoints. The backlog service checks both the token and the list owner.

Check that [the gateway is healthy](http://127.0.0.1:8080/health), then run `npm test` from `src` with the stack running. The tests check the live API against OpenAPI, exercise account and list ownership, and cover dependency failures and offline requests. The integration tests create sample accounts and lists. Use a separate test database and set `NEXTPLAY_URL` if you changed the gateway address.

Run `npm run test:client` from `src` to check the client API wrapper and service worker without starting the services. To check the Wikidata cache and local fallback separately, run this from the repository root in the Python virtual environment:

```sh
python -m unittest discover -s src/catalog
```

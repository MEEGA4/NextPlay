# NextPlay

NextPlay helps PC and console players remember what to play next and where they left off. Search 30 games by title or platform, build private lists, track progress, rate games from 1 to 5 and save notes.

[Five-slide presentation](presentation/NextPlay_Alejandro_Martinez_Final.pptx) · [Demo](#try-the-app) · [API walkthrough](#try-the-api) · [Tests](#run-the-tests) · [Source guide](src/README.md)

## Start with Docker Compose

Use Docker Desktop or Docker Engine with Docker Compose v2 or newer. From a fresh checkout, run the following command at the repository root.

```sh
docker compose up --build --wait
```

Open [NextPlay](http://127.0.0.1:8080), [Swagger UI](http://127.0.0.1:8080/docs/) or the [health check](http://127.0.0.1:8080/health). The first build downloads the images and dependencies. You can run the demo without an API key. Only the gateway is published on the host. Run `docker compose down` to stop the stack and keep both databases in named volumes.

For local AI recommendations, start the optional model with the same application.

```sh
docker compose --profile smart up --build --wait
docker compose --profile smart logs -f llm
```

The model downloads into a separate volume on first use. The gateway can answer from the catalogue while Qwen loads. Press Ctrl+C to stop following the logs. Use `docker compose --profile smart down` to stop all services, including the model.

## Run without Docker

Install Node.js 24 and Python 3.12 or 3.13. Start MongoDB 8 on `127.0.0.1:27017`, or set `MONGO_URL` in the catalogue and backlog terminals. The services use separate databases.

**Terminal 1 · Catalogue.** From the repository root, create a Python virtual environment with `python -m venv .venv`. Activate it with `source .venv/bin/activate` in Bash or `& .\.venv\Scripts\Activate.ps1` in PowerShell. Install the [Python dependencies](src/catalog/requirements.txt) and run FastAPI.

```sh
python -m pip install -r src/catalog/requirements.txt
python -m uvicorn main:app --app-dir src/catalog --host 127.0.0.1 --port 8001
```

**Terminal 2 · Accounts and backlogs.** From the repository root, install the [Node.js dependencies](src/package.json), build the React client and start Express.

```sh
cd src
npm ci --ignore-scripts
npm run build
npm run backlog
```

**Terminal 3 · Gateway and website.** Once both services are listening, start Fastify from a new terminal at the repository root.

```sh
cd src
npm run gateway
```

Open [NextPlay](http://127.0.0.1:8080) or [Swagger UI](http://127.0.0.1:8080/docs/). The gateway serves the compiled client. Use Ctrl+C in each service terminal to stop it. In PowerShell, use `npm.cmd` if the npm script alias is blocked.

### Optional native model

Download [llama.cpp](https://github.com/ggml-org/llama.cpp/releases) and the [Qwen2.5 0.5B Instruct GGUF model](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF). Run this in another terminal, substituting the path to the Q4_K_M file.

```sh
llama-server -m path/to/qwen2.5-0.5b-instruct-q4_k_m.gguf --alias nextplay-local --host 127.0.0.1 --port 8090 --ctx-size 4096
```

Before starting the gateway in terminal 3, set `SMART_API_BASE_URL` there with `export SMART_API_BASE_URL=http://127.0.0.1:8090/v1` in Bash or `$env:SMART_API_BASE_URL = 'http://127.0.0.1:8090/v1'` in PowerShell.

## Configuration and data sources

For Compose, set overrides in the shell or in an untracked `.env` file at the repository root. For a native run, set each variable in the terminal that starts the corresponding service.

| Variable | Service | Purpose |
| --- | --- | --- |
| `MONGO_URL` | Catalogue and backlog, native runs | Defaults to `mongodb://127.0.0.1:27017`. The services use `nextplay_catalog` and `nextplay_backlog` respectively. Compose configures both connections. |
| `CATALOG_URL`, `BACKLOG_URL` | Node.js services, native runs | Override the catalogue and backlog addresses when they differ from ports 8001 and 8002. Compose resolves them by service name. |
| `HOST`, `PORT` | Node.js services, native runs | Both bind to `127.0.0.1` by default, on port 8002 for Express and 8080 for Fastify. Set ports separately in each terminal. |
| `TRUST_PROXY` | Gateway, native runs | Only set to `loopback` when a trusted local reverse proxy supplies forwarding headers. Disabled by default. |
| `JWT_SECRET` | Backlog | Use a random value of at least 32 bytes to keep one-hour tokens valid across service restarts. Without this setting, the service creates a new key at startup. |
| `WIKIDATA_ENABLED`, `WIKIDATA_USER_AGENT` | Catalogue | Wikidata enrichment is enabled by default. Set `WIKIDATA_ENABLED=0` to use local metadata, or configure the User-Agent of requests to Wikidata. |
| `SMART_API_BASE_URL`, `SMART_API_MODEL`, `SMART_API_KEY` | Gateway | Configure an OpenAI-compatible endpoint ending in `/v1`, its model name and an optional bearer token. Compose's `smart` profile runs Qwen locally. |
| `NEXTPLAY_PORT` | Compose | Change the published loopback port from 8080. Open the app and Swagger UI on the new port. |
| `NEXTPLAY_URL` | Integration tests | Gateway origin without a trailing slash. Defaults to `http://127.0.0.1:8080`. |

The [local catalogue](src/catalog/games.json) assigns each game a stable ID from its slug. Artwork loads from Steam, Remedy and Nintendo. Game details link to the source. Titles, platforms and descriptions remain available if images fail to load.

Open [Portal 2 metadata](http://127.0.0.1:8080/api/v1/games/adc2f356-d488-51cb-86f1-4545f11bfc41/wikidata) twice. FastAPI requests [Q279446](https://www.wikidata.org/wiki/Q279446) using the public game ID. A successful lookup returns `status: wikidata` and subsequent reads use `cache` for 24 hours. `wikidataFields` identifies the enriched fields. If the request fails, `local` uses the bundled data and a new attempt can be made after five minutes.

## Try the app

1. Open **Sign in**, choose **Create an account**, and sign in with the new account.
2. In **Catalogue**, select **Puzzle** as the genre and search for **Portal 2**. Open the game, create or choose a backlog, select **Nintendo Switch**, and add it.
3. In **My backlogs**, edit Portal 2. Set it to **Playing**, give it **4 / 5**, and write a note. Save, reload, and select **Open progress** under **Resume playing** to reopen the editor.
4. Return to **Catalogue** and set **Genre** back to **All genres** before searching for **Tunic**. Add it on Nintendo Switch and leave it **Planned**. In the backlog, **What to play next** should suggest Tunic. Filter by **Playing**. The counters and average still cover the whole list, and **Export CSV** downloads both games.
5. In another browser profile, sign in with a second account and open the first account's backlog URL. The app reports that the list is unavailable.

In a compatible browser, use the address bar or **Install NextPlay** when offered. Allow the first online visit to save the public catalogue, then switch the browser's network setting to **Offline**, reload and search for a game. The search and catalogue refresh when you reconnect. During a temporary outage, the app can show saved results and offer **Retry**. Private requests bypass the service worker cache. Sign-in, edits and new recommendations need a live connection.

## Progress and recommendations

The editor keeps unsaved changes in memory while you browse in the same tab. If your session expires, sign in again as the same user and return to the editor. **Discard changes** restores the saved fields. Signing out with edits pending asks for confirmation. Save before reloading or closing the tab.

- **What to play next** in a private backlog picks the first planned game that matches its platform and genre filters.
- **What to play** in the main menu uses the public catalogue. Select **Nintendo Switch**, **Puzzle** and **Something relaxed**. The gateway filters the candidates before asking the model to pick one. **AI recommendation** means the model returned a valid choice. **Catalogue suggestion** means the gateway used its own ranking. The model receives public game details and the selected preferences. It never needs a private list, notes or login token.

## Try the API

The gateway publishes [OpenAPI 3.1](http://127.0.0.1:8080/openapi.json) under the base path `/api/v1`. Try the [Portal 2 search](http://127.0.0.1:8080/api/v1/games?q=Portal%202&genre=Puzzle). Then open [Swagger UI](http://127.0.0.1:8080/docs/) and use **Try it out** and **Execute** for each operation.

| Step | Operation | Input and expected result |
| --- | --- | --- |
| 1 | `POST /users` | Edit the example with a unique email and a throwaway password of 8 to 128 characters. Expect `201`. |
| 2 | `POST /auth/token` | Send the same JSON. Copy the `accessToken` value without quotes. Click **Authorize**, paste the token without the `Bearer` prefix, confirm and close the dialog. |
| 3 | `POST /backlogs` | Use `{"name":"Playing next"}`. Copy the returned `id` into `backlogId` for the next steps. |
| 4 | `POST /backlogs/{backlogId}/items` | Use the prefilled Portal 2 example with platform `Nintendo Switch`. Copy `gameId` from the response. Adding it twice returns `409`. |
| 5 | `PATCH /backlogs/{backlogId}/items/{gameId}` | Fill both path IDs and execute the example. It saves `playing`, a rating of 4 and a note. |
| 6 | `GET /backlogs/{backlogId}/view` | Check `overview.resume.title` for Portal 2 and `overview.averageRating` for 4. |

An unauthenticated request to a private list returns `401`. Signing in as another user and requesting the same list returns `404`. A platform outside the game's supported list returns `422`.

## Run the tests

Use an isolated test database because the integration suite creates sample accounts and lists. Check [gateway health](http://127.0.0.1:8080/health) and set `NEXTPLAY_URL` if you changed the gateway address. For a Compose stack, install Node.js 24 on the host and run these commands from the repository root.

```sh
cd src
npm ci --ignore-scripts
npm test
```

For a native run with dependencies already installed, just run `npm test` from `src`. To test the API wrapper and service worker without running any services, use `npm run test:client` in the same directory. To check catalogue seeding, Wikidata caching and local fallback, run the following command at the repository root in the Python environment from terminal 1.

```sh
python -m unittest discover -s src/catalog
```

[GitHub Actions](https://github.com/MEEGA4/NextPlay/actions/workflows/checks.yml) builds the images, starts Compose on Linux and runs the Python and Node.js suites. Automatic runs use local metadata. A manual **Run workflow** also starts the `smart` profile and checks that a real model response matches the requested genre and platform.

## Architecture and deployment

| Component | Responsibility |
| --- | --- |
| [React PWA](src/client) | Fetches data from a single gateway, keeps the session in the current tab and caches public content for offline browsing. |
| [Fastify gateway](src/gateway) | Serves the built client and [REST contract](src/contract.mjs), combines an authorized backlog with catalogue data and exports CSV. If a game lookup fails, the view uses the saved snapshot and sets `stale`. |
| [FastAPI catalogue](src/catalog) | Seeds MongoDB, searches games, looks up multiple IDs in one call and caches Wikidata metadata. |
| [Express accounts and backlogs](src/backlog) | Stores salted scrypt password hashes, verifies JWTs and checks the owner on each list operation. An atomic update limits a list to 100 distinct games. |

The [Compose configuration](compose.yaml) targets local evaluation. For a Linux VM, place Nginx with HTTPS in front of `127.0.0.1:8080`. Keep the service ports and both MongoDB instances private, supply a persistent `JWT_SECRET` outside Git, monitor `/health`, and back up the databases daily with regular restore tests. The hosted deployment is a proposed next step.

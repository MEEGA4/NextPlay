# Running NextPlay from source

These commands start in `src/`. For a containerized run, go up one directory and follow the [Docker Compose instructions](../README.md#start-with-docker-compose).

## Local setup

Install Node.js 24 with npm, Python 3.12 or 3.13, and MongoDB 8. Start MongoDB on `127.0.0.1:27017`. For another address, set `MONGO_URL` in the catalogue and backlog terminals. Each service uses its own database.

Create and activate a Python virtual environment with `python -m venv .venv`, then `source .venv/bin/activate` in Bash or `& .\.venv\Scripts\Activate.ps1` in PowerShell. Install the [Python packages](catalog/requirements.txt) and [Node dependencies](package.json), then build the web client.

```sh
python -m pip install -r catalog/requirements.txt
npm ci --ignore-scripts
npm run build
```

Keep the following processes running in separate terminals. Start them in order and use the active Python environment for the first command.

| Process | Command from this directory | Role |
| --- | --- | --- |
| [FastAPI](catalog/main.py) | `python -m uvicorn main:app --app-dir catalog --host 127.0.0.1 --port 8001` | Seeds and searches the public catalogue. |
| [Express](backlog/server.mjs) | `npm run backlog` | Handles credentials, ownership checks and progress on port 8002. |
| [Fastify](gateway/server.mjs) | `npm run gateway` | Serves the [React app](client/app.jsx) and [OpenAPI contract](contract.mjs) on port 8080. |

Open [the app](http://127.0.0.1:8080) and check [service health](http://127.0.0.1:8080/health). Rebuild the client after editing its source. Stop each process with Ctrl+C.

## Follow a request

From [Swagger UI](http://127.0.0.1:8080/docs/), try [a search for Portal 2](http://127.0.0.1:8080/api/v1/games?q=Portal%202) or follow the [authenticated walkthrough](../README.md#try-the-api). For `GET /api/v1/backlogs/{backlogId}/view`, the gateway asks Express for the owner's list before looking up games in FastAPI. When that lookup fails, saved snapshots keep the list readable.

The local demo needs no external credentials. [Wikidata](catalog/wikidata.py) enriches public records when available. Set `WIKIDATA_ENABLED=0` for local data only. [Recommendations](gateway/smart.mjs) can use a [local model](../README.md#optional-native-model). See [configuration](../README.md#configuration-and-data-sources) for service URLs, JWT signing and model options.

## Checks

- `npm test` exercises the running system and creates test accounts and lists. Use a separate database for testing.
- `npm run test:client` checks the API wrapper and service worker without a running stack.
- `python -m unittest discover -s catalog` tests catalogue validation and metadata caching in the virtual environment.

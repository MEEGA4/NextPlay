# NextPlay

NextPlay is a project for keeping a private video game backlog on PC and consoles. This revision provides the public game catalogue.

## Run the catalogue

Use Python 3.12 or 3.13 and MongoDB 8. Start MongoDB on 127.0.0.1:27017. To use a different local instance, set the MONGO_URL environment variable before launching the catalogue.

From the repository root, run these commands in an active Python virtual environment:

```sh
python -m pip install -r src/catalog/requirements.txt
python -m uvicorn main:app --app-dir src/catalog --host 127.0.0.1 --port 8001
```

Open the [interactive API docs](http://127.0.0.1:8001/docs/) or [search for Portal 2](http://127.0.0.1:8001/v1/games?q=Portal%202). The service seeds 30 games from local JSON. It supports title and platform search, genre filters, and individual game details.

The Wikidata endpoint enriches game details where metadata is available. Set WIKIDATA_ENABLED to 0 to use local metadata without fetching from Wikidata.

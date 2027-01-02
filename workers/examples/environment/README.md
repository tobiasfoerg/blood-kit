# Local environment example

The [handler](src/main.blood) exercises public vars, declared secret names and
a placeholder Secrets Store binding through generated
[binding accessors](src/ext/bindings.blood). It is local-only: the example
ships no secret files or credential values, creates no credentials, and never
logs, returns or stores secret values.

From the Bloods root run `pnpm install --frozen-lockfile`. Then from
`workers/examples/environment` start Wrangler:

```sh
pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18939 --inspector-port 18940
```

In another terminal:

```sh
BASE=http://127.0.0.1:18939
```

Routes are `GET` only and return only a status and category (or a redaction
assertion result), never a secret value:

| Route | Check | Expected |
|---|---|---|
| `/vars/string` | succeeds reading the string var with `env.vars().BLOOD_FIXTURE_GREETING()` | `200 ok` |
| `/vars/json` | succeeds decoding the JSON object var with `env.vars().BLOOD_FIXTURE_CONFIG<FixtureConfig>()` | `200 ok` |
| `/vars/missing` | reads the absent var `BLOOD_FIXTURE_MISSING` | `404 missing` |
| `/vars/wrong-type` | reads the string var as JSON with `worker.Env.json` | `409 wrong_type` |
| `/vars/invalid-json` | decodes the JSON object var into the wrong shape | `422 invalid_json` |
| `/secrets/token` | reads `BLOOD_FIXTURE_TOKEN` through `env.secrets().BLOOD_FIXTURE_TOKEN<bool>()` and checks interpolation and `std.json.encode` both redact it | `404 missing` without a local value; otherwise `200 redacted` or `500 redaction_failed` |
| `/secrets/plain` | attempts a plain text read of the declared secret | `404 missing` without a value, `409 wrong_type` when present |
| `/stored` | calls `env.STORED().get(move state)` and resumes on `worker.SecretEvent` | `503 unavailable` with an empty store, `200 redacted` with the fixture |
| `/stored/wrong` | selects a JSON variable as a Secrets Store binding | `409 wrong_binding` |

Failure categories: `EnvError` maps `Missing` to `404 missing`, `WrongType` to
`409 wrong_type`, `InvalidJson` to `422 invalid_json`, `LimitExceeded` to
`413 limit_exceeded`, and `Unavailable` to `503 unavailable`. `SecretError`
maps `MissingBinding` to `404 missing_binding`, `WrongBinding` to `409
wrong_binding`, `Unavailable` to `503 unavailable`, `Invalid` to `400 invalid`,
`LimitExceeded` to `413 limit_exceeded`, and `Scope` to `409 scope`.

The Wrangler fixture uses unique `BLOOD_FIXTURE_*` names for the string var,
JSON object var and `secrets.required` name. `secrets_store_secrets` uses dummy
`store_id` and `secret_name` placeholders. The pinned Wrangler schema accepts
only `binding`, `store_id` and `secret_name` for this binding (it has no
`remote` field), and no secret values are supplied.

```sh
curl -i "$BASE/vars/string"
curl -i "$BASE/vars/json"
curl -i "$BASE/vars/missing"
curl -i "$BASE/vars/wrong-type"
curl -i "$BASE/vars/invalid-json"
curl -i "$BASE/secrets/token"
curl -i "$BASE/stored"
```

## Test redaction with public data

Stop the first server. From `workers/examples/environment`, use the public greeting
file as synthetic input for both bindings. Keep the directory free of `.env`
and `.dev.vars` files. Wrangler 4.177.0 supports a local Secrets Store.
Keep `--remote=false` and use a fresh local state path. `--value` is for
this public fixture only; command arguments are visible to other processes.

```sh
pnpm exec wrangler secrets-store secret create local-only-not-a-cloudflare-secret-store-id \
  --name BLOOD_FIXTURE_STORED --scopes workers --remote=false \
  --value "$(cat ../fetchers/public/hello.txt)" --persist-to .wrangler/fixture
BLOOD_FIXTURE_TOKEN="$(cat ../fetchers/public/hello.txt)" \
  pnpm exec wrangler dev --local --ip 127.0.0.1 --port 18939 \
  --inspector-port 18940 --persist-to .wrangler/fixture
```

Check `/secrets/token`, `/secrets/plain`, `/stored` and `/stored/wrong`.
For deterministic failures, UTF-8 size limits and trace redaction, build the
example from `workers/examples/environment` with
`blood run worker_build -- environment_demo.fetch --tracing --typed`, then run
`node tests/environment.mjs` from `workers/`.

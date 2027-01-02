# Build a Worker outside Bloods

Use Blood 0.0.30, Node 24, Git, `tar` and `wasm-ld`. Check out Bloods
at the same full commit you pin in the app. Blood resolves `router` and
`web_sys` from that commit. The builder provides `std.sys.Host`, which
Blood only allows in project code. Keep `worker_build` in the checkout
and leave it out of the app's dependencies.

For a standalone directory containing `src/main.blood`, use this
`package.blood`. Replace `REV` with the checkout's full commit ID.

```blood
Package {
    name: "smoke"
    deps: [Dep {
        name: "worker"
        source: .Git { url: "https://github.com/tobiasfoerg/bloods.git", rev: "REV", path: "workers/pkg/worker" }
        caps: []
    }]
    caps: []
    src: "src"
}
```

Copy [the smoke handler](fixtures/external.blood.in) into `src/main.blood`.
From the app directory, set `BLOODS` to the absolute checkout path and run:

```sh
blood pkg lock
blood check --frozen
node "$BLOODS/workers/tools/build-external.mjs" smoke.fetch
```

Commit `package.lock`. On a fresh machine run `blood pkg fetch` against
that lock. The helper checks the locked revision before building offline.
It stages the committed SDK, CLI, Web and router packages once each, copies
the app sources and writes a temporary workspace manifest. Only the build
outputs return to `build/`. Point Wrangler at `build/entrypoint.mjs`.
If you switch from `--web-host` to a default build, the previous
`build/web_sys/` files may remain. The default adapter does not import them.
Use a fresh output directory for packaging. For a default build, include
only `entrypoint.mjs` and `worker.wasm`. Avoid globbing previous outputs
into an upload or configuring Wrangler to include unreferenced modules.

The helper supports a standalone, capability-free package with an explicit
`src: "src"` in its manifest,
a handler namespace matching its package name, and a direct `worker`
dependency. Apps using `web_sys` or `router` directly may also declare them
at the same revision, with paths `pkg/web/web_sys` and `pkg/web/router` and empty
capability lists. Use ordinary files and directories without symlinks.
The helper reads `wrangler.json[c]`, `bindings.aliases.json[c]` and `rpc.json`
beside the manifest. Pass build flags such as `--web-host`, `--stream`,
`--tracing`, `--typed` and `--strict` after the handler. For `types`, custom
`--config` paths or additional packages, use the
[workspace CLI](pkg/worker_build/README.md).

From the Bloods root, `node workers/tests/external.mjs` exercises the current
commit through a disposable local Git repository path and cache. Once the
commit is available on GitHub, `node workers/tests/external.mjs public` uses
HTTPS with local package access disabled. Both check native tests in two
profiles and unchanged app inputs. The smoke test builds default, opts in to
WebHost and builds default again. It checks that the final Wasm and entrypoint
match the clean default byte for byte and that unrelated files survive.

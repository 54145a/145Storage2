# AGENTS.md

## Layout

- `storage.js` is the **source of truth**: hand-written JS with `//@ts-check` and JSDoc types. There is no `.ts` source for the library; `tsconfig.json` type-checks it via `checkJs`.
- `tsconfig.json` (`noEmit`) type-checks the project (`storage.js` + `vitest.config.ts` + `vitest.bench.config.ts` + `test/**/*.ts`); `scripts/tsconfig.json` (extends it) type-checks the tooling scripts with node types (`buildDocs.ts`, `bench.bench.ts`); `tsconfig.build.json` (extends it too) emits `storage.d.ts` from `storage.js` only.
- `storage.d.ts` is **generated** by `tsc` (`emitDeclarationOnly`) from `storage.js` and is **gitignored — never committed**. Don't edit it by hand; rebuild after changing `storage.js`. It is built by the `prepublishOnly` script and shipped inside the published package via the `files` whitelist in `package.json`.
- `README.md` is **generated** by `scripts/buildDocs.ts` from `README_template.md` + `example.js` + `storage.d.ts`. Edit `README_template.md`, never `README.md`.
- Tests live in `test/` (**Vitest** framework, one `*.test.ts` file per storage class; shared helpers in `test/helpers.ts`).
- `typedoc.json` builds the showcase site with **TypeDoc** from `storage.js` (JSDoc → API docs), rendering `README.md` as the front page. `buildDocs.ts` spawns it (as `pnpm site`), so `pnpm build` produces README + site in one flow.
- **The docs toolchain lives in its own workspace package**, `tools/docs/` (see `pnpm-workspace.yaml`), not in root devDependencies. Its name must stay under the **`@54145a`** scope we actually own (`@54145a/storage2-docs`) — never invent an unowned scope like `@145storage`, because a workspace package whose name resolves to a public registry package is a supply-chain hazard if the local link ever breaks. `pnpm site` passes `--fail-if-no-match` so a renamed/missing workspace package fails the build instead of silently skipping the docs site (pnpm exits 0 on an empty filter match otherwise). TypeDoc 0.28's peer range stops at `6.0.x` and **does not support the repo's TypeScript 7 (tsgo)**, so that package declares its own `typescript` and `typedoc` and resolves its own copies in `tools/docs/node_modules`. The root keeps **latest** (`typescript@^7`) for typecheck/build/test — don't downgrade the root, and don't promote the docs deps to the root.
  - Specifiers are ordinary ranges (`typedoc: ^0.28.20`, `typescript: ~6.0.3`), matching the rest of the repo; exact versions are pinned by `pnpm-lock.yaml`. TypeScript uses `~` rather than `^` here on purpose: `^6.0.3` would allow a future `6.1.x`, which falls outside TypeDoc's `6.0.x` peer range. `typedoc` uses `^` because 0.x caret already means "same minor".
  - This replaces the old `pnpm dlx` invocation: `dlx` fetched the toolchain from the network at build time with nothing in `pnpm-lock.yaml`, so CI builds weren't reproducible and could fail on a cold cache.
  - `tools/docs` is `private: true` and stays out of the published tarball (root `files` whitelist covers it). Upgrading the docs toolchain means bumping both specifiers together and re-running `pnpm build`.
- CI is a single workflow, `.github/workflows/ci.yml`, with three jobs:
  - `test-and-build` (always): `pnpm test` + `pnpm build`. This is the validation gate — enable branch protection on `main` requiring it to pass before merging.
  - `deploy-docs` (tags only, `needs: test-and-build`): builds and deploys `docs/dist` to GitHub Pages (official `configure/upload/deploy-pages` actions; Pages source must be set to "GitHub Actions" in repo settings).
  - `publish` (tags only, `needs: test-and-build`): `pnpm publish --provenance`. Tags bypass branch protection, so it depends on the gate job rather than repeating test/build.
  - Everything runs through **`pnpm/setup@v3`** (pnpm + Node in one step) with `version: ^12.0.0`, `cache: true` and `require-lockfile: true`. The pnpm version is a **range**, not a pin — pnpm keeps majors compatible, so patch/minor bumps shouldn't need a workflow edit.
  - Don't add `devEngines.packageManager` to `package.json` to express that range: pnpm then records its own platform binaries in `pnpm-lock.yaml` (~158 extra lines of `@pnpm/exe.*` entries). The `version` input on the action is the cheaper place. Also avoid top-level `packageManager` for this — Corepack requires it to be an exact `x.y.z`, so a range there breaks Corepack users.
  - Publishing uses **npm Trusted Publishing (OIDC)**: no `NPM_TOKEN`, no `.npmrc`. The `id-token: write` permission is what mints the token. npmjs.com binds the trust to this repo + the workflow **filename**, so the publish step must stay in `ci.yml` — renaming the file breaks releases. `repository.url` in `package.json` must also keep matching the GitHub repo exactly.
  - A single workflow means one setup, but the three jobs still get separate runners. The gate job is what makes tag releases safe; don't fold `publish` into `test-and-build` without keeping that dependency.
- No lint or formatter is configured.

## Commands

```sh
pnpm install     # installs devDeps (frozen-lockfile in CI)
pnpm test        # vitest run (see vitest.config.ts)
pnpm test:watch  # vitest (watch mode)
pnpm bench       # vitest bench --run (proxy hot-path micro-benchmark; scripts/bench.bench.ts via vitest.bench.config.ts, which keeps /tmp/bench.db separate from test.db and passes --trace-deopt to the fork — NODE_OPTIONS won't accept it)
pnpm build       # tsc && tsc -p scripts/tsconfig.json && tsc -p tsconfig.build.json && node scripts/buildDocs.ts   (typechecks project + scripts, emits storage.d.ts, regenerates README + showcase site)
pnpm site        # TypeDoc build → docs/dist (site only; runs tools/docs' typedoc via `pnpm --filter`, i.e. the workspace's TS 6)
```

- Don't name a script `docs` — it collides with pnpm's built-in `docs` subcommand; `site` is used instead.

- Use **pnpm** (npm scripts work too, but pnpm is the repo's package manager). `pnpm-lock.yaml` is **committed** (`.gitignore` has `*lock*` + `!pnpm-lock.yaml`); CI uses `--frozen-lockfile`. Re-run `pnpm install` after changing any `package.json` — including `tools/docs/package.json`, which is a separate importer in the lockfile (`importers: { "": …, "tools/docs": … }`).
- Tests run under **Vitest** (`vitest.config.ts`). `localStorage` needs Node's `--experimental-webstorage` flag, which only affects the worker processes: the config passes it (plus `--localstorage-file=test.db`) to the forks via `execArgv`. `pool: "forks"` + `isolate: false` + `fileParallelism: false` keep every test file in ONE process running sequentially — `localStorage` is process-global state and all files share the same `test.db` backing file, so parallel forks would corrupt it.
- `test/helpers.ts` provides `waitForFlush(assertion, timeoutMs?)`: it polls an assertion until the debounced flush lands (deadline 2s). **Never use a fixed `setTimeout(150)` wait** — it's a race: under event-loop congestion the 100ms debounce callback can fire later than the wait (verified: a 200ms synchronous block delays the flush past a 150ms wait). Polling turns "eventual consistency" into a deterministic assertion.
- Reads through the same instance's cache are synchronous (no wait needed); only assertions on the raw backing store, or reads through a NEW instance (which go through the adapter), need `waitForFlush`. For `FlatUnstorage` also wait for the schema document (`__145Storage__flatSchema__`) before constructing a fresh instance — it is debounced separately from leaf writes.
- `test.db` is the Node experimental localStorage backing file; it's created/overwritten by the test run and gitignored. Delete it before a clean run.
- Typecheck/build use plain `tsc` (root devDependency `typescript` — v7 is the native/tsgo compiler). `tsc` must exit 0 for the project AND `tsc -p scripts/tsconfig.json` for the scripts — a stray type error in any source file breaks `pnpm build` before `tsc -p tsconfig.build.json` emits.

## Conventions / gotchas

- `storage.js` is dependency-free: `FlatUnstorage` accepts an unstorage `Storage` instance (type-only import in JSDoc). Users create their own storage; `unstorage` is a devDependency only.
- Only the `JSONDebounceStorage` paths are debounced (`updateDelayMs`, default 100ms): whole-blob storages (`WebStorageItemStorage`) and `DEBOUNCE_ARRAY` keys. `FlatJSONStorage` writes `PRIMITIVE`/`FLAT_LINK` leaves to the adapter **synchronously** — `flat.data.count = 1` is in the backing store before the statement returns, and only the array key waits. Tests assert both sides of this asymmetry explicitly (see "persists flat leaves immediately" in `test/flatWebStorage.test.ts`).
- `FlatJSONStorage.load(key?)` is synchronous when the key is cached, returns a Promise otherwise — tests assert this explicitly.
- Template-tag get API: `flat.get\`key\`` (async) — the README and tests lean on this.
- `FlatUnstorage` is **always async** (unstorage's `getItem`/`setItem` are Promise-based): sync reads after a cache miss throw `Key not loaded ... 'await load()'`. Must `await load()` or use `flat.get\`...\``.
- unstorage serialization quirks to respect when testing `FlatUnstorage`:
  - Primitive strings round-trip via `String()` + `destr`, so literals like `"{}"`, `"[]"`, `"0"`, `"true"`/`"false"`, `"null"` come back as other types — don't store those exact strings.
  - `normalizeKey` rewrites `/` `\` `?` and strips leading/trailing `:` in keys; `a/b` collides with `a:b`.
  - The schema markers are safe: the whole schema lives in one JSON document under `__145Storage__flatSchema__`, and `getSchemaNodeValueType` also accepts object/array markers.
- Symbol properties are unsupported by **both** proxies (`createFullDeepProxy` and `createLightDeepProxy`): a user Symbol gets a `console.assert` notice and never reaches the handler, so it is never persisted. Built-in Symbols pass through.
- **Everything stored is a deep copy.** `DebounceStorage` clones its initial value unconditionally (`deepCopyJSONValue`); `JSONDebounceStorage` copies what is assigned (`wrapStoredValue` → `copyStoredValue`) and only ever eager-wraps its *own* copies, so the caller's object graph is never adopted, mutated or aliased. Mutating an assigned object afterwards (at any depth) does not affect the store and is not persisted — write through `storage.data`.
- The copy is memoized per handler by **source reference** (`storedCopyCache`), so the same reference assigned to two keys keeps one stored value (`data.a === data.b`), and re-assigning it refreshes the copy in place (`refreshStoredCopy`) instead of returning stale contents. A proxy is not a plain source: one this handler owns is returned as-is; a foreign one (`deepProxyOwners` records both full and light proxies) is snapshotted afresh, so importing another store's value never aliases this store's keys.
- Negative-assertion tests (nothing was persisted) must use `vi.useFakeTimers()` + `vi.advanceTimersByTime(...)` installed **before** the write — never a wall-clock `setTimeout` sleep (a stalled event loop can let a still-scheduled flush fire after the assertion).
- License is LGPL-3.0-or-later; headers on `storage.js` say `@license LGPL-3.0-or-later`.

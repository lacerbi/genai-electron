# genai-electron Implementation Progress

> **Current Status**: v0.26.0 release candidate — Diffusion stuck-job watchdog and wrapper
> access control (2026-08-22)

---

## Unreleased: Working Installs on Linux and macOS (2026-12-28)

- **llama-server did not start after it was installed from a Unix release.** Copying the extracted
  files turned the relative links between the libraries into absolute links to the temporary
  directory, which is deleted right afterwards. The check before that copy passed, so nothing was
  reported. The links are now copied as they are. Checked with the b9860 release for Ubuntu x64:
  before the fix the installed server does not start, after it, it does.
- An install that an older version broke in this way repairs itself. At the next start its library
  links are checked, also in subdirectories. If one leads nowhere, the binary is tested again, and if
  it does not work, it is downloaded again, which needs a network connection. This happens once for
  each install: the validation cache records it (`linksValidated`), so that a broken link the server
  does not need causes no test at every start.
- A file in a tar archive that cannot be written is now an error. Before, it was left out silently.
- The `electron` peer dependency is now `>=35.0.0` instead of `>=25.0.0`. Electron 35 is the first
  version with Node.js 22, which this package and `tar` 8 need.

---

## Unreleased: Archive Dependency Security Updates (2026-12-28)

Security advisories published since v0.26.0 affect both archive libraries, and the security
audit in CI failed because of them. Downloads are compared with a fixed checksum before they are
extracted, which limits the risk.

- The embedded `adm-zip` is now 0.6.1 instead of 0.6.0. The new version also rejects ZIP files with
  duplicate entry names.
- `tar` is now `^8.2.3` instead of `^7.5.22`. This is a new major version without dependencies of
  its own, and it needs Node 22, as this package already does. Extraction uses its new option names
  `cwd` and `onEntry`.
- A new integration test extracts a tar archive laid out like the Unix llama.cpp releases, with
  links between library files and an executable. It does not run on Windows.

The public API is unchanged.

---

## v0.26.0: Diffusion Stuck-Job Watchdog and Wrapper Access Control (2026-08-22)

Items 1–3 of the 2026-08-22 follow-up triage (`ISSUE-diffusion-followups.md`): a new public
union member, new config fields, a new manager method, two new wire codes, and one default change.

**Stuck-job watchdog (robustness)**

- A hung-but-alive `sd-server` (job stuck at `generating`, process still answering) used to
  wedge the wrapper permanently: `jobRequestTimeoutMs` bounds one HTTP call and
  `maxTransientPollFailures` resets on every successful poll, so the poll loop never ended,
  every later request got 503 `SERVER_BUSY`, the registry entry was never evicted, and an
  LLM offloaded for the image never reloaded. Only a client `DELETE` recovered it.
- New `DiffusionServerConfig.jobActivityTimeoutMs` (default
  `DIFFUSION_BACKEND_DEFAULTS.jobActivityTimeoutMs` = 600 000; `0` — or any non-positive /
  non-finite value — disables it): a **no-activity**
  timeout on the in-flight backend job. Activity is backend stdout progress/log output and a
  job status or queue-position change — a poll that merely still says `generating` is not.
  On expiry the library cancels best-effort, releases the backend with the new reason
  `'stuck'` (`DiffusionBackendReleaseReason`, surfaced as `'backend-status'`), and fails the
  generation with wire code `BACKEND_ERROR` / `details.code: 'BACKEND_JOB_STUCK'`.
  `ResourceOrchestrator` treats `'stuck'` like `'crashed'` (an offloaded LLM reloads). Armed
  during `calibrate()` too (a hung combo is an `'error'`, not `'oom'`).

**Wrapper access control (upgrade-relevant default change)**

- CORS is now **opt-in**. `DiffusionServerConfig.allowedOrigins?: string[]`: unset/empty sends
  no `Access-Control-*` headers at all (`Vary: Origin` only); entries are matched exactly
  against the request `Origin` and echoed; `['*']` restores the unconditional wildcard that
  v0.25 and earlier sent. `OPTIONS` still answers 200, and `Vary: Origin` is
  sent on every response past the Host guard, whether or not an allowlist is
  configured. Node/Electron-main clients (genai-lite, `fetch`
  from the main process, curl) send no `Origin` and are unaffected — only a browser context
  calling the wrapper directly needs `allowedOrigins`.
- Cross-origin **writes** are rejected outright: a request that carries an `Origin` the
  allowlist does not cover **and** uses a state-changing method (anything other than
  GET/HEAD/OPTIONS — in practice POST and DELETE) is answered with 403 `INVALID_ORIGIN`. CORS
  alone would not be enough, because it only stops a browser from *reading* a response: a
  cross-origin "simple" POST (e.g. `Content-Type: text/plain`) needs no preflight and would
  still have started a GPU generation. GET/HEAD/OPTIONS from a disallowed origin are still
  answered, just without CORS headers, so the browser blocks the read; `['*']` or an exact
  entry allows the origin for both reading and writing. Previously any web page open in the
  user's browser could *read* the loopback wrapper cross-origin and could *trigger*
  generations with a preflight-free POST; now it can do neither.
- Host guard: while bound to a loopback address (the default), requests whose `Host` header is
  not `localhost`/`*.localhost`, an IPv4 literal, or a bracketed IPv6 literal (optional
  `:port`) are rejected with 403 `INVALID_HOST` (DNS-rebinding protection). An absent `Host`
  is accepted; a non-loopback bind is unguarded. Policy written down in `image-generation.md`:
  loopback-only and unauthenticated by design, CORS opt-in, `host` is the knob for anything
  else; no API-key option on either server.

**Wrong-data fixes**

- `DiffusionServerManager.getOrchestrator(): ResourceOrchestrator | undefined` returns the live
  built-in orchestrator (the exported `diffusionServer` singleton always has one). A host no
  longer has to construct a split-brain instance to observe `getSavedState()` /
  `waitForReload()`; the example app now uses it (its offload badge was always `null` before).
- `ImageGenerationResult.width/height` are read from the returned PNG's IHDR header, falling
  back to the requested size (then 512) only when the payload is not a parseable PNG — an
  omitted size previously reported 512×512 regardless of what was rendered.
- Async-API batch progress: `currentImage` is clamped to `totalImages` (it read `3 of 2` at
  100 %).
- In-flight `ImageGenerationProgress.percentage` is capped at 99 and never decreases within a
  generation; 100 is reported exactly once, by the completion callback. A stage that overran
  its learned estimate used to saturate the bar at 100 and fall back at the next transition.
- Docs corrected: the library applies **no** defaults for `width/height/steps/cfgScale/sampler`
  (omitted fields fall back to stable-diffusion.cpp's own); callers should always send the
  model's native values (genai-lite fills its own). The example app now auto-applies a preset's
  `recommendedSettings` when a matching model is selected and no longer hard-codes 20 steps /
  cfg 7.5 / `euler_a`.

**Validation:** Build passes with 0 TypeScript errors; ESLint reports 0 errors with the
repository's existing 114 warnings; `npm run format:check` is clean; the full suite passes
1421/1421 across 46 suites (17 new watchdog tests in
`tests/unit/DiffusionServerManager.watchdog.test.ts`, new route tests for CORS / `INVALID_ORIGIN` /
`INVALID_HOST`, plus result-dimension, `getOrchestrator()`, and progress-cap tests). The batch was
verified by three independent read-only review passes (watchdog; access control + wrong-data +
progress; docs + example app) whose findings were applied before commit — notably the
`INVALID_ORIGIN` write rejection, the 100 % callback moving after the payload checks, and a watchdog
expiry during the un-raced submit no longer being masked by the kill's exit error. Release gates
(2026-08-22): `npm run prepublishOnly` (clean build + 1421/1421 across 46 suites), lint 0 errors,
`format:check` clean, `npm audit --omit=dev --audit-level=high` 0 vulnerabilities, `npm pack
--dry-run` → `genai-electron-0.26.0.tgz`, 232 files, 309.2 kB packed / 1.6 MB unpacked,
`git diff --check` clean. The example app's main process typechecks; no live hardware smoke was run
for this release (no binary pin or spawn-path change).

**Compatibility:** The wrapper's HTTP routes, the manager's method and event surface, and every
existing config key are preserved; genai-lite and Electron main-process clients send no `Origin`
and are unaffected by the CORS flip. A browser context that called the wrapper directly must now
set `allowedOrigins` (`['*']` restores the old wildcard); a custom loopback hostname is rejected by
the Host guard; exhaustive handling of `DiffusionBackendReleaseReason` needs a `'stuck'` case. This
is a **minor** release (new config fields, union member, method, and wire codes, all backward
compatible for the supported path); see `genai-electron-docs/migration-0-25-to-0-26.md`. Because
this is a pre-1.0 minor, dependency ranges such as `^0.25.0` do not admit v0.26.0 — update the
range or pin explicitly. Residual, tracked in `ISSUE-diffusion-followups.md`: `parseRequestBody`
has no size cap; `calibrate()` uses the library-default watchdog timeout (synthetic config).

**Release status:** Preparing the single release PR from `feat/diffusion-hardening`. Merge, the
annotated `v0.26.0` tag, the GitHub release, and the maintainer's `npm publish` remain.

---

## v0.25.0: Persistent sd-server Diffusion Backend (2026-08-21)

**Backend and process model**

- Replaced the per-image `sd-cli` spawn inside `DiffusionServerManager` with a persistent
  `sd-server` child driven through stable-diffusion.cpp's native async job API
  (`POST /sdcpp/v1/img_gen` → 202, `GET /sdcpp/v1/jobs/{id}`, `POST …/cancel`,
  `GET /sdcpp/v1/capabilities`). The `node:http` wrapper remains the public server and its wire
  contract, manager methods, and `started`/`stopped`/`crashed`/`binary-log` events are unchanged.
  The backend is internal and lazily spawned on the first image — `start()` still loads no model
  and holds no VRAM. No stable-diffusion.cpp pin change (`master-782-b290693` already ships the
  job API).
- Added two Node-safe modules: `src/process/sd-server-client.ts` (typed `/sdcpp/v1/*` client plus
  `buildSdServerImageRequest()`) and `src/process/sd-server-runner.ts` (spawn, capabilities-based
  readiness, bind-collision retry, line-buffered stdout tap, bounded tails, confirmed
  termination). An ESLint `no-restricted-imports` override keeps `src/process/**` free of
  `electron` and `../config/paths.js` imports.
- Generation progress now comes from the runner's stdout tap instead of per-spawn chunk regexes,
  driven by one exported literal table (`SD_SERVER_STDOUT_MARKERS`) plus the step/byte bars;
  `isSdServerProgressBarLine()` keeps bar redraws out of the log file. Images travel as base64 in
  the job JSON, so no PNG is written to disk.

**Residency policy and resource orchestration**

- Added a residency policy for the backend: `'single'` releases the backend right after the image,
  `'burst'` keeps it warm until `idleTimeoutMs` elapses. The computed default (`usageMode: 'auto'`)
  is `'single'` when the LLM had to be offloaded for the image and `'burst'` otherwise; a
  per-request `usageMode` overrides a server-level one.
- `ResourceOrchestrator` became symmetric: it releases the diffusion backend **before** reloading
  an offloaded LLM, defers the reload while a `'burst'` backend stays resident (the reload then
  fires on the qualifying release — idle timeout, explicit, crash, or stop), routes `count > 1`
  batches through `orchestrateBatchGeneration()`, and yields a resident backend when an LLM start
  needs the VRAM via `prepareForLLMStart()`.
- Added `LlamaServerManager.registerPreStartHook()` (hooks run inside `start()` after
  `setStatus('starting')`, so the concurrency guard is already armed; hook errors flow through the
  normal startup-error path, and are logged-and-ignored on the auto-restart path).

**Public API additions**

- `DiffusionServerManager.releaseBackend({ reason, waitForInFlight })`, `getBackendInfo()`,
  `resolveUsageMode()`, `settleResidency()`, and the `'backend-status'` event
  (`DiffusionBackendStatusEvent`, reasons include `'spawned'`, `'ready'`, `'job'`, `'crashed'`,
  `'start-failed'` and every `DiffusionBackendReleaseReason`).
- `getInfo()` gains `backend: DiffusionBackendInfo`; `/health` gains `backend` (the backend state
  string). `isHealthy()` stays wrapper-scoped, so a `'single'` release never flips a host's health
  poll.
- New config fields on `DiffusionServerConfig`: `host`, `startupTimeout`, `usageMode`,
  `idleTimeoutMs`; `ImageGenerationConfig` gains `usageMode`. New exported types:
  `DiffusionUsageMode`, `DiffusionBackendState`, `DiffusionBackendReleaseReason`,
  `DiffusionBackendInfo`, `DiffusionBackendStatusEvent`, `LlamaPreStartHook`; new constant
  `DIFFUSION_BACKEND_DEFAULTS` (`idleTimeoutMs` 300 000, `jobPollIntervalMs` 200,
  `jobRequestTimeoutMs` 10 000, ready/stop timeouts, `maxTransientPollFailures` 3). `ServerEvent`
  declares `'backend-status'` and the already-emitted `'calibration-progress'`.
- HTTP wrapper: a malformed JSON body is now `400 INVALID_REQUEST`, a POST while the wrapper is not
  running is `503 SERVER_NOT_RUNNING`, an invalid `usageMode` is `400`, and a cancelled generation
  reports `GENERATION_CANCELLED` with registry status `cancelled`. The 503 `SERVER_BUSY` gate is
  unchanged and is now claimed synchronously, so two back-to-back POSTs can never both win.

**Offload calibration**

- `calibrate()` measures the residency mode the caller selects: `DiffusionCalibrationConfig.usageMode`
  (default `DIFFUSION_CALIBRATION_DEFAULTS.usageMode = 'single'` — a cold spawn per timed sample,
  matching the common single-shot production case and the pre-migration report semantics);
  `'burst'` measures warm samples on one launch per combo.
- Reports echo `usageMode` and carry `policyVersion: 'diffusion-offload-v2'`, plus per-run
  `vramPeakBytes` / `vramIdleBytes` (machine-wide, ~1 s sampling over the representative sample,
  omitted when GPU telemetry is untrusted and always on macOS). A stored report with no
  `policyVersion` is a pre-migration v1 report.

**Binary provisioning**

- `sd-server(.exe)` is now the primary diffusion binary that provisioning locates, chmods, and
  validates; `sd-cli` is no longer executed by the library. Phase-2 validation runs the production
  launch path — `startSdServerRunner()` plus one 64×64/1-step job through the job API — and a kill
  it cannot confirm aborts the variant loop instead of downloading the next variant over a live
  child. The `.test-output.png` handling is gone.
- On POSIX, an existing install now `chmod 0o755`s the primary binary **before** re-testing it, so
  the primary-name switch yields a one-time re-validation instead of a re-download.
- `<userData>/loras` is created and always passed as `--lora-model-dir` (upstream #1468 insurance);
  `cwd` is the binary directory and `--color` is never passed.

**Tests and tooling**

- `tests/unit/DiffusionServerManager.test.ts` was replaced by three suites split by concern —
  `…lifecycle.test.ts`, `…routes.test.ts` (new HTTP-level route coverage), `…generation.test.ts` —
  over the shared faithful backend seam `tests/unit/helpers/sd-server-mocks.ts`, whose
  `raceWithExit()` really races observed exit. New `sd-server-client` / `sd-server-runner` suites
  (pure DI, no timing races) and a new `ResourceOrchestrator.integration.test.ts` exercising a real
  orchestrator against a fake `LlamaServerManager`.

**Behavior changes**

- The HTTP wrapper binds `127.0.0.1` by default (previously all interfaces). It is unauthenticated
  and CORS-open, so loopback is the safe default; hosts that relied on remote access must set
  `host` explicitly.
- `getInfo().pid` (and `getPid()`) is now the internal backend's PID (the wrapper is in-process and
  has no PID of its own) and is absent whenever the backend is `'absent'`.
- Existing installs re-validate the diffusion binary once, without re-downloading, because the
  primary binary name changed from `sd-cli` to `sd-server`.
- Batch generation (`count > 1`) now goes through the resource orchestrator; before this it
  bypassed orchestration entirely, so the highest-VRAM operation was the one that never offloaded
  the LLM.
- `stop()` always releases the backend first and resolves after the stop completes — including a
  backend left resident by `calibrate()`; `attachAppLifecycle()` releases the backend (reason
  `'shutdown'`, which starts no LLM) before stopping the **diffusion** server (the LLM server is
  stopped first). A termination that cannot be confirmed is logged, the state still becomes
  `'absent'`, and the orphan PID blocks new spawns until it exits
  (`BACKEND_TERMINATION_UNCONFIRMED` → wire `BACKEND_ERROR`).
- The LLM reload also fires on release reason `'cancel'`: a cancelled generation kills the backend
  and then ends, so under `'burst'` nothing else would ever free the VRAM. The full reload set is
  `idle-timeout | explicit | crashed | stop | cancel`.
- Starting the LLM while an offload calibration sweep is running now fails with `ServerError`
  `details.code: 'CALIBRATION_IN_PROGRESS'` (the sweep owns the backend and restores the LLM
  itself). Auto-restarts are unaffected — hook errors are logged and ignored on that path.
- Backend job requests get their own `jobRequestTimeoutMs` (10 s, longer than the client's 5 s
  default because the backend answers from the sampling thread); after
  `maxTransientPollFailures` consecutive transient failures the generation fails **and the job is
  stopped**, so a lost job never keeps holding the GPU.
- A full backend job queue maps to `SERVER_BUSY` (a transient "come back later") instead of
  `BACKEND_ERROR`, and a cold spawn aborted by a cancel maps to `GENERATION_CANCELLED` instead of
  a start failure.
- `batchSize` is clamped to `max(1, floor(batchSize ?? 1))` before it becomes `batch_count` — the
  backend rejects `batch_count: 0`.
- Retained stdout/stderr tails exclude progress-bar redraw frames, so a diagnostic is no longer
  evicted by thousands of bar frames.
- Fresh POSIX installs now get the exec bit on the primary binary (previously only the
  existing-install re-validation path chmod'ed it).
- Malformed JSON on `POST /v1/images/generations` answers `400` (was `500`); a POST while the
  wrapper is not running answers `503 SERVER_NOT_RUNNING`; a cancelled generation surfaces
  `GENERATION_CANCELLED` and registry status `cancelled`.
- Cancelling a generating job kills the backend, so the next image reloads the model — the same
  cost as before, when every image reloaded. `DELETE /v1/images/generations/:id` answers on
  initiation and does not wait for confirmed death.
- No `userData/temp/sd-output-*.png` files are produced any more (results are base64 in the job
  response); pre-existing leftovers are not swept.
- `batchSize` no longer becomes an `-b` argv flag; it maps to `batch_count` in the job request (the
  first image of the batch is still what is returned). `gpuLayers` remains an accepted no-op.
- Warm generations report fewer `loading`-stage ticks, because the model is already resident;
  `CalibrationRun.stageMs.loadMs` now means "sample start → first `generating` marker", where the
  start is the backend spawn in `'single'` mode and the job submission in `'burst'` mode. Timings
  are only comparable between reports sharing `usageMode`, which is why reports now carry
  `policyVersion`.
- A backend crash is reported as `'backend-status'` (`reason: 'crashed'`), not `'crashed'`: the
  wrapper stays `running` and the next request respawns the backend.

**Validation:** Build passes with 0 TypeScript errors; ESLint reports 0 errors with the
repository's existing 114 warnings; `npm run format:check` is clean; the full suite passes
1370/1370 across 45 suites. Release gates (2026-08-21): `npm run prepublishOnly` (clean build +
1370/1370 across 45 suites), lint 0 errors, `format:check` clean, `npm audit --omit=dev
--audit-level=high` 0 vulnerabilities, `npm pack --dry-run` → `genai-electron-0.25.0.tgz`, 232
files, 305.9 kB packed / 1.6 MB unpacked, `git diff --check` clean. Deliberate mutations were used at each phase to prove the
new assertions bite (release-reason filtering, reload ordering, the estimator override, idle-timer
ownership, the no-orchestrator settle, sampler-interval leaks, the post-release abort re-check, the
VRAM peak arithmetic, the default calibration mode, and warm reuse in `'single'` mode). Live smoke
against the pinned `master-782-b290693` binary on the reference laptop (RTX 4060 Laptop 8 GB): all
eleven scenarios passed on the final build — provisioning + `sd-server` Phase-2 validation, wrapper
bound to `127.0.0.1`, cold ≈ 10–12 s / warm ≈ 6.3–6.9 s at 768², cancel (queued and generating),
backend `taskkill` → job `error` + respawn, idle timeout, the full LLM cycle (`llm-start` yield in
0.5 s, offload → generate → `single` release → reload; `burst` deferral; explicit release → reload),
`stop()` with a resident backend, calibration in both modes (512²: single 7.1/6.3 s, burst
3.46/2.86 s; VRAM peak 3.2 vs 6.3 GB; `policyVersion`/`usageMode` echoed), re-validation after
deleting `.validation.json` in 8 s with no download, and a 2048² all-resident job (peak 7885 MiB —
it fits, so the probe verified cancel-of-a-long-job rather than OOM classification). Details:
Phase 7 of `docs/dev/plans/PLAN-sd-server-migration.md` and the devlog's post-implementation notes.

Smoke reference (2026-08-21, RTX 4060 Laptop 8 GB, cached `master-746` build, FLUX.2 klein 4B Q4_0,
768², 4 steps, cfg 1, euler, seed 42): with `--clip-on-cpu --diffusion-fa` spawn→listening 2.4 s,
cold job 18.4 s, warm 15.3/15.7 s, peak 6597 MiB; with `--offload-to-cpu --diffusion-fa` spawn 0.6 s,
cold 11.2 s, warm 6.8/6.9 s, peak 4249 MiB, ~503 MiB idle; single-shot `sd-server` ≈ `sd-cli`
(22.2 s vs 18.4 s cold on the same combo). Burst saves ~33–39 % per image. These numbers are
re-verified against the pinned binary in Phase 7.

**Migration:** No consumer action is required: the wrapper's HTTP contract, the manager's method and
event surface, and every existing config key are preserved. Hosts that relied on the wrapper being
reachable off-loopback must now set `DiffusionServerConfig.host`. Persisted offload-calibration
reports without a `policyVersion` were measured under the old one-spawn-per-image model and are
worth re-measuring. This is a **minor** release (new public methods, config fields, exported types,
response fields, and a lifecycle event, all backward compatible); see
`genai-electron-docs/migration-0-24-to-0-25.md`. Because this is a pre-1.0 minor, dependency ranges
such as `^0.24.0` do not admit v0.25.0 — update the range or pin explicitly.

**Release status:** Preparing the single release PR from `feat/sd-server-backend`. Merge, the
annotated `v0.25.0` tag, the GitHub release, and the maintainer's `npm publish` (guarded by
`prepublishOnly`) remain pending at the time of writing. Deferred follow-ups are tracked in the root
`ISSUE-diffusion-followups.md`.

---

## v0.24.0: Node-Safe llama-server Launch (2026-08-18)

- Added `genai-electron/llama-server-launch`, a sealed Electron-free ESM facade for canonical argv
  construction, caller-provisioned binary/model startup, strict `/props` capacity verification,
  exact-child lifecycle control, host-aware port safety, and explicit slots/directory ownership.
- Made Electron an optional consumer peer while retaining exact Electron 43.2.0 as the repository
  development dependency. The Electron-backed root API and its manager contracts remain unchanged.

**Validation:** The release `prepublishOnly` gate passes with a clean build and all 39 suites / 1,088
tests. Format check and lint pass (lint retains the repository's existing 115 warnings and has zero
errors), the production dependency audit reports 0 vulnerabilities, and the clean-install dry run
passes. The v0.24.0 packed consumer imports and type-checks the facade before Electron is linked,
verifies the optional peer and sealed exports, and retains the Electron-backed root declaration
smoke. The dry-run tarball contains 224 files (272,799 bytes packed; 1,429,654 bytes unpacked), and
the example control panel type-checks against the unchanged root contract. The argument golden test
was deliberately mutated, failed as expected, restored, and passed. Independent runtime and
package-contract reviews found no remaining issue after their lifecycle and packed-smoke findings
were corrected. Jest emitted its known worker force-exit warning after the successful full run.

**Migration:** Existing Electron applications require no changes. Plain Node consumers import only
`genai-electron/llama-server-launch`; CommonJS builds must preserve native dynamic `import()` or use
an ESM bridge rather than downleveling the call to `require()`.

**Release status:** Preparing the single release PR from `feat/node-safe-server-launch`. Merge,
annotated `v0.24.0` tag, and GitHub release remain pending. npm publication remains a manual
maintainer handoff after the GitHub release.

---

## v0.23.0: Granular Binary Provisioning Progress (2026-08-13)

- **Granular binary extraction progress**: ZIP worker events now report cumulative uncompressed
  `writtenBytes` / `totalUncompressedBytes` alongside the existing entry counters. Extraction
  percentages prefer the byte ratio, fall back to entries, and are omitted without a positive
  denominator. Bounded worker-local writes provide within-entry updates while retaining
  `adm-zip`'s `extractEntryTo()` containment and the self-contained worker package; inflation still
  completes per entry before write progress begins.
- **Named installation tail**: `BinaryProgressEvent.phase` adds `'installing'`, emitted after
  validation and before candidate assembly, metadata/checksum work, and atomic publication. The
  unrelated duplicate-copy optimization remains deferred.
- **Named ZIP worker finalization**: `BinaryProgressEvent.phase` adds `'finalizing'`, emitted from
  the worker's successful `done` boundary after every payload write and before isolate/resource
  cleanup. The parent requests prompt termination but still resolves only after `exit`, preserving
  the no-leaked-worker guarantee while keeping long Windows teardown out of completed extraction.
- Updated focused archive/BinaryManager tests, the isolated packed-package contract, current API
  guidance, troubleshooting, setup, and architectural documentation.

**Validation:** The release `prepublishOnly` gate passes with a clean build and 1051/1051 tests
across 37 suites. Its parallel Jest run reports the known force-exit warning; the serial
`--detectOpenHandles` run also passes 1051/1051 with no reported handles. Focused
archive/BinaryManager coverage passes 99/99. The generated-worker freshness gate passes; the
isolated packed consumer extracts a real ZIP with no resolvable `adm-zip` and type-checks the
additive public contract. Formatting passes, and ESLint reports 0 errors with the existing 118
warnings. Production audit reports 0 vulnerabilities, the embedded adm-zip audit gate passes, and
the informational full audit reports 2 high-severity vulnerabilities confined to development
tooling (`brace-expansion` and `js-yaml`). The npm dry run contains 220 files in a 266,695-byte
tarball (1,399,619 bytes unpacked). A pre-seeded temporary-profile acceptance also provisioned the
real pinned Windows/CUDA b9860 archives without network downloads: both
archives produced 100 within-entry byte advances, `installing` followed validation and covered the
successful candidate publication, and the four monitored active Palimpsest markers remained
byte-identical while the directory timestamp was unchanged. A focused
follow-up preserved exit-before-resolution and now reports worker cleanup as `finalizing` in the
same millisecond as the final extraction event. In the accepted repeat, that phase truthfully
covered 34.258 seconds for the CUDA worker and 1.357 seconds for the main worker; cache hashes were
unchanged, and the pre-existing server remained healthy and was not targeted.

**Migration:** Existing event listeners remain valid. Consumers that render or exhaustively switch
on `BinaryProgressEvent.phase` should handle `'finalizing'` and `'installing'`; byte fields remain
optional and entry counters remain the fallback. Because this is a pre-1.0 minor, dependency ranges
such as `^0.22.1` do not admit v0.23.0. See
`genai-electron-docs/migration-0-22-1-to-0-23.md`.

**Release status:** Preparing the single release PR from `release/v0.23.0`; merge, annotated tag,
GitHub release, and maintainer-run npm publication remain.

---

## v0.22.1: Self-Contained Bundled ZIP Worker (2026-08-05)

- Replaced the package-root eager `createRequire(...).resolve('adm-zip')` and worker dynamic import
  with a deterministic generated preamble that embeds exact-pinned adm-zip 0.6.0 in the existing
  inline worker. The typed extraction loop, worker lifecycle, containment behavior, responsiveness,
  and entry-progress contract remain unchanged.
- Moved `adm-zip` to exact-pinned development dependencies, added exact-pinned esbuild 0.28.1 for
  controlled regeneration, and reduced published external runtime dependencies to
  `@huggingface/gguf` and `tar`. The complete embedded MIT notice is preserved in both the worker
  payload and `THIRD_PARTY_NOTICES.md`.
- Added generated-source freshness enforcement to builds and expanded packed acceptance to bundle
  the package root plus the packed archive utility, then run a real ZIP extraction where
  `adm-zip` is demonstrably unresolvable and no `node_modules` directory is present in the runtime
  ancestor chain.
- Added a blocking embedded-input audit so high/critical adm-zip advisories remain CI-visible even
  though production dependency audits correctly omit the development-classified source package.
- Moved the repository release skill and its agent metadata from `.codex/skills/` to
  `.agents/skills/`. This repository-maintenance change is not part of the published npm package.

**Validation:** Clean build; 1038/1038 tests pass across 37 suites, including a full
`--detectOpenHandles` run with no reported handles; focused archive/BinaryManager coverage passes
86/86. ESLint passes with 0 errors and the existing 118 warnings, repository formatting and
`git diff --check` pass, and the example build succeeds. The packed runtime smoke proves
`adm-zip` is unresolvable before importing the bundled root and extracting a real ZIP. Production
audit reports 0 vulnerabilities; the full audit reports one high-severity `brace-expansion`
advisory confined to existing development tooling, while the embedded-input audit passes. The npm
dry run contains 220 files in a 264,882-byte tarball (1,390,495 bytes unpacked): versus published
v0.22.0, +5 files, +22,695 packed bytes (9.37%), and +110,970 unpacked bytes (8.67%). The single
107,763-byte generated worker plus its small notice/declaration/map artifacts explains the delta.

**Migration:** Public APIs, types, package exports, calibration policy, and server behavior are
unchanged. Consumers with an exact dependency pin should update to v0.22.1; `^0.22.0` already
admits it. After adopting v0.22.1, remove loose `adm-zip` installs/copies and bundler exclusions
used only to work around the v0.22.0 eager resolve. See
`genai-electron-docs/migration-0-22-0-to-0-22-1.md`.

**Release status:** Preparing the single release PR from `release/v0.22.1`; merge, annotated tag,
GitHub release, and maintainer-run npm publication remain.

---

## v0.22.0: Electron-Free LLM Calibration Policy Entry (2026-08-04)

- Added `genai-electron/llm-calibration-policy`, a constant-only entry that exposes
  `LLAMA_CALIBRATION_DEFAULTS` to plain-Node consumers without loading Electron-backed managers.
- Declared strict package exports for the Electron root, the policy entry, and `package.json`, with
  declaration, import, and default conditions. CommonJS-oriented resolution uses the default
  without promising synchronous ESM execution. Undeclared `dist/` paths are now sealed; the
  internal calibration time-budget resolver remains unexported.
- Extended packed-package validation to import the policy entry before Electron is linked, verify
  CommonJS resolution, and compile the subpath against its generated declaration while retaining
  negative checks for the internal resolver.
- Defined `policyVersion` prospectively as the persisted-calibration compatibility identifier:
  policy-affecting changes must bump it whenever existing reports or recommendations are no longer
  trustworthy.
- Updated README, LLM persistence guidance, and the TypeScript constants reference.

**Validation:** Clean TypeScript build; 1038/1038 tests pass across 37 suites; ESLint passes with
0 errors and the existing 118 warnings; repository formatting and `git diff --check` pass. The
packed public-API consumer imports the policy entry before Electron is linked, checks its CommonJS
resolution, and type-checks its generated declaration while rejecting both resolver imports. Its
runtime smoke also confirms ESM deep imports and CommonJS deep-path resolution fail with
`ERR_PACKAGE_PATH_NOT_EXPORTED`, while CommonJS root resolution selects `dist/index.js`. The
example renderer build and an explicit SSR-mode Electron main build pass; the emitted CommonJS main
retains `require("genai-electron")`. The production dependency audit reports 0 vulnerabilities;
the v0.22.0 npm dry run contains 215 files in a 242.2 kB tarball.

**Migration:** Consumers must replace every `genai-electron/dist/...` import before adopting
v0.22.0. The known downstream policy pin should use `genai-electron/llm-calibration-policy` and
remove its internal-resolver assertion. This coordinated downstream edit is not a release blocker;
see `genai-electron-docs/migration-0-21-to-0-22.md`.

**Release status:** Preparing the release PR from `release/v0.22.0`; merge, annotated tag, GitHub
release, and maintainer-run npm publication remain.

---

## v0.21.0: Good-Result Adaptive LLM Calibration (2026-08-04)

- Adaptive calibration now keeps the best clean incumbent and continues ordinary structural work
  until one total `maxWallTimeMs` deadline or an optional explicit probe cap is reached. The clock
  starts synchronously at `calibrate()` entry, includes preparation and fixed-baseline collection,
  defaults to 60 minutes, and reports actual elapsed settlement plus `overrunMs`.
- Omitted `maxProbes` is genuinely unbounded by count. Removed `targetProbes`, cell-count formulas,
  duration estimates, admission margins, validation reserves, finalization mode, hidden attempt
  ceilings, and the old public budget resolvers. An explicit cap counts executor launches, including
  failed or interrupted attempts; runner-internal retries remain one launch.
- Schema 4 / `llama-runtime-v4` uses a total `resultKind` discriminant, atomic
  `selected`/`selectionEvidence`, `searchCompleteness`, and ordinary `time-limited`, `probe-limited`,
  or `inconclusive` results that may retain single-search, single-full, or reproduced evidence.
  Evidence breaks only uncertainty-equivalent ties; it never withholds an otherwise usable result.
- Progress exposes elapsed/remaining time plus `completedProbes`; bounded probe fields are optional
  and atomic. A preparation-time limit has its own minimal result shape. Resource-stability errors
  retain their typed rejection while optionally exposing a start-ready `bestKnown` recommendation
  supported solely by earlier clean probes.
- The library remains lifecycle-neutral: the host decides whether to apply, persist, present, or
  ignore an application-ready result. Cross-call evidence resume remains deferred.

**Migration:** persisted schema-v3 calibration reports must be discarded. Adaptive callers should
narrow on `resultKind`, replace `targetProbes` and derived-budget assumptions with
`maxWallTimeMs` plus an optional expert `maxProbes`, and use atomic `selected` /
`selectionEvidence` with `searchCompleteness`. Resource-stability handlers may use the new
start-ready `bestKnown` union according to host policy. See
`genai-electron-docs/migration-0-20-to-0-21.md`.

**Release validation:** `prepublishOnly` passes with a clean build and 1038/1038 tests across 37
suites; the serial `--detectOpenHandles` run also passes. ESLint passes with 0 errors (118 existing
warnings), formatting and `git diff --check` pass, the production dependency audit reports 0
vulnerabilities, and the packed public-API consumer check passes against v0.21.0. The package dry
run contains 211 files (241.7 kB packed).

**Release status:** Preparing release PR from `release/v0.21.0`; merge, annotated tag, GitHub
release, and maintainer-side `npm publish` follow.

---

## Current Build Status

- **Build:** ✅ 0 TypeScript errors
- **Tests:** ✅ 1051/1051 passing (37 suites)
- **Package:** ✅ 220-file v0.23.0 dry run; isolated packed root/ZIP worker smoke passes with no
  resolvable `adm-zip`
- **Audit:** ✅ 0 production vulnerabilities; embedded-input gate passes; 2 high-severity
  vulnerabilities remain confined to development tooling
- **Last Updated:** 2026-08-13 (v0.23.0 release candidate)

---

## v0.20.0: Calibration Resource-Stability Hard Stop (2026-08-03)

- Replaced calibration's resource-regime re-anchoring with **one fixed baseline per enabled trusted
  metric**. Motivation: `ISSUE-calibration-cross-regime-comparison.md` showed that re-anchoring
  preserved forward progress but never made scores comparable across regimes — cliff classification,
  cell pruning, competitiveness, and final ranking could still compare measurements taken on either
  side of a resource change, which is the original drift defect relocated. Closing every
  cross-regime path would add policy state and re-measurement; refusing to publish a recommendation
  once comparability is lost is the stronger and simpler invariant. See
  `docs/dev/plans/PLAN-calibration-resource-stability.md`.
- The baseline is established after provisioning/preparation and before the probe wall budget
  starts: a fixed settle delay, then bounded snapshots one cooldown apart, with each metric's median
  taken independently from at least two trusted values. A metric with fewer trusted values is
  disabled for the whole run with an explicit warning and a downgraded
  `resourceMonitoring.coverage`; performance evidence is never presented as proof of an unobserved
  resource. Available host RAM and available VRAM are guarded independently — no weighting, no
  combined score, no re-anchoring, no restart.
- Both launch boundaries (pre-launch, and post-cleanup once teardown is confirmed) compare
  cumulatively against that single baseline, inclusively and in both directions. A suspicious
  trusted reading gets one cooldown plus exactly one whole-boundary confirmation, which costs
  telemetry reads only and never a server launch or launch budget: outcomes are recovered, confirmed
  drift, or stability-unverified. Contaminated observations stay in the chronological trail marked
  `invalidated-by-resource-stability` and never reach the adaptive policy, exact ranking,
  selected/provisional/fallback, or the diagnostic candidate.
- **Threshold evidence.** A production-timed quiet matrix on the Windows CUDA / Gemma 4 12B
  reference machine (adaptive one-profile, adaptive two-profile, exact near-capacity/full-offload,
  exact lower-pressure) put the largest confirmed quiet downward envelope at **3.04% host / 0.00%
  VRAM**, and a 13.3-minute default-budget adaptive two-profile run settled at a **+10.50% upward
  host plateau** (stable from ~minute 6, matching an earlier +10.82% peak). User-approved frozen
  set: host **10%** decrease / **20%** increase, VRAM **10%** / **10%**, settle 5,000 ms, cooldown
  750 ms, telemetry timeout 10,000 ms, 3 baseline samples, 1 confirmation read. Increases are hard
  stops rather than warnings because a large increase both means earlier probes ran under tighter
  conditions and desensitizes the fixed-baseline decrease guard. The values are heuristic,
  provisional, and scoped to that platform.
- Made platform memory telemetry truthful: `refreshAvailableMemory()` and
  `SystemInfo.refreshMemoryTelemetry()` return `MemoryTelemetryRefreshStatus`
  (`'refreshed' | 'not-required' | 'failed'`) and accept `TelemetryCommandOptions` (abort signal +
  bounded per-command timeout, also on `getGPUInfo()`). Calibration trusts host RAM only for
  `refreshed`/`not-required`; GPU trust stays independent, so one metric's failure never invalidates
  the other.
- Added one typed rejection, `LlamaCalibrationResourceStabilityError extends ServerError`, with
  discriminated `details.code` (`CALIBRATION_RESOURCE_DRIFT` or
  `CALIBRATION_RESOURCE_STABILITY_UNVERIFIED`), a `LlamaCalibrationResourceFailurePartialReport`,
  and a host-facing `suggestion`. `formatErrorForUI()` surfaces the details code and suggestion
  ahead of the generic `ServerError` branch. Cleanup-unconfirmed keeps `CALIBRATION_CLEANUP_FAILED`
  precedence and caller abort stays `CALIBRATION_ABORTED`.
- Updated current documentation (LLM server, TypeScript reference, troubleshooting, system
  detection, integration guide) and the AGENTS orientation bullet, and archived the motivating
  proposal to `docs/dev/issues/ISSUE-calibration-cross-regime-comparison.md` with a resolution note.

**Breaking surface (unreleased; targets v0.20.0):** reports and partial reports are **schema 3**
with policy `llama-runtime-v3`, adding `resourceMonitoring`, per-probe `resourceBoundaries` and
required `resourceValidity`, and a `methodology.resourceStability` block; stabilized baselines
replace the reported machine available-memory values. Removed: `LlamaCalibrationProbe.resourceRegime`,
`LlamaCalibrationResourceMetricDiagnostic` with the `hostAvailableMemory`/`gpuAvailableMemory`
passive-diagnostic fields, and the `resourceDriftThresholdPct` / `resourceSettledTolerancePct` /
`resourceDriftRetries` defaults. Persisted schema-v2 reports should be discarded, not migrated.
`SystemInfo.refreshMemoryTelemetry()` now resolves a status instead of `void`. **Exact mode gains a
rejection path callers must catch**, identical to adaptive's.

**Validation:** the full hard-stop behavioral matrix at unit/manager/lifecycle level (1004 tests),
the packed public-API consumer check, and completed live validation on the Windows CUDA / Gemma 4
12B reference machine: quiet enforcing runs across adaptive one-profile (complete, 6 probes),
adaptive two-profile (complete, 11 probes, worst quiet decrease 2.26%), and exact (complete) with
zero false aborts; one organic true-positive rejection (background activity, measured 11.16%→14.15%
still-falling host decline, probe quarantined, diagnostic candidate from reproduced probes, clean
teardown; post-run recovery evidenced by the next run's baseline — non-injected scenarios record no
recovery block). Injections (injected size vs measured boundary decrease): 7.18% injected
sub-threshold ran to completion with a maximum observed decrease of 3.33% and no boundary ever
suspicious — it demonstrates zero false aborts under load, not tolerance near the band; 14.75%
injected → 14.11% measured, rejected typed at pre-launch with zero launches; 14.34% injected →
11.8% measured confirmed, rejected at post-cleanup with one invalidated probe; 14.39% injected
transient → 12.42% measured suspicious initial, confirmation found −2.2% (recovered), admitted and
continued without an extra launch; and a safe VRAM crossing (second small model server under the
lower-pressure exact profile) rejected with both metrics confirmed at post-cleanup (host 18.4%,
VRAM 15.8%). After every scenario: no helper or server survivors, manager unlocked, and a final
quiet calibration completed cleanly. One recorded limitation, matching the documented contract: a
13.12% injection concurrent with strong upward settling (user freeing the machine mid-run) peaked
at only 9.28% measured and was absorbed by the stale-low baseline — decreases are under-detected
while a machine settles upward; that run's post-release recovery gate also read outside the quiet
band (the machine was still rising). Every live rejection exercised `CALIBRATION_RESOURCE_DRIFT`;
`CALIBRATION_RESOURCE_STABILITY_UNVERIFIED` has deterministic coverage only (six tests — no safe
live path produces flaky-then-lost telemetry on demand). Live unavailable-metric telemetry failure
was likewise not exercised (no safe way to break the platform commands); it remains covered
deterministically. Claims are scoped to the measured Windows/NVIDIA hardware.

**Release validation:** `prepublishOnly` passes with a clean build and 1007/1007 tests across 37
suites. ESLint passes with 0 errors (110 pre-existing warnings), repository formatting and
`git diff --check` pass, the production dependency audit reports 0 vulnerabilities, the packed
public-API consumer check passes against the v0.20.0 tarball, and the package dry-run contains 211
files (239.5 kB packed).

**Release status:** Release preparation on `feat/calibration-resource-stability` (explicitly
requested 2026-08-03). Version metadata and the v0.19.1-to-v0.20.0 migration guide are included;
PR merge, tag, GitHub release, and maintainer-side `npm publish` follow.

---

## v0.19.1: Adaptive Calibration Correctness Patch (2026-08-02)

- Corrected five issues found by a post-release double-check of v0.19.0, four of them introduced by
  that release's own drift re-anchoring work. No API changes: no new or removed exports, no changed
  signatures, no report shape changes.
  - reproduction could strand a point after a resource-regime change, because the check deciding
    whether to schedule another launch counted launches across all regimes while the assessment
    scored only the newest one. The point became unresolvable and its boundary silently dropped a
    layer. Both now read one shared comparable-evidence subset;
  - the active regime is taken over all evidence rather than the drift-free subset, so a regime whose
    only launch was itself materially drifting asks for a fresh launch instead of falling back to
    pre-step evidence;
  - "settled at a new level" used the same 25% band as "material drop", so a steadily declining
    machine re-anchored every probe and never registered as persistent drift. Settling now uses the
    new frozen `resourceSettledTolerancePct` (5%);
  - a failed platform telemetry refresh was silent, and two consecutive failures produce two
    mutually consistent degraded readings that would re-anchor the drift reference onto an
    instrument artifact. Degraded readings are now reported and can never re-anchor;
  - `resourceRegime` was missing from the cleanup-unconfirmed and deadline-interrupted probe records.
- Closed test gaps the same review exposed: the fractional adaptive-cap floor now has protection
  verified to fail without the fix, assertions dropped during the v0.19.0 work are restored, the
  telemetry-refresh check asserts snapshot ordering rather than counts, a test double that silently
  exercised the degraded-telemetry path is fixed, and `SystemInfo.refreshMemoryTelemetry()` plus the
  public `resourceRegime` field gained direct coverage.
- Corrected documentation that contradicted the code: the v0.18-to-v0.19 guide told exact-mode
  callers nothing changed when `recommended` had become `selected` and `comboSource` was removed —
  a silent `undefined` for the one caller class it told to relax. Also fixed the returned-report
  status list, documented `refreshMemoryTelemetry()` in the SystemInfo reference, added
  `resourceRegime` to the TypeScript reference, and corrected the "always fresh" claim for
  `getMemoryInfo()` on Windows.
- Filed two deferred findings as root `ISSUE-*.md` proposals rather than folding them into a patch:
  finalist starvation under the launch reserve, and regime isolation covering reproduction but not
  cross-cell score comparison. Subsequent deterministic reachability triage closed finalist
  starvation as not reproducible and archived the proposal without a scheduler change; the
  cross-regime score-comparison proposal remains open for separate validation.

**Release validation:** `prepublishOnly` passes with a clean build and 883/883 tests across 35
suites; the unconditional open-handle diagnostic run also passes. ESLint passes with 0 errors and
109 warnings, repository formatting and `git diff --check` pass, and the production dependency audit
reports 0 vulnerabilities. The v0.19.1 package dry-run contains 203 files.

**Release status:** Released. Tagged `v0.19.1`, published as a GitHub release, and published to npm;
it is the current supported version. The v0.19.0-to-v0.19.1 migration guide ships with it.

---

## v0.19.0: Adaptive LLM Runtime Calibration (2026-08-02)

- Replaced the omitted-`combos` generated ladder with a bounded cell-local adaptive strategy.
  Adaptive callers pass one or two comparable `profiles`; the policy searches each relevant
  context/SWA/KV cell at its own `gpuLayers` boundary, independently reproduces the selected exact
  configuration, and records a measured lower-layer fallback when evidence and budget permit.
- Retained singular `profile` plus non-empty `combos` as a caller-ordered, full-fidelity exact
  diagnostic strategy. The runtime validator now discriminates these modes before provisioning and
  gives targeted migration errors for the former singular-profile default call shape.
- Added globally anchored larger-context and f16 preference bands, explicit operational/memory/
  boundary evidence separation, conservative ambiguity and non-monotonicity handling, resource
  drift diagnostics, completion-only early-stop seams, prompt redaction, token-count reuse with
  per-launch `/props` checks, and fatal orphan protection. Adaptive MoE placement remains pinned;
  advanced MoE comparisons use exact combos.
- Added cell-count-scaled probe and wall-time budgets with finalist reserves, honest
  `budget-exhausted`/`no-viable-candidate` outcomes, strategy-discriminated monotonic progress, typed
  partial reports for abort/failure, and schema-v2 reports containing chronological fresh-launch
  probes, cell/profile states, preference resolution, cleanup, confidence, selected/provisional/
  fallback distinctions, and directly applicable exact start configs.
- Updated current README, LLM server/type reference, troubleshooting documentation, and resource
  orchestration cross-reference for the new contract. The v0.18 release record and migration
  documentation remain historical snapshots.
- Completed a three-reviewer final audit covering policy/statistics, lifecycle cleanup, and public
  contract/documentation consistency; all reported implementation defects have regression fixes.
- Completed Phase 6 hardware validation on the Windows CUDA / Gemma 4 12B IQ4_XS reference machine
  and fixed five defects that only live running exposed:
  - a cell was pruned on its interim low-layer reference because an unconverged bracket counted as a
    directly observed boundary, which contradicts the policy's explicit rule and abandoned a cell
    after one probe while reporting `complete`;
  - the first probe could be refused outright, because the frozen conservative estimate prices every
    planned request at the full request timeout and exceeded the default two-cell wall budget,
    returning a zero-probe report;
  - resource-drift snapshots mixed measurement regimes, since the Windows standby-aware reading is
    refreshed only by `detect()` and later snapshots silently fell back to `os.freemem()`, making a
    probe's own released mappings look like a 32-35% availability drop that scaled with host
    footprint and rejected the heaviest cells;
  - the drift reference never re-anchored, so one settled step change (a user opening a browser)
    invalidated every later probe for the rest of a run;
  - the adaptive early-stop cap reached `AbortSignal.timeout()` as a fractional value derived from
    `performance.now()` deltas, so healthy probes failed with a spurious `error` that consumed the
    point's ambiguity repeat, forced a one-layer step-down, and inverted a two-context product
    decision; integer-only unit fixtures could not surface it.
- Added `SystemInfo.refreshMemoryTelemetry()`, confirmed-step drift re-anchoring with per-probe
  `resourceRegime` tagging and same-regime reproduction, and documented the machine conditions a host
  application should ask users to maintain during a calibration.
- Live results (post-fix): a one-profile 12,288-token run completes in 4.9 minutes over 5 probes and
  a two-context 12,288 + 16,384 run completes in 4.4 minutes over 6 probes, both on default budgets
  and with no failed launch. Each reproduces its selection across independent fresh launches, and the
  two-context run resolves `largest-in-band`, selecting 16,384 at 2,830 ms. Both apply the selected
  exact `startConfig` to a normal manager start that verifies capacity and stops cleanly. Midpoint
  bisection remains covered by golden traces only: on this card the boundary sits adjacent to the
  physical ceiling, so it is reached by ceiling probe rather than by halving an interval.

**Breaking change:** `LlamaServerManager.calibrate()` only. The config is a discriminated union —
adaptive mode takes one or two `profiles` and no `combos`; exact diagnostic mode keeps the singular
`profile` plus non-empty caller-ordered `combos`. Callers on the v0.18 default wrap their `profile`
in `profiles: [ ... ]`; `combos` callers are unchanged. Reports are schema v2 and persisted v0.18
reports should be discarded rather than migrated. See `genai-electron-docs/migration-0-18-to-0-19.md`.

**Release validation:** `prepublishOnly` passes with a clean build and 881/881 tests across 35
suites; the unconditional open-handle diagnostic run also passes. Jest still reports its worker
force-exit warning after the successful plain run, as in prior releases. ESLint passes with 0 errors
and 109 warnings, repository formatting and `git diff --check` pass, the generated declarations
contain `refreshMemoryTelemetry` and `resourceRegime`, and the production dependency audit reports 0
vulnerabilities. The v0.19.0 package dry-run contains 203 files (1.2 MB unpacked).

**Release status:** Tagged `v0.19.0` with a published GitHub release, but superseded by v0.19.1
before npm publication and therefore never published to npm. Consumers upgrading from v0.18.x go
directly to v0.19.1; the v0.18.x-to-v0.19.0 migration guide still applies in full.

---

## v0.18.0: LLM Runtime Calibration (2026-07-31)

- Added `LlamaServerManager.calibrate()` / `isCalibrating()` for serial, lifecycle-neutral
  benchmarking of a bounded llama-server flag set at one exact total context and slot profile.
  Callers provide production workloads, may replace the generated core candidates, and receive
  per-workload samples, reproducibility identities, failure diagnostics, and a directly applicable
  but never auto-persisted recommendation.
- Added model-aware GPU/SWA/MoE candidate generation, caller-controlled optional KV comparison with
  a configurable precision window, strict `/props` capacity verification, controlled slot erase and
  shared-prefix bursts, abort/progress support, and fatal orphan protection after unconfirmed
  teardown. Normal lifecycle state and events remain unchanged during calibration.
- Added normalized sliding-window GGUF metadata, shared launch-argument/cache validation helpers,
  public calibration types/defaults, focused policy/runner/client/manager coverage, and public API
  documentation. The complete suite passes with 764/764 tests across 32 suites, including the
  open-handle diagnostic run; build and lint pass with zero errors.

**Live smoke:** The GUI-provisioned Windows CUDA b9860 binary and Gemma 4 12B model completed a
two-candidate shared-prefix sweep at exact total context 6,144 / one slot. Both runs returned
observable cache counts and cleaned up without lifecycle events or a remaining healthy server;
on this machine-specific one-sample workload, windowed SWA measured about 1,132 ms and full SWA
about 443 ms. A final pinned-binary parser smoke also confirmed the slot-erase acknowledgement,
`timings.cache_n` semantics, exact four-token output, and cleanup. These numbers are evidence for
the protocol only, not portable defaults. A subsequent normal manager `start()` with the resolved
full-SWA config reached healthy with the exact 6,144-token capacity, retained all applied flags,
and stopped cleanly; the existing orchestration test also verifies exact config restoration.

**Release validation:** `prepublishOnly` passes with a clean build and 764/764 tests across 32
suites; the earlier full open-handle diagnostic run also passes. ESLint passes with 0 errors and
75 warnings, repository formatting and `git diff --check` pass, and the production dependency
audit reports 0 vulnerabilities. The v0.18.0 package dry-run contains 195 files (165,757 bytes
packed; 849,425 bytes unpacked).

**Release status:** Published as v0.18.0 (tagged `v0.18.0`; live on npm).

---

## v0.17.0: Full-Size SWA Cache Control (2026-07-30)

- Added opt-in `LlamaServerConfig.swaFull`; `true` emits llama.cpp's `--swa-full` to preserve
  prompt-cache reuse on sliding-window-attention models, while false/unset preserve existing argv.
- Specialized `LlamaServerManager.start()` to accept `LlamaServerConfig`, making llama-specific
  fields type-safe in direct object literals as already documented.
- Documented that metadata-backed auto-sizing conservatively prices SWA layers as full-context and
  added regression coverage for heterogeneous Gemma-style cache dimensions. Automatic enablement,
  checkpoint controls, and raw argument passthrough remain out of scope.

**Release validation:** `prepublishOnly` passes with a clean build and 716/716 tests across 28
suites. Jest still reports its worker force-exit warning after the successful run. ESLint passes
with 0 errors and the existing 61 warnings, repository formatting and `git diff --check` pass,
the generated declarations contain the new public config/signature, and the production dependency
audit reports 0 vulnerabilities. The v0.17.0 package dry-run contains 171 files (135,963 bytes
packed; 694,703 bytes unpacked).

**Release status:** Published as v0.17.0 (tagged `v0.17.0`).

---

## v0.16.0: Preferred Context and Revisioned Llama Readiness (2026-07-29)

- Added `preferredContextSize` as an effective per-slot soft sizing target. It caps recommended KV
  allocation with the same granularity and multi-slot accounting as `maximumContextSize`, while
  allowing the running server to expose additional harmless capacity.
- Preserved hard `minimumContextSize` and `maximumContextSize` runtime enforcement. Validation now
  accepts minimum + preferred without a maximum, enforces minimum ≤ preferred ≤ maximum for fields
  present, and reports typed preferred-value/order/overflow diagnostics.
- Retained preferred policy through direct-spread recommendations, restart, auto-restart, and
  ResourceOrchestrator reload; updated public API documentation and regression coverage.
- Added a canonical llama-server `ready` event with a strict verified-capacity snapshot and a
  process-lifetime `serverGeneration`. Only successfully committed processes consume generations;
  `getInfo()` supports late reconciliation without conflating failed or stale startup attempts.
- Exposed effective parallel slots from `/props.total_slots` when available, otherwise the resolved
  configured count (default `1`). Initial start, explicit/automatic restart, and orchestrator
  restoration share the same readiness path with documented event ordering.

**Release validation:** `prepublishOnly` passes with a clean build and 714/714 tests across 28
suites; the open-handle verification run also passes. ESLint passes with 0 errors and the existing
61 warnings, repository formatting and `git diff --check` pass, and 284 focused tests pass across
the 5 affected suites. The v0.16.0 package dry-run contains 171 files, and the production
dependency audit reports 0 vulnerabilities.

**Release status:** Published as v0.16.0 (tagged `v0.16.0`).

---

## v0.15.0: Context Capacity Contract (2026-07-29)

- Added effective per-slot `minimumContextSize` / `maximumContextSize` constraints while retaining
  exact total `contextSize` behavior. Constraint-aware sizing preserves the normal recommendation
  when possible and otherwise searches full, MoE, partial, and CPU placement with raw VRAM/RAM
  feasibility, multi-slot KV accounting, native-model limits, and typed diagnostics.
- Added package-root `ContextConstraintError` and typed reason/stage/details exports. Valid but
  unsatisfiable minima continue to use `InsufficientResourcesError` with context diagnostics.
- `LlamaServerManager.start()` now requires post-health `GET /props` capacity discovery before
  entering `running`. `ServerInfo` separates configured total context from verified effective
  per-slot context; ranged starts reject runtime violations and preserve the contract across
  restart, crash auto-restart, and ResourceOrchestrator reload.
- Updated public sizing, server, TypeScript, integration, and troubleshooting documentation,
  including the v0.14.x-to-v0.15.0 migration guide.

**Release validation:** `prepublishOnly` passes (clean build and 701/701 tests across 28 suites);
the open-handle verification run also passes. Lint passes with 0 errors and the existing 61
warnings, repository formatting and `git diff --check` pass, and the generated declarations/public
exports are present. The 0.15.0 package dry-run contains 171 files, and the production dependency
audit reports 0 vulnerabilities. A live smoke against the healthy GUI-provisioned Gemma 4 12B
server confirmed the 6,144-context/one-slot `/props` result satisfies a 4,096–8,192 range, while a
deliberate two-slot expectation returns typed `runtime-slots-mismatch` diagnostics.

**Release status:** Published as v0.15.0.

---

## v0.14.0: Binary Provisioning Robustness (2026-07-27)

- Moved ZIP parsing/inflation for both binary and dependency archives into an
  inline worker thread. `'binary-progress'` now reports ZIP entry counters and
  extraction percentages while Electron's main event loop remains responsive.
- Added atomic `.deps.json` manifests keyed by dependency checksum. Matching
  installed dependencies are materialized into clean staging without another
  download or inflation, including when only the upstream release URL changed.
- Hardened interrupted provisioning: stale variant staging is removed first,
  and complete main/dependency archives are reused only after SHA-256
  verification. HTTP range resume for `.partial` files remains deferred.
- Phase-2 diffusion validation now uses the same resolved CPU-offload and
  diffusion-flash-attention flags as production generation. GPU diagnostics are
  line-anchored to retain real backend errors without rejecting prose mentions.
- Initialized llama and diffusion log managers before provisioning, preserving
  the complete BinaryManager log on both successful starts and failures.
- Guarded concurrent starts from sharing provisioning paths and reject any
  main-archive path that collides with a dependency-owned file before candidate
  installation or manifest commit.
- Folded in the final lifecycle follow-ups: validated installed binaries clean
  leftover main archives/staging before returning while preserving any
  unmanifested dependency archive as a recovery copy, and a
  real-filesystem cross-instance regression now exercises ZIP extraction,
  atomic manifest persistence, URL-independent checksum reuse, and dependency
  staging beside the candidate on the incident platform.

**Release validation:** `prepublishOnly` passes (clean build plus 634/634 tests
across 26 suites); mandatory implementation double-check found no acceptance
blockers and its two medium-risk findings were fixed with regressions; 215/215
original focused tests, 58/58 follow-up focused tests, and the full suite pass
with open-handle detection; repository formatting passes; lint passes with 0
errors (61 existing warnings); generated runtime/declarations and the 163-file
`genai-electron@0.14.0` npm package dry run were inspected; `git diff --check`
passes.
The final follow-up double-check identified the install-before-manifest recovery
window; the corrected manifest-aware cleanup policy and its regressions passed
re-review with no remaining blocker.

**Release status:** Published as v0.14.0 (tagged `v0.14.0`).

---

## v0.13.0: Reproducible Downloads, Artifact License Provenance, and sd.cpp Refresh (2026-07-26)

**Release validation:** `prepublishOnly` passed (clean build plus 604/604 tests across 25 suites);
lint passed with 0 errors (61 existing warnings); repository-wide formatting passed; the production
dependency audit reported 0 vulnerabilities; the electron-control-panel production build passed;
generated declarations/runtime output and package metadata were inspected; `git diff --check`
passed; and the npm package dry run contained the expected 163 files as
`genai-electron@0.13.0`.

### Artifact license provenance passthrough (2026-07-26)

- Added package-root `ArtifactProvenance` and optional `provenance` fields on `DownloadConfig`,
  `DiffusionComponentDownload`, `ModelInfo`, and `DiffusionComponentInfo`.
- Persisted caller-supplied license-declaration context for single-file, sharded, and
  multi-component downloads. Multi-component primary metadata uses independent top-level and
  `diffusion_model` copies; additional components receive only their own declarations.
- Preserved configuration-record semantics for shared physical files: every model variant records
  the declaration supplied for that configuration even when an existing component is reused
  without another GET.
- Kept the package policy-free. It does not validate, normalize, interpret, compare, fetch, or
  branch on declaration contents, and omission remains compatible with legacy metadata.
- Added manager, storage JSON round-trip, and real local HTTP integration coverage for opaque field
  preservation, omission, copy isolation, non-inheritance, sharded storage, metadata refresh, and
  independently declared shared-file variants.

**Validation:** 124/124 focused tests across the three affected unit/integration suites; clean
library build; lint with 0 errors (61 existing warnings); touched-file formatting; 604/604 full
tests across 25 suites; electron-control-panel production build; generated declaration/runtime
inspection; `git diff --check`; and the 163-file package dry run.

**Release status:** Included in the v0.13.0 release preparation.

---

### stable-diffusion.cpp `master-782-b290693` refresh (2026-07-26)

- **Binary pin `master-746-2574f59` → `master-782-b290693`** (36 upstream commits;
  release published 2026-07-16). Updated the Metal, Windows CUDA/Vulkan/CPU, and Linux
  Vulkan/CPU asset URLs and SHA-256 checksums from the official GitHub release API. The Windows
  CUDA runtime dependency is byte-identical; its URL moves to the new tag while its digest remains
  `fe203668…f38d`.
- Preserved the existing variant priority/fallback policy. Upstream now publishes ROCm variants,
  but genai-electron still lacks the AMD/ROCm capability detection needed to select them safely, so
  they are not added by this pin-only refresh.
- Audited the upstream source delta: every component, generation, optimization, and short-form flag
  genai-electron emits remains accepted. The Flux 2 component/VAE command shape is unchanged, as
  are the progress-parser's sampling and decoding literals. At the exact new commit,
  `docs/flux2.md` still lists `black-forest-labs/FLUX.2-small-decoder` /
  `full_encoder_small_decoder.safetensors` as an alternative VAE option.
- Upstream now marks `--clip-on-cpu` and `--vae-on-cpu` deprecated in favor of `--backend`, but both
  remain functional. genai-electron keeps the established flags in this batch to avoid changing
  offload semantics during a binary refresh.
- Deliberately did **not** expose the new `dpm++2m_sde` / `dpm++2m_sde_bt` samplers: the pinned
  source adds the enum/CLI names without adding their entries to `sampling_methods_str`. A live
  Brownian-tree run therefore indexed past that display-name array and logged the adjacent
  `"cuda"` string. The generated image was correct, but the out-of-bounds read is undefined
  behavior; keep these methods out of the typed API/UI until upstream fixes the table.
- Added a binary-default invariant test so every configured sd.cpp asset/dependency must share the
  configured release tag and carry a 64-character lowercase SHA-256 pin.

**Live CUDA smoke (RTX 4060 Laptop 8 GB):** the 362 MB Windows CUDA asset matched the official
`bc7aa2…8a02` digest exactly and passed `sd-cli --help`. Reused the existing byte-identical CUDA
runtime in an isolated `C:\tmp` directory, leaving the control-panel cache untouched. Flux 2 Klein
Q4_0 with Qwen3-4B Q4_0 + `flux2-vae.safetensors` generated a visually inspected, prompt-correct
red cube at 512²/4-step Euler in 6.86 s. A second run with all three offload flags generated a
visually inspected, prompt-correct blue sphere (36.61 s); both outputs were real PNGs, not gray,
blank, or noise. CUDA initialization and the parser's `sampling using` / `generating image:` /
`decoding 1 latents` / `decode_first_stage completed` transitions were present.

**Validation:** clean library build, lint (0 errors; existing warnings), touched-file formatting,
595/595 tests across 25 suites, electron-control-panel production build, generated
runtime/declaration pin smoke, `git diff --check`, and the 163-file package dry run pass.

**Release status:** Included in v0.13.0. The exact old → new sd.cpp pin must remain explicit in the
GitHub release notes so downstream consumers know to re-verify model/VAE compatibility.

---

### Hugging Face revision support and download provenance (2026-07-26)

- Canonicalized structured Hugging Face URLs: repository-relative file paths retain nested `/`
  separators, each path segment is encoded safely, and callers can select a branch, tag, or commit
  through the new optional `revision` field (default `main`).
- `parseHuggingFaceURL()` now returns decoded `{ repo, revision, file }` data and remains compatible
  with legacy generated URLs that encoded nested file separators as `%2F`.
- Persisted the effective Hugging Face revision for single-file, multi-shard, and multi-component
  downloads. Derived bare shard filenames inherit the primary revision.
- Added normalized `source` locators to every newly written diffusion component, including the
  primary `diffusion_model`; reused shared files record the current model configuration's locator.
- The public changes are additive: two-argument URL-helper calls still default to `main`, input
  revision fields are optional, and legacy component metadata without `source` remains valid.
- Closed the issue's `%2F` severity question with downstream range-request evidence and documented
  the maintainer rule that every future sd.cpp pin change must be explicit in release notes.

**Validation:** clean build, lint (0 errors; existing warnings), touched-file formatting, 595/595
tests across 25 suites, generated runtime/declaration smoke, and the 163-file package dry run pass.
Release preparation subsequently brought the repository-wide formatting check to a clean pass.

**Release status:** Included in the v0.13.0 release preparation.

---

## v0.12.1: Archive Dependency Security and Tooling Hardening (2026-07-25)

### Archive dependency security hardening (2026-07-25)

- Raised `adm-zip` to `^0.6.0` to prevent crafted ZIP entries from triggering excessive
  uncompressed-size allocation during extraction.
- Raised `tar` to `^7.5.22` and regenerated the dependency lockfile with patched archive
  resolutions.
- Removed `@types/adm-zip`; `adm-zip` now supplies the TypeScript declarations used by the build.
- Added real temporary-directory integration coverage for ZIP and `.tar.gz` extraction, including
  nested binary discovery and content verification.

### ESLint 10 development tooling migration (2026-07-25)

- Upgraded ESLint and `@eslint/js` to v10, `typescript-eslint` to v8.65, and
  `eslint-config-prettier` to v10. The existing flat configuration required no structural change.
- Accepted ESLint 10's new recommended `no-useless-assignment` behavior and removed four dead
  initial assignments without changing runtime logic.
- Refreshed Jest and `ts-jest` to their latest compatible releases; avoided the unsafe
  `npm audit fix --force` proposal, which would downgrade the test stack to incompatible majors.
- ESLint 10 development commands require Node 22.13 or newer; the published runtime engine remains
  Node 22 or newer.
- The production audit is clean. The remaining full-audit findings are development-only and come
  from Jest's current `glob`/`minimatch` dependency chain.
- Corrected the npm author/repository/homepage metadata and contributor setup links to reference
  the canonical `lacerbi/genai-electron` repository.

**Validation:** prepublish hook passed (clean build + 570/570 tests), lint and formatting passed,
production audit reports zero vulnerabilities, clean-install dry run passed, and
`npm pack --dry-run` validated the 163-file package payload.

**Release status:** v0.12.1 published to npm with a GitHub Release (2026-07-25).

---

## v0.12.0: Calibration Mirrors Production Generation Params (breaking `calibrate()` change) (2026-07-04)

**Problem:** `calibrate()` let the compute-shaping generation params default individually, so a
partial call silently diverged from production. In particular `cfgScale` defaulted to *omitted →
sd.cpp default (> 1)*, which enables classifier-free guidance = **two model passes per step**. A
downstream app (palimpsest) benchmarked Flux Klein without passing `cfgScale`, so every calibration
generation did ~2× the diffusion work of its real generations (`cfgScale: 1`, guidance-distilled) —
inflating all times and **inverting the offload ranking** (offload-on measured ~16 s in the sweep
vs ~8 s in real use; the sweep then recommended the offload-off combo). Root-caused from the app's
own logs: identical model/size/steps/threads/sampler/flags, only sampling time doubled (10.2 s vs
5.1 s), load/decode identical → the classifier-free-guidance signature.

**Fix (breaking):** the compute-shaping params are no longer individually defaultable —
`DiffusionCalibrationConfig` now takes them as a required unit:
- New required `sizes: CalibrationSize[]` (was optional, defaulted to 768²) and required
  `generation: DiffusionCalibrationGeneration` (`{ steps, cfgScale, sampler }` required, optional
  `threads`/`batchSize`). Removed the flat `steps`/`cfgScale`/`sampler`/`threads`/`batchSize` fields.
- New exported type `DiffusionCalibrationGeneration`.
- `DiffusionCalibrationReport` gains `cfgScale` (methodology echo alongside `steps`/`sampler`).
- `DIFFUSION_CALIBRATION_DEFAULTS` drops `sizes`/`steps`/`sampler` (caller-supplied now).

**Migration:** wrap the old flat fields in `generation` / `sizes`, and **pass your production
`cfgScale`** (e.g. `1` for Flux Klein / SDXL-Lightning/Turbo; 5–8 for standard models):
`calibrate({ modelId, sizes: [...], generation: { steps, cfgScale, sampler } })`.

**Files:** `src/types/images.ts`, `src/types/index.ts`, `src/index.ts`, `src/config/defaults.ts`,
`src/managers/DiffusionServerManager.ts`, `tests/unit/diffusion-calibration.test.ts` (helper +
`cfgScale` echo assertion), example app (`ipc-handlers`, `DiffusionServerControl`, `renderer/types/api`),
docs (`image-generation`, `typescript-reference`, `migration-0-11-to-0-12.md`, docs index). Downstream
palimpsest call site tracked in that repo's `ISSUE-diffusion-calibration-cfgscale.md`.

**Build:** ✅ 0 TypeScript errors / 566/566 tests passing (22 suites); example app typechecks clean.

**Released 2026-07-04 as v0.12.0.** Breaking change scoped to `calibrate()` (added in v0.11.0);
see `genai-electron-docs/migration-0-11-to-0-12.md`.

---

## Completed Phases

### Phase 1: MVP - LLM Support ✅ (2025-10-16)

**Core Features:**
- SystemInfo: Hardware detection (CPU, RAM, GPU, VRAM), intelligent recommendations
- ModelManager: Download GGUF models from HuggingFace/URLs, storage management, checksums
- LlamaServerManager: Start/stop llama-server processes, auto-configuration, health monitoring
- Binary Management: Automatic download and variant testing for llama.cpp binaries
- Reasoning Support: Automatic detection for reasoning-capable models (Qwen3, DeepSeek-R1, GPT-OSS)

**Deliverables:**
- Core library with comprehensive test coverage
- electron-control-panel example app (System Info, Models, LLM Server tabs)
- Complete documentation (README.md, genai-electron-docs/, docs/SETUP.md)

**Detailed Progress:** See `docs/dev/phase1/` for complete Phase 1 planning and logs

### Phase 2: Image Generation ✅ (2025-10-19)

**Core Features:**
- DiffusionServerManager: HTTP wrapper for stable-diffusion.cpp with on-demand spawning
- Multi-stage progress tracking: Loading → Diffusion → Decoding with self-calibrating estimates
- ResourceOrchestrator: Automatic LLM offload/reload when RAM/VRAM constrained
- Binary Management: CUDA dependency handling, variant testing with real functionality tests
- GGUF Integration: Pre-download metadata extraction, accurate layer counts, generic architecture support

**Deliverables:**
- DiffusionServerManager + ResourceOrchestrator (fully tested)
- electron-control-panel enhancements (Diffusion Server, Resource Monitor tabs, GGUF Info modal)
- Automatic resource orchestration (prevents system crashes)
- Cross-platform CI/CD with GitHub Actions
- ServerManager refactoring (eliminated ~100+ lines of duplication)

**Detailed Progress:** See `docs/dev/phase2/` for complete Phase 2 planning, logs, and app development details

### Phase 2.5: Async Image Generation API ✅ (2025-10-23)

**Core Features:**
- Async polling pattern for image generation (POST returns ID, GET polls status/progress)
- Batch generation support with `count` parameter (1-5 images per request)
- GenerationRegistry for in-memory state management with TTL cleanup
- Progress tracking for batched operations (currentImage/totalImages fields)
- Sequential batch generation with automatic seed incrementation

**Deliverables:**
- GenerationRegistry class with automatic cleanup (configurable TTL)
- Refactored HTTP endpoints (breaking change from synchronous to async)
- HTTP endpoints preserve ResourceOrchestrator integration (automatic LLM offload)
- 27 comprehensive unit tests for GenerationRegistry
- Updated type definitions (GenerationStatus, GenerationState, batch progress fields)
- Exported utilities (generateId) and new types

**Technical Details:**
- Breaking API change: `/v1/images/generations` POST now returns `{id, status, createdAt}` immediately
- New endpoint: `GET /v1/images/generations/:id` for polling status/progress/result
- Registry TTL: 5 minutes default (configurable via `IMAGE_RESULT_TTL_MS` env var)
- Cleanup interval: 1 minute default (configurable via `IMAGE_CLEANUP_INTERVAL_MS` env var)
- Batch generation: Sequential execution with overall progress calculation
- Error codes: SERVER_BUSY, NOT_FOUND, INVALID_REQUEST, BACKEND_ERROR, IO_ERROR

**Migration Impact:**
- HTTP clients must migrate from blocking pattern to polling pattern
- Example app will need updates to use async API
- Backward compatibility: None (intentional breaking change for better UX)

### Phase 2.6: genai-lite Integration ✅ (2025-10-23)

**Core Changes:**
- Migrated electron-control-panel to use genai-lite 0.5.1 ImageService API
- Image generation now uses genai-electron-images provider (replaces direct genai-electron calls)
- LLM operations continue using LLMService with llamacpp provider
- Removed unused `resources:orchestrateGeneration` handler (legacy code cleanup)

**Deliverables:**
- Example app demonstrates best practice architecture pattern
- Clean separation: genai-lite for unified API layer, genai-electron for runtime infrastructure
- All AI operations (LLM + image generation) now go through genai-lite
- Reduced API surface by removing redundant code paths

### Phase 3 Prep: Library Extraction Phase 1 ✅ COMPLETE (2025-10-23)

**Goal:** Extract reusable patterns from electron-control-panel into genai-electron library (following LIBRARY-EXTRACTION-PLAN.md)

#### Part 1: Type Consolidation & Structured Logs

**Completed Tasks:**

1. ✅ **Type Consolidation**
   - Exported `SavedLLMState` type from `ResourceOrchestrator.ts` (was internal interface)
   - Added `SavedLLMState` to `src/index.ts` exports
   - Updated `examples/electron-control-panel/renderer/types/api.ts` to import types from genai-electron library
   - App now uses library types instead of duplicates (eliminates type drift)
   - Clear separation: Library types vs app-specific adaptations documented

2. ✅ **Structured Logs API**
   - Added `getStructuredLogs(limit?: number): Promise<LogEntry[]>` method to `ServerManager` base class
   - Automatically inherited by `LlamaServerManager` and `DiffusionServerManager`
   - Parses raw log strings into structured `LogEntry` objects (timestamp, level, message)
   - Fallback handling for malformed log entries
   - Updated example app IPC handlers (`server:logs`, `diffusion:logs`) to use new API
   - Removed manual `LogManager.parseEntry()` calls from app code (now handled by library)
   - Removed unused `LogManager` import from `ipc-handlers.ts`

3. ✅ **Unit Tests (Part 1)**
   - Created comprehensive test suite: `tests/unit/structured-logs.test.ts`
   - Tests for both `LlamaServerManager` and `DiffusionServerManager`
   - Tests for `LogManager.parseEntry()` static method
   - Coverage: Well-formed logs, malformed logs with fallback, limit parameter, error handling
   - Total: 14 test cases covering all scenarios

**Part 1 Files Modified:**
- `src/managers/ResourceOrchestrator.ts` - Exported SavedLLMState interface
- `src/managers/ServerManager.ts` - Added getStructuredLogs() method
- `src/index.ts` - Added SavedLLMState type export
- `examples/electron-control-panel/renderer/types/api.ts` - Import library types
- `examples/electron-control-panel/main/ipc-handlers.ts` - Use getStructuredLogs() API
- `tests/unit/structured-logs.test.ts` - New comprehensive test suite (14 tests)

#### Part 2: Lifecycle & Error Helpers

**Completed Tasks:**

1. ✅ **Lifecycle Helper**
   - Added `attachAppLifecycle(app, managers)` utility in `src/utils/electron-lifecycle.ts`
   - Automatic graceful shutdown with server cleanup on app quit
   - Registers `before-quit` listener and stops all running servers
   - Supports both LLM and diffusion servers (optional parameters)
   - Updated example app `main/index.ts` to use helper (removed manual cleanup)
   - Removed `cleanupServers()` function from `main/genai-api.ts` (now in library)

2. ✅ **Error Normalization Helper**
   - Added `formatErrorForUI(error)` utility in `src/utils/error-helpers.ts`
   - Converts all 8 library error classes to structured `UIErrorFormat` objects
   - Returns: `{ code, title, message, remediation }` for every error
   - Maps unknown errors to safe fallback format
   - Updated example app `main/ipc-handlers.ts` to use helper
   - Removed brittle substring matching on error messages
   - Exported `UIErrorFormat` type from `src/index.ts`

3. ✅ **Unit Tests (Part 2)**
   - Created `tests/unit/electron-lifecycle.test.ts` - 11 test cases
     - Tests app quit handling, server cleanup, error handling
     - Tests with/without servers provided, mixed server states
   - Created `tests/unit/error-helpers.test.ts` - 22 test cases
     - Tests all 8 error class mappings with proper codes/titles/messages
     - Tests unknown errors, null/undefined, Error objects
     - Tests remediation suggestions from error details

**Part 2 Files Modified:**
- `src/utils/electron-lifecycle.ts` - New lifecycle helper (90 lines)
- `src/utils/error-helpers.ts` - New error formatter (225 lines)
- `src/index.ts` - Export new utilities and UIErrorFormat type
- `examples/electron-control-panel/main/index.ts` - Use attachAppLifecycle
- `examples/electron-control-panel/main/genai-api.ts` - Remove cleanupServers function
- `examples/electron-control-panel/main/ipc-handlers.ts` - Use formatErrorForUI
- `tests/unit/electron-lifecycle.test.ts` - New test suite (11 tests)
- `tests/unit/error-helpers.test.ts` - New test suite (22 tests)

**Build Status:**
- ✅ Library builds successfully (0 TypeScript errors)
- ✅ All 320 tests pass (287 existing + 33 new)
- ✅ 16 test suites, all passing
- ✅ Example app builds successfully

**Overall Impact:**

**All 4 "Move now" items from LIBRARY-EXTRACTION-PLAN.md complete:**
1. ✅ Type Consolidation (use existing exports)
2. ✅ Structured Logs API (additive method)
3. ✅ Lifecycle/Cleanup Helper (optional utility)
4. ✅ Error Normalization Helper (UI-friendly formatting)

**Benefits Delivered:**
- Reduces app code by ~27 lines
- Eliminates brittle error substring matching
- Consistent error handling across all apps
- One-line lifecycle setup with `attachAppLifecycle()`
- Type safety improved (library is source of truth)
- Reduced code duplication between library and apps
- No breaking changes to existing APIs

---

## Key Features Delivered

- ✅ **System Capability Detection** - Automatic hardware detection with intelligent recommendations
- ✅ **Model Management** - Download GGUF models with pre-download validation and metadata extraction
- ✅ **LLM Server Lifecycle** - Start/stop llama-server with auto-configuration and health monitoring
- ✅ **Image Generation** - Local image generation via stable-diffusion.cpp with progress tracking
- ✅ **Resource Orchestration** - Automatic LLM offload/reload when resources constrained (prevents crashes)
- ✅ **Binary Management** - Automatic variant testing (CUDA → Vulkan → CPU) with dependency handling
- ✅ **GGUF Metadata** - Extract accurate model info (layer count, context length) from any architecture
- ✅ **Reasoning Models** - Automatic detection and configuration for reasoning-capable models
- ✅ **Production Example** - Full-featured electron-control-panel demonstrating all capabilities

---

## Architectural Decisions

Key design decisions that inform future development:

**1. Transparent Resource Orchestration**
- `DiffusionServerManager.generateImage()` automatically uses ResourceOrchestrator when initialized with `llamaServer`
- Users don't choose between "safe" and "unsafe" APIs - orchestration happens automatically
- Prevents system crashes from OOM without requiring orchestration knowledge

**2. Configurable Metadata Fetch Strategies**
- Default: `'local-remote'` (tries local file first, auto-fallback to remote if corruption detected)
- Rationale: Some GGUF files trigger parsing errors locally; resilient fallback maintains speed + reliability
- Options: `'local-only'` (fastest), `'remote-only'` (authoritative), `'remote-local'` (prioritize authoritative)

**3. Binary Validation Caching**
- First start: Full validation (2-10s), results cached with SHA256 checksum
- Subsequent starts: Checksum verification only (0.5s) - 4-20x faster
- Auto re-validation on binary modification, manual `forceValidation` flag for driver updates

**4. Generic GGUF Architecture Support**
- `getArchField()` helper dynamically constructs field paths: `${architecture}.${fieldPath}`
- Supports ANY architecture (llama, gemma3, qwen3, mistral, phi, mamba, gpt2, falcon, future models)
- Replaces hardcoded extraction functions - future-proof design

**5. Real-Time Memory Checks with Strategic Caching**
- Dynamic data (available RAM): Always use real-time `getMemoryInfo()`
- Static data (CPU cores, GPU specs): Use 60-second cache from `detect()`
- Cache invalidation: Automatic after server start/stop to reflect memory state changes
- Prevents false "Insufficient RAM" errors when loading models sequentially

---

## Key Achievements

### Test Infrastructure
- **246/246 tests passing** (100% pass rate) across 12 test suites
- **Jest 30 + ESM**: Clean exit, no warnings, no memory leaks
- **Fast execution**: ~3.5 seconds for full test suite
- **Comprehensive coverage**: Unit tests for all managers, integration tests for workflows

### Cross-Platform Compatibility
- **Windows, macOS, Linux**: All npm scripts work across platforms (cross-env, rimraf)
- **Binary variant testing**: Automatic fallback (CUDA → Vulkan → CPU) with real functionality tests
- **GitHub Actions CI/CD**: Automated testing on all platforms, code quality checks, security audit

### Production Readiness
- **Zero TypeScript errors**: Strict mode compilation, full type safety
- **Minimal runtime dependencies**: Two external packages (`@huggingface/gguf`, `tar`); the pinned
  adm-zip implementation is embedded in the self-contained ZIP worker and everything else uses
  Node.js built-ins
- **Comprehensive documentation**: API reference, setup guide, architecture docs, examples
- **Example application**: Full-featured electron-control-panel demonstrating all features

---

## Documentation References

- **Phase 1 Details:** `docs/dev/phase1/` - Complete planning, logs, and implementation notes
- **Phase 2 Details:** `docs/dev/phase2/` - Complete planning, logs, app development, and issue resolution
- **Testing Guide:** `docs/dev/ESM-TESTING-GUIDE.md` - ESM mocking patterns and best practices
- **Refactoring Analysis:** `docs/dev/REFACTORING-ANALYSIS.md` - ServerManager refactoring journey
- **User Documentation:** `genai-electron-docs/` - Complete API documentation (11 modular files)
- **Setup Guide:** `docs/SETUP.md` - Development environment setup for all platforms
- **Architecture:** `DESIGN.md` - Complete architecture and design document with all 5 phases

---

## Next Steps: Phase 3 - Production Core

### Immediate Priorities

**Testing & Validation:** ✅ **COMPLETE**
- ✅ Real workload testing complete (LLM, image generation, various combinations)
- ✅ Tested with genai-electron example app and genai-lite based apps
- ✅ Resource orchestration validated (LLM offload/reload during image generation)
- ✅ Example code verified working
- ✅ Cross-platform: Windows/WSL tested locally, GitHub CI validates Ubuntu/macOS
- 🔄 Ready for pull request (pending further review)

**Documentation:**
- Review and update SETUP.md for clarity
- Ensure all examples in README.md are current
- Maintain genai-electron-docs/ with Phase 2 features

**Maintenance (noticed 2026-07-03, during the genai-lite 0.11 pairing update):**
- `examples/electron-control-panel` has pre-existing `npm audit` findings in its
  dev tooling (electron ≤ 39.8.4, tar ≤ 7.5.15, brace-expansion < 1.1.13) —
  unrelated to genai-lite; run `npm audit fix` there and bump electron/forge
  when convenient

### Phase 3 Planned Features

**Enhanced Download Management:**
- Resume interrupted downloads (partial file support)
- Enhanced SHA256 checksum verification (progress reporting)
- Advanced cancellation API (pause/resume)
- Multi-model queue management (sequential downloads with prioritization)

**HuggingFace Hub Integration:**
- Direct HuggingFace API integration (browse models, search, filter)
- Model recommendations based on system capabilities
- Automatic checksum fetching from HuggingFace

**Improved Model Management:**
- Model update detection (notify when newer versions available)
- Model categories and tagging system
- Import/export model configurations

### Phase 4 Outlook - Production Polish

**Advanced Server Management:**
- Auto-restart on crash with configurable retry logic
- Log rotation with size limits and archival
- Port conflict detection and auto-resolution
- Advanced health monitoring with metrics collection

**Storage Configuration:**
- Shared storage configuration (multiple apps sharing models)
- Custom storage locations (user-specified directories)
- Storage quotas and cleanup strategies
- Model deduplication across apps

**Developer Experience:**
- Improved error messages with actionable suggestions
- Debug mode with verbose logging
- Performance profiling and optimization tools
- Migration utilities for model metadata updates

---

## Current Focus

**Phase 3 Prep: Library Extraction Phase 1 ✅ COMPLETE (2025-10-23)**

**Summary:**
- **All 4 "Move now" items complete** - Type consolidation, structured logs, lifecycle helper, error normalization
- **No breaking changes** - All changes are additive and backward compatible
- **Library builds clean** - 0 TypeScript errors
- **All tests pass** - 320/320 (100% pass rate) across 16 suites
- **Example app updated** - Uses all new library utilities
- **Type safety improved** - Library is source of truth for types

**Completed in 2 Parts:**

**Part 1 (Commit 7d59f9c):**
1. ✅ Type Consolidation (SavedLLMState exported, app using library types)
2. ✅ Structured Logs API (getStructuredLogs() added to ServerManager)
3. ✅ Unit tests (14 test cases)

**Part 2 (Commit a16f264):**
1. ✅ Lifecycle Helper (attachAppLifecycle() for automatic cleanup)
2. ✅ Error Normalization Helper (formatErrorForUI() for consistent error handling)
3. ✅ Unit tests (33 test cases: 11 lifecycle + 22 error formatting)

**Files Modified (14 total):**
- Library: 6 files (2 new utilities, 3 updated managers, index.ts)
- Example app: 5 files (main/index.ts, genai-api.ts, ipc-handlers.ts, types/api.ts, updated usage)
- Tests: 3 files (3 new comprehensive test suites)

**Benefits Delivered:**
- Reduced app code by ~27 lines
- Eliminates brittle error substring matching
- One-line lifecycle setup
- Consistent error format across all apps
- Better developer experience
- Foundation for future extractions

**Next Steps:**
- Consider Phase 3 proper (download resume/cancel, HuggingFace Hub, etc.)

---

## Documentation Restructuring ✅ COMPLETE (2025-10-24)

**Goal:** Transform documentation from large scattered files into a portable, modular `genai-electron-docs/` folder.

**Completed Phases:**

**Phase 1:** Created 11 modular documentation files in `genai-electron-docs/`
- index.md, installation-and-setup.md, system-detection.md, model-management.md
- llm-server.md, image-generation.md, resource-orchestration.md
- integration-guide.md, typescript-reference.md, troubleshooting.md, example-control-panel.md

**Phase 2:** Content trimming and verification
- Removed bloat and verbose prose from all files
- Verified all technical details against codebase

**Phase 3:** Cross-file consistency and verification
- Verified all examples work, all links valid, all APIs documented
- Added missing utility types to typescript-reference.md
- Total: 14,998 words (12.3% reduction from baseline)

**Phase 4:** Finalization
- Added missing utilities documentation (GGUF parsers, generateId, platform/file utils)
- Deleted docs/API.md (3,690 lines) - all essential content preserved
- Updated table of contents in modified files
- Net project reduction: ~10,755 words

**Result:**
- ✅ 11 modular, self-contained documentation files
- ✅ All APIs, types, examples, and utilities documented
- ✅ No broken links, consistent terminology
- ✅ Production-ready documentation structure

For detailed planning: `docs/dev/2025-10-23-documentation-restructure-plan.md`

---

## Multi-Component Diffusion Model Support (2026-02-16)

**Goal:** Support diffusion models composed of multiple separate files (Flux 2 Klein, SDXL split) instead of only monolithic single-file models.

**Core Features:**
- New type system: `DiffusionComponentRole`, `DiffusionComponentInfo`, `DiffusionModelComponents`, `DiffusionComponentDownload`
- Multi-file download flow with aggregate progress tracking (smooth 0→100% across all components)
- Per-model subdirectory storage for multi-component models (flat layout preserved for single-file)
- Component-aware CLI arg building (`--diffusion-model`, `--llm`, `--vae`, etc.)
- Auto-detection of `--offload-to-cpu` (model footprint > 85% VRAM) and `--diffusion-fa` (Flux 2 architecture)
- Multi-component delete and integrity verification in StorageManager
- New config fields: `offloadToCpu`, `diffusionFlashAttention` (three-state: undefined/true/false)
- Backwards-compatible: single-file models work exactly as before

**Target Architectures:**
- Flux 2 Klein: `--diffusion-model` + `--llm` (Qwen3-4B) + `--vae` (3 files, ~7-9 GB)
- SDXL Split: `--diffusion-model` + `--clip_l` + `--clip_g` + `--vae` (4 files, ~7 GB)

**Files Modified:**
- `src/types/models.ts` — 4 new types, extended `ModelInfo` and `DownloadConfig`
- `src/types/images.ts` — 2 new fields on `DiffusionServerConfig`
- `src/config/defaults.ts` — `DIFFUSION_COMPONENT_FLAGS`, `DIFFUSION_COMPONENT_ORDER`
- `src/config/paths.ts` — `getModelDirectory()` helper
- `src/managers/ModelManager.ts` — `downloadMultiComponentModel()` with aggregate progress
- `src/managers/StorageManager.ts` — Multi-component delete and verify
- `src/managers/DiffusionServerManager.ts` — Per-component CLI args, new optimization flags
- `src/index.ts` — New exports (types, constants, utilities)
- Tests: 22 new test cases across 4 test suites
- Documentation: typescript-reference, model-management, image-generation, DESIGN.md updated

**Build Status:**
- ✅ 0 TypeScript errors
- ✅ 403/403 tests passing (357 existing + 46 new)

---

## Async LLM Reload in ResourceOrchestrator (2026-02-12)

**Problem:** After image generation completed, the image result was blocked for 10-30s while the LLM server reloaded. This caused a visible "silent gap" in the UI between progress reaching 100% and the image appearing.

**Fix:** `orchestrateImageGeneration()` now returns the image result immediately after generation completes. The LLM reload runs asynchronously in the background (fire-and-forget). A new `waitForReload()` public method allows callers to explicitly wait for the reload if needed.

**Behavioral change:** The promise returned by `orchestrateImageGeneration()` now resolves ~10-30s earlier. The LLM may not yet be running when the promise resolves. Callers that need the LLM should use `waitForReload()` or check `llamaServer.isRunning()` before making inference calls.

**Files modified:**
- `src/managers/ResourceOrchestrator.ts` — async reload with `pendingReload` field, `waitForReload()` method
- `tests/unit/ResourceOrchestrator.test.ts` — updated 9 tests, added 1 new concurrency guard test (19 total)
- `genai-electron-docs/resource-orchestration.md` — documented async behavior and new API

---

For detailed historical information:
- Phase 2 app development: `docs/dev/phase2/PHASE2-APP-PROGRESS.md`
- Library extraction plan: `docs/dev/2025-10-23-library-extraction-plan.md`
- Documentation restructure: `docs/dev/2025-10-23-documentation-restructure-plan.md`

---

## v0.6.0: Local-Server Launch Contract, Multi-Shard Models & Reliability (2026-07-03)

**Goal:** Port gmbench's battle-tested llama-server knowledge into the library and pair with genai-lite v0.9.0 (reasoning toggle needs an always-`--jinja` server). Plan: `docs/dev/plans/PLAN-local-server-features.md`.

**Core Features:**
- llama.cpp pinned b7956 → b9860 (checksums from the releases-API digests; Linux x64 CUDA prebuilts discontinued upstream → Vulkan → CPU chain); fixed a latent macOS/Linux install bug (nested `llama-<tag>/` tar layouts now flattened)
- Modernized launch contract: unconditional `--jinja` (opt-out), tri-state `flashAttention` (`-fa on|off|auto`), KV-cache quantization (`cacheTypeK/V` + FA constraint enforcement), MoE offload (`overrideTensors`, `cacheRam`, `cpuMoe`, `nCpuMoe`), `reasoningFormat`, `fit` (default `off`), `host`, explicit `-ngl 0` for CPU-only; previously-dead fields wired (`modelAlias`, `batchSize`, `continuousBatching`, `useMmap`, `useMlock`)
- All health/validation probes use 127.0.0.1 (Windows IPv6 penalty); host-aware health checks
- Port optional with defaults + `port: 'auto'` (new `findFreePort`/`isPortBindable`); real bind test in availability check; cross-app occupancy safety rail (`occupancyCheck`, `/props` fingerprint)
- Reliability: per-start `startupTimeout` (default 60 s → 120 s), `ServerInfo.loadTimeMs`, opt-in crash `autoRestart` with backoff + `maxRestarts`, opt-in hang watchdog (`healthCheckInterval`, emits `health-check-ok/failed`), LogManager size-based rotation
- Multi-shard GGUF downloads (`-00001-of-0000N` auto-detection, `shardFiles` override, aggregate progress, `ModelInfo.shards`)
- Diffusion cancellation: `cancelImageGeneration(id)`, `getActiveGenerationId()`, `DELETE /v1/images/generations/:id`, terminal `'cancelled'` status (genai-lite ≤ 0.9.0 caveat documented; follow-up filed in genai-lite)
- Debug traces gated behind `GENAI_ELECTRON_DEBUG`
- Example app v0.4.0: reasoning request toggle, flash-attention/KV-cache form controls, image-generation Cancel button (genai-lite ^0.9.0; pairing live-verified: reasoning toggle end-to-end against Qwen3.5-4B on the b9860 server)

**Files Modified:** `src/config/defaults.ts`, `src/types/{servers,models,images,index}.ts`, `src/managers/{LlamaServerManager,DiffusionServerManager,ModelManager,StorageManager,BinaryManager,ServerManager,ResourceOrchestrator,GenerationRegistry}.ts`, `src/process/{health-check,log-manager,port-utils}.ts`, `src/utils/debug-log.ts`, `src/index.ts`, example app (TestChat, LlamaServerConfig/Control, DiffusionServerControl, preload, ipc-handlers), docs (`genai-electron-docs/*`, `migration-0-5-to-0-6.md`, `docs/dev/UPDATING-BINARIES.md`)

**Build Status:** ✅ 0 TypeScript errors / 486/486 tests passing (20 suites)

**Released:** v0.6.1 published to npm (2026-07-03; 0.6.0 was tagged but never published — the audit patch superseded it). GitHub Release on tag `v0.6.1`.

**Follow-ups (agreed, not yet started; updated 2026-07-03 post-v0.9.0):**
- **palimpsest-engine integration** (downstream, next natural step) — consume v0.8/0.9: drop the MoE filename regex (`/-a\d+b/i`) + manual `cpuMoe`/`gpuLayers: 999`/pinned-context path (v0.8 auto-config covers it), and the `binary-log` percent regex + throttle (subscribe to `'binary-progress'`, v0.9).
- ~~stable-diffusion.cpp bump~~ — DONE in v0.10.0 (pin `master-746-2574f59`, full surface re-validation, live smoke on all three win32 variants; see the v0.10.0 section and `docs/dev/plans/PLAN-sd-cpp-bump.md`).
- ~~**Skip byte-identical dependency re-downloads**~~ — RESOLVED in Unreleased
  binary-provisioning robustness: installed dependencies are reused by checksum
  across release-URL changes.
- **Example-app toolchain chore** — Electron Forge devDependency chain carries npm-audit highs fixable only via major bumps (electron 35→43 + Forge majors). Dev-only, outside the published package and CI's root-only audit gate.
- **Example app: forward `'binary-progress'` over IPC** — the control panel still forwards only `'binary-log'`; wire the structured event through preload/renderer for a real progress bar (small; pairs with the toolchain chore).
- **ROCm/HIP binary variants** — upstream now ships `win-hip-radeon` + `ubuntu-rocm` prebuilts; blocked on Windows AMD GPU detection (DESIGN Phase 4).
- ~~genai-lite `'cancelled'` terminal status~~ — RESOLVED in genai-lite v0.9.2.

---

## v0.7.0: Adaptive Context Sizing & KV-Aware Auto-Configuration (2026-07-03)

**Goal/Problem:** `recommendContextSize` was a stub returning a constant 4096, so every auto-configured server ran a ≤4K context regardless of hardware — silently truncating long prompts (hit by palimpsest-engine; `docs/dev/issues/ISSUE-context-size-recommendation.md`). The flat 2 GB KV reserve in layer packing could also push almost-fitting models into partial offload.

**Core Features:**
- Real KV-cache arithmetic (`estimateKVBytesPerToken`, GQA-aware via `attention.head_count_kv`; new GGUF fields extracted, raw-metadata fallback for older downloads)
- `getOptimalConfig(modelInfo, hints?)`: full-GPU-offload-preferring layer packing (KV reserve flexes down to the 4096-token floor), context sized from leftover VRAM/RAM with **no artificial ceiling** (capped by the model's own context_length), rounded to 1024
- **Automatic q8_0 KV quantization by default** (+ flash attention on) unless f16 at the model's full native context fits — opt out via explicit `cacheTypeK/V: 'f16'` or `flashAttention: 'off'`; pinned hints (contextSize/gpuLayers/cache types) shape the remaining recommendations
- KV-aware `canRunModel` and ResourceOrchestrator usage estimates; legacy behavior preserved exactly for models without GGUF metadata
- New exports: `estimateKVBytesPerToken`, `KV_CACHE_BYTES_PER_ELEMENT`, `KV_SIZING`, `OptimalConfigHints`

**Files Modified:** `src/utils/kv-cache-math.ts` (new), `src/utils/model-metadata-helpers.ts`, `src/system/SystemInfo.ts`, `src/managers/{LlamaServerManager,ModelManager,ResourceOrchestrator}.ts`, `src/config/defaults.ts`, `src/types/{models,servers,index}.ts`, `src/index.ts`, docs (`system-detection`, `llm-server`, `typescript-reference`, `image-generation`, `migration-0-6-to-0-7.md`)

**Build Status:** ✅ 0 TypeScript errors / 514/514 tests passing (21 suites); v0.7.1 adds the progressive context-granularity ladder (128→4096 steps by magnitude, `floorContextToGranularity` exported; amends unpublished v0.7.0 — publish 0.7.1). Live GPU smoke: pure auto-config on Qwen3.5-4B → full offload, auto q8_0 KV + FA, context 58368 (→ 57344 with the ladder), 8130-token prompt round-trips without truncation

---

## v0.11.0: Diffusion Offload Calibration — `diffusionServer.calibrate()` (2026-07-04)

**Goal/Problem:** The static VRAM heuristic cannot pick the fastest CPU-offload flag combo — the optimum is machine-dependent and the flags interact (measured on an 8 GB Win11 laptop with Flux 2 Klein: auto ~18 s vs `clipOnCpu:false`+`offloadToCpu:true` ~10–12 s; `vaeOnCpu` ~3× slower; Windows thrashes where Linux hard-OOMs). Only a live sweep on the target machine can decide. Proposal: `docs/dev/issues/ISSUE-diffusion-offload-calibration.md`; plan: `docs/dev/plans/PLAN-diffusion-calibration.md`.

**Core Features:**
- `calibrate(config)` on DiffusionServerManager: benchmarks offload combos × sizes with real generations (fixed seed/steps/prompt/sampler → identical work per combo), 1 discarded warmup per combo + median-of-samples timing, per-stage split (`stageMs`: load/diffusion/decode), OOM-vs-error classification from stderr/exit code, per-size `recommended` (5% tie tolerance prefers fewer forced flags)
- **No server restarts:** per-generation flag overrides threaded through `computeDiffusionOptimizations` (flags resolve per spawn); server must be stopped, is left stopped; `start()` guarded during sweeps; `isCalibrating()`
- Sweep-level LLM offload/restore via the internal orchestrator (`waitForReload()` → `offloadLLM()` once, `reloadLLM()` in finally; both promoted to public API)
- Progress for UIs: guarded `onProgress` callback + `'calibration-progress'` event (same payload; smooth monotonic `overallPercent` with within-generation folding) — IPC-forwardable like `'binary-progress'`
- Abort via `AbortSignal` → `ServerError` with `details.code = 'CALIBRATION_ABORTED'` + partial runs in `details.runs`
- SD3.5-Large guard: forced `clipOnCpu: true` combos auto-skipped → `report.skippedCombos` (upstream leejet/stable-diffusion.cpp#1578)
- New exports: `DiffusionOffloadCombo`, `CalibrationSize`, `DiffusionCalibrationConfig/Progress/Report`, `CalibrationRun`, `DIFFUSION_CALIBRATION_DEFAULTS`

**Files Modified:** `src/types/{images,index}.ts`, `src/index.ts`, `src/config/defaults.ts`, `src/managers/{DiffusionServerManager,ResourceOrchestrator}.ts`, `tests/unit/diffusion-calibration.test.ts` (new, 23 cases), docs (`image-generation` "Offload Calibration" section, `typescript-reference`, `resource-orchestration`, index/troubleshooting cross-refs, `migration-0-10-to-0-11.md`), example app (calibration UI)

**Build Status:** ✅ 0 TypeScript errors / 566/566 tests passing (22 suites)

**Live smoke (2026-07-04, RTX 4060 Laptop 8 GB, flux-2-klein-q40 768²/4-step):** full default sweep passed — recommended `clip-gpu` at 17.1 s median vs auto's 33.5 s (~2×); `vaeOnCpu` decode trap confirmed (97.3 s, decode 66 s); 5% tie-break exercised live (`all-resident` 16.9 s / `clip-gpu` 17.1 s / `clip-gpu+offload` 17.4 s → fewest forced flags won); progress monotonic, phases in order, callback/event parity (2303 events); post-sweep normal `start()` + generation with recommended flags OK, server left stopped. Details: `docs/dev/plans/PLAN-diffusion-calibration.md` Phase 6.

---

## v0.10.0: stable-diffusion.cpp master-746-2574f59 + CUDA Offload Guard Retirement (2026-07-04)

**Goal/Problem:** The diffusion binary pin (`master-504-636d3cb`, 2026-02-10) was 242 releases behind upstream. Bump to the latest release, re-validate the whole sd-cli surface (flags, log formats, asset scheme), and retire workarounds that no longer apply. Plan: `docs/dev/plans/PLAN-sd-cpp-bump.md`.

**Core changes:**
- **Binary pin `master-504-636d3cb` → `master-746-2574f59`** (2026-07-02; checksums from the releases-API `digest` field). CLI surface verified backward-compatible via upstream source diff: every flag we pass is unchanged; the only removal in the whole range is `--cache-preset` (unused).
- **Windows CPU variant**: upstream consolidated the four per-ISA zips into a single `win-cpu-x64.zip` with runtime CPU dispatch (`ggml-cpu-<arch>.dll` backends, best picked at runtime) — strictly better than the old AVX2-only pin.
- **Linux gains a Vulkan variant** ahead of CPU (new upstream asset), mirroring the llama.cpp Linux chain — Linux GPU users get acceleration instead of CPU-only.
- **CUDA offload guard retired** (behavior change): `--clip-on-cpu`/`--vae-on-cpu`/`--offload-to-cpu` crashed sd.cpp CUDA builds silently (0xC0000005) at the old pin, so auto-detection suppressed them on CUDA installs; fixed upstream. Auto-detection is now identical on all backends — low-VRAM CUDA setups may auto-enable offload flags (explicit `false` restores the old behavior). Added the previously missing variant-aware test coverage. Upstream caveat documented: SD3.5-Large + `--clip-on-cpu` is broken on any backend (leejet/stable-diffusion.cpp#1578).
- **Progress parsing fixed for the new build** (would have silently broken otherwise): upstream renamed the loading literal (`loading tensors from` → `loading model from`) and switched loading to `#`-style byte bars (`|####| N/M - GB/s`) that the old regex would have misread as sampling steps. The step regex now requires an it-rate unit (`it/s`/`s/it`), and a byte-bar branch feeds loading progress only. 3 new parser tests (+1 guard-retirement test, above).
- **Sampler enum** += `er_sde`, `euler_cfg_pp`, `euler_a_cfg_pp` (upstream additions); example-app sampler select + docs updated.
- Docs: troubleshooting + image-generation offload sections rewritten for the retirement; `docs/dev/UPDATING-BINARIES.md` retitled and generalized with a stable-diffusion.cpp section (tag scheme, asset naming, digest workflow, log-format coupling) and its stale 30 s test-timeout claim fixed (actual: 120 s multi-component / 15 s single-file).
- Folded into this batch (concurrent docs work already on main): genai-lite 0.11 pairing notes + example pin `genai-lite ^0.11.0` (`36952da`); example dev-tooling audit-findings maintenance note (`fcddb22`).

**Live smoke (RTX 4060 Laptop 8 GB, driver 576.80, Windows 11):** all three win32 variants provisioned from scratch (Phase 1 `--help` + Phase 2 real 64×64 inference) and generated valid PNGs — CUDA: SDXL-Lightning 512²/20-step in 11.1 s and Flux-2-Klein multi-component (`--diffusion-model/--llm/--vae --diffusion-fa` verified in the spawn command) in 8.0 s; forced Vulkan: 34.1 s (slower per upstream perf issue #1647; correctness fine); forced CPU: 256²/4-step in 57 s with all 9 dispatch DLLs surviving install. **CUDA offload matrix all clean: clipOnCpu ✓ (14.8 s) / vaeOnCpu ✓ (22.1 s) / offloadToCpu ✓ (7.9 s, output byte-identical to baseline at the same seed) / all three ✓ (30.9 s)** — the old crash did not reproduce. New `er_sde` sampler ✓. Post-retirement auto-config live-verified: Flux on the CUDA install now auto-enables clip-on-cpu (`auto: clip=true`) and generates correctly.

**Files Modified:** `src/config/defaults.ts`, `src/managers/DiffusionServerManager.ts`, `src/types/images.ts`, `tests/unit/DiffusionServerManager.test.ts`, example app (`DiffusionServerControl.tsx`), docs (`image-generation`, `troubleshooting`, `typescript-reference`, `docs/dev/UPDATING-BINARIES.md`, `docs/dev/plans/PLAN-sd-cpp-bump.md` new)

**Build Status:** ✅ 0 TypeScript errors / 543/543 tests passing (21 suites)

---

## v0.9.0: Structured Binary-Provisioning Progress (2026-07-03)

- **`'binary-progress'` event**: structured companion to `'binary-log'` for binary-provisioning UIs — `BinaryProgressEvent { phase: downloading|extracting|verifying|testing, file, downloaded?, total?, percent? }`, throttled to whole-percent changes at the source, one event per phase transition, emitted by both server managers. Resolves `docs/dev/issues/ISSUE-binary-progress-event.md` (palimpsest drops its log-regex + chunk throttle). `'binary-log'` unchanged.
- Orchestrator MoE-estimate test coverage (v0.8.0 review finding 5b, PR #32).

**Build Status:** ✅ 0 TypeScript errors / 539/539 tests passing (21 suites)

---

## v0.8.0: MoE-Aware Auto-Configuration (2026-07-03)

**Goal/Problem:** Adaptive sizing (v0.7) treated the whole model file as GPU-resident, so MoE models with `--cpu-moe` got floor-level context and hint-less MoE got slow dense partial offload (`docs/dev/issues/ISSUE-moe-aware-auto-config.md`, filed by palimpsest-engine). Apps resorted to filename heuristics to detect MoE.

**Core Features:**
- Exact expert-weights measurement from GGUF tensor offsets at download (`expert_weights_bytes`; quant-agnostic — correct for Unsloth Dynamic quants; `_exps` match mirrors llama.cpp's `--cpu-moe` selection, shared experts count as trunk); MoE metadata extracted (`expert_count`, `expert_used_count`, `expert_feed_forward_length`)
- Auto `cpuMoe` tier in the offload ladder: full dense → **trunk-on-GPU + experts-in-RAM** → dense partial → CPU; context sized against the trunk; KV stays GPU-side
- `OptimalConfigHints` += `cpuMoe`/`nCpuMoe`/`overrideTensors` (`'exps=CPU'` ≡ cpuMoe; custom `-ot` sized conservatively as dense); parameter-count heuristic fallback for pre-0.8 downloads
- MoE-aware ResourceOrchestrator estimates (CPU-resident experts count against RAM)
- Hardening from live-smoke failures: per-layer `attention.head_count_kv` arrays (Gemma 4 alternating attention) normalized via mean in KV math (was NaN); Windows standby-aware available-RAM detection (PerfOS `AvailableBytes` refreshed in `detect()`; `os.freemem()` reported 1.5 GB on a box with ~11 GB reclaimable); mmap-aware expert RAM gate (60% of total RAM, trunk-only committed requirement in `canRunModel`)

**Files Modified:** `src/managers/{ModelManager,LlamaServerManager,ResourceOrchestrator}.ts`, `src/system/{SystemInfo,memory-detect}.ts`, `src/utils/model-metadata-helpers.ts`, `src/types/{models,servers}.ts`, `src/config/defaults.ts`, `src/index.ts`, docs (`system-detection`, `llm-server`, `typescript-reference`, `migration-0-7-to-0-8.md`)

**Build Status:** ✅ 0 TypeScript errors / 532/532 tests passing (21 suites); Opus review pass applied (sharded-MoE measurement skip → heuristic fallback; auto tier restricted to MEASURED expert bytes; orchestrator nCpuMoe split). Live GPU smoke: gemma-4-26B-A4B pure auto-config → `--cpu-moe -ngl 30 -c 16384` + q8_0 KV, healthy + /props-confirmed on an 8 GiB GPU / 23 GiB RAM machine; e2e token check: 131 tokens @ ~12.2 tok/s, exact answer with reasoning_content separated

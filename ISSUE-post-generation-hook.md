# ISSUE — Let the host run a step after an image, before the LLM reloads

- Created: 2026-12-27
- Status: PROPOSED
- Package: genai-electron
- Area: `ResourceOrchestrator`, `DiffusionServerManager`

## The need

A host app may want to process an image right after it is generated: upscale it, remove the
background, run a classifier on it, convert it. Such a step often uses the GPU too. If the LLM had to
be offloaded for the image, the best moment for the step is after the diffusion backend has been
released and before the LLM is loaded again, because the memory that the image model used is free
then.

Today that moment cannot be used. When the LLM was offloaded, `settleAfterOffload()` releases the
backend and calls `fireAndForgetReload()` straight after it. By the time the host has the image,
the LLM is already loading, and the host's step competes with it for the same memory.

## What works today, and why it is not enough

A host can ask for `usageMode: 'burst'`, run its step, and then call
`diffusionServer.releaseBackend()`, which starts the deferred reload. This has two drawbacks:

- The diffusion model stays in memory during the step. On a card that barely fits the model,
  the step has no room.
- The host has to remember to release the backend. If it forgets, the LLM stays down until the idle
  timeout, five minutes by default.

genai-lite, which many hosts use to generate images over HTTP, cannot set `usageMode` for a single
request either.

## Proposal

A hook on the diffusion server, the counterpart of `LlamaServerManager.registerPreStartHook()`:

```typescript
const unregister = diffusionServer.registerPostGenerationHook(
  async ({ results, llmOffloaded, signal }) => {
    await processImages(results, signal);
  },
  { timeoutMs: 10_000 }
);
```

The library does not need to know what the step does. It only waits for it.

**When it runs.** Once per successful generation, after residency is settled and before the LLM
reload starts:

1. The LLM is offloaded, if the LLM and the diffusion model do not fit together.
2. The image is generated. A batch counts as one generation.
3. Residency is settled: `'single'` releases the backend, `'burst'` keeps it.
4. **The hooks run one after another, in registration order, and are awaited.**
5. In `'single'` mode the LLM reload starts, if the LLM is offloaded. In `'burst'` mode the reload
   waits until the backend is released, as it does now.
6. The caller gets the image: `generateImage()` resolves, and the HTTP status becomes `complete`.
   Neither waits until the LLM is loaded.

Until the hooks are done, the server counts as busy and refuses another generation, so that a hook
does not share the GPU with the next image. The progress stays at 100% meanwhile.

The hooks also run when nothing was offloaded, so that a host needs no separate path for large
cards, and when the `DiffusionServerManager` was created without a `LlamaServerManager` and so has no
orchestrator. They do not run for the images that the library generates for its own calibration.

**What it receives.**

| Field | Meaning |
|---|---|
| `results` | The `ImageGenerationResult[]` of this generation; one entry unless it was a batch. The hook must not change them: the caller gets the same objects |
| `generationId` | The id of the generation if it was requested over HTTP; `undefined` for a direct `generateImage()` |
| `llmOffloaded` | Whether an offloaded LLM is waiting to be reloaded. Also true if an earlier `'burst'` generation offloaded it |
| `signal` | An `AbortSignal` for this hook, aborted in the cases below |

**It must never keep the LLM down.** A hook may ignore its signal; the library goes on all the same.

| What happens while a hook runs | Signal | Hooks that have not run yet | Reload | What the caller gets |
|---|---|---|---|---|
| The hook throws | not aborted; the error is logged | run | step 5 | the image |
| The hook takes longer than its `timeoutMs` | aborted | run | step 5 | the image |
| The generation is cancelled | aborted | skipped | step 5, at once | the same as when it is cancelled earlier |
| `stop()` is called | aborted | skipped | step 5, at once | the same as when `stop()` is called earlier |
| `releaseBackend({ reason: 'shutdown' })` is called | aborted | skipped | none | an error |
| The backend is released for another reason, for example because it crashed | not aborted | run | once, after the hooks | the image |

- **Time limit.** Each hook has its own `timeoutMs`, counted from the moment that hook starts. There
  should be a default, for example 30 seconds. At worst the library waits for the sum of them.
- **Shutdown.** In `'single'` mode the backend is already gone while a hook runs, so
  `releaseBackend({ reason: 'shutdown' })` has nothing to release. It must take effect all the same:
  from then on no reload starts, whether or not a hook runs.
- **A generation that fails or is cancelled before the hooks** skips them and reloads as it does now.
- **A hook must not wait for its own generation**, for example with
  `releaseBackend({ waitForInFlight: true })`. It would only end at its time limit. The documentation
  should say so.

A host that registers no hook sees no change.

## Why a registered hook and not an option on each request

Hosts that generate through the HTTP endpoint, for example with genai-lite, cannot send a function
with a request. `generateImage()` and the HTTP path both go through the orchestrator, so one hook on
the server covers both.

## Open questions

- **An LLM start during the step.** If the host starts the LLM itself while a hook runs,
  `prepareForLLMStart()` could wait for the hooks or abort them. Waiting matches
  `waitForInFlight: true`, which it uses today for an image in progress. Either way the LLM must be
  loaded only once, with the configuration that the host asked for.
- **The time limit of the client.** The caller gets the image only after the hooks, so their time
  counts towards it. genai-lite gives up after 120 seconds by default. The documentation of the hook
  should mention this.

## Done when

- With the LLM offloaded and `'single'` in effect, a test shows this order: backend released, hook
  started, hook finished, LLM reload started.
- With `'burst'` in effect, a test shows that the hook runs and that the reload still waits for the
  release of the backend.
- A test covers each row of the table above. For the row about time limits it uses two hooks, of
  which the first never returns.
- Tests cover a generation cancelled before the hooks, a batch, a generation that needed no offload, a
  `'single'` generation after a `'burst'` one, a second request while a hook runs, and a manager
  without an LLM. Direct calls and requests over HTTP are both tested.
- `resource-orchestration.md` and `image-generation.md` describe the hook.

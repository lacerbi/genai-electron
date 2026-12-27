# ISSUE — Let the host run a step after an image, before the LLM reloads

- Created: 2026-12-27
- Status: PROPOSED
- Package: genai-electron
- Area: `ResourceOrchestrator`, `DiffusionServerManager`

## The need

A host app may want to process an image right after it is generated: upscale it, remove the
background, run a classifier on it, convert it. Such a step often uses the GPU too, and the best
moment for it is when the diffusion backend has been released and the LLM is not back yet. The
memory is free then, and the machine has just shown that it can hold something larger.

Today that moment cannot be used. When the LLM was offloaded, `settleAfterOffload()` releases the
backend and calls `fireAndForgetReload()` straight after it. By the time the host has the image,
the LLM is already loading, and the host's step competes with it for the same memory.

## What works today, and why it is not enough

A host can ask for `usageMode: 'burst'`, run its step, and then call
`diffusionServer.releaseBackend()`, which starts the deferred reload. This has two drawbacks:

- The diffusion model stays in memory during the step. On a card that barely fits the model,
  the step has no room.
- The host has to remember the release. If it fails to, the LLM stays down until the idle
  timeout, five minutes by default.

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

1. The LLM is offloaded, if both do not fit.
2. The image is generated. A batch counts as one generation.
3. Residency is settled: `'single'` releases the backend, `'burst'` keeps it.
4. **The hooks run, in registration order, and are awaited.**
5. The LLM reload starts, if this generation has to start one.

It also runs when nothing was offloaded, so that a host needs no separate path for large cards.

**What it receives.**

| Field | Meaning |
|---|---|
| `results` | The `ImageGenerationResult[]` of this generation; one entry unless it was a batch |
| `llmOffloaded` | Whether the LLM is down and waiting for the hook to finish |
| `signal` | An `AbortSignal`, aborted on timeout, cancellation and `diffusionServer.stop()` |

**It must never keep the LLM down.**

- After `timeoutMs` the signal is aborted and the reload starts, whether or not the hook has
  returned. There should be a default, for example 30 seconds.
- A hook that throws is logged. The generation still succeeds and the reload still starts.
- Failed and cancelled generations skip the hooks and reload as they do now.

A host that registers no hook sees no change.

## Why a registered hook and not an option on each request

Hosts that generate through the HTTP endpoint, for example with genai-lite, cannot send a function
with a request. `generateImage()` and the HTTP path both go through the orchestrator, so one hook on
the server covers both.

## Open questions

- **When the caller gets the image.** If the hooks are awaited inside the orchestrated call,
  `generateImage()` resolves, and the HTTP status becomes `complete`, only after the step. That is
  the simplest behaviour, and the hook already has the image. The alternative is to report the image
  first and hold back only the reload.
- **An LLM start during the step.** If the host starts the LLM itself while a hook runs,
  `prepareForLLMStart()` could wait for the hook, up to its timeout, or abort it. Waiting matches
  `waitForInFlight: true`, which it uses today for an image in progress.
- **A new image request during the step.** The busy gate should probably stay closed until the
  hooks are done, so that a hook never shares the GPU with the next generation.

## Done when

- With the LLM offloaded and `'single'` in effect, a test shows this order: backend released, hook
  started, hook finished, LLM reload started.
- Tests cover a hook that throws, one that exceeds its timeout, a cancelled generation, a batch, and
  a generation that needed no offload.
- `resource-orchestration.md` and `image-generation.md` describe the hook.

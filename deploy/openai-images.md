# OpenAI image channels — fixed-price asynchronous execution

The new selectable models are `gpt-image-2.5-flare` and
`gpt-image-2.5-sunburst`; the existing quick model is retained. The retired
`gpt-image-2-official` remains readable for historical records, but restored drafts
and copied requests require explicit selection of a current model before submission.

There are two different server-side protocols. Do not conflate their capabilities.

| Protocol | Purpose | Current supported preparation |
| --- | --- | --- |
| Images API adapter (`openai-images.js`) | Validated foundation, not the selected recoverable product path | Native generation/edit, n=1–4, separate markup OR mask |
| Responses background (`openai-responses.js`) | Selected upstream asynchronous protocol | One image; generation/references/edit with optional `input_image_mask`; native markup and n>1 explicitly rejected |

Startup/local recovery, periodic GET polling, stop/drain, a local task DTO,
legacy-provider exclusions, model information and background controls are now wired.
**Without matching private conformance evidence or explicit operator authorization,
new public direct generation returns503 before admission or debit.** Conditional
readiness requires private configuration plus a separate matching access-proof or
operator-authorization file. On 2026-10-31 the operator
verified Terra background generation with both image models through the configured
proxy and deployed the single-image fixed-price path. That evidence does not prove
new file-input or mask requests have run live. The input/mask upgrade has separate
validation and release evidence; native markup and multi-image generation remain
unavailable.

## Configuration and authority

`createRuntimeLoader(absolutePrivatePath)` belongs to controlled startup and caches
both success and failure. `OPENAI_IMAGES_CONFIG_FILE` may point to a private file
outside source/build/static paths. Example only:

```json
{"apiKey":"SYNTHETIC-NOT-A-KEY","proxyUrl":"http://proxy.invalid:8080"}
```

Only these two fields are accepted. File must be regular, non-symlink, 0600, owned
by the process UID or root, and at most 4096 bytes. Final-component no-follow,
fd/inode/metadata checks apply; parent directories must be operator-controlled.
No environment proxy/key fallback or browser-controlled runtime is accepted.
Configuration is not evidence of model access. Secrets are WeakMap-bound and must
never be logged or returned publicly. No real file is supplied.

`OPENAI_IMAGES_ACCESS_FILE` points to a separate regular, non-symlink 0600 operator
file owned by the process UID or root (maximum4096 bytes). Its schema is:

```json
{"version":1,"configurationFingerprint":"SHA256_OF_KEY_AND_CANONICAL_PROXY","mainModel":"gpt-6.1-terra","imageModels":["gpt-image-2.5-flare","gpt-image-2.5-sunburst"],"method":"background-image-generation-confirmed","verifiedAt":"ACTUAL_VERIFICATION_TIMESTAMP"}
```

The fingerprint must be computed by the trusted server helper against the exact
loaded key and proxy; do not invent it, log secrets, or create proof from a reachable
port/model listing alone. The operator creates proof only after actual authorized
background image conformance with both image models and Terra. A changed key/proxy
invalidates it. This is operator evidence, not a cryptographic trust boundary or
an automatic guarantee of future availability. Existing production proof was created
from the authorized two-model background conformance, not model metadata alone.

Both transports fix their destination to `https://api.openai.com:443`, explicitly
CONNECT through the configured HTTP/HTTPS proxy, enforce `rejectUnauthorized:true`
on actual proxy and target TLS sockets, and have no redirect, direct/CPA/Market
fallback or automatic POST retry. The shared proxy helper's optional strict mode
leaves legacy callers' omitted defaults unchanged. Connection budget is 15 seconds;
a response body is bounded by 180 seconds, including trickle traffic. Images request
24 MiB for the legacy inline path, decoded output20 MiB, success response112 MiB
and error body4096 bytes. New official file inputs use sequential bounded uploads:
10 MiB per file, 100 MiB total including the auxiliary mask, and at most16 originals
(base plus references). Quick-model inline input remains5 MiB/file and18 MiB total.
Static PNG/JPEG/WebP only; GIF and animated images are rejected. Inputs over
40,000,000 pixels are proportionally resized, with a visible notice; source decoding
has a160,000,000-pixel safety cap. PNG/WebP resizing preserves alpha and uses
lossless encoding; resized JPEG uses quality95. Outputs exceeding10 MiB are rejected
rather than repeatedly lowering quality. Complete bounded responses retire transport-error authority before
local async normalization, so late network events cannot erase received results.
Local decoding has no invented independent timeout.

## Official background protocol

`prepareBackgroundRequest(options, mainModel)` requires an explicitly selected
supported mainline model. The admitted application path fixes `gpt-6.1-terra`, with
one built-in tool call and no reasoning effort. The owner covers the mainline and
all image-input cost variance; no mainline fee is added to customer bills. Preparation reuses Images validation but rejects
markup and n>1 rather than baking annotations into the original or fanning out
paid calls. The mask remains separate, alpha PNG and dimension-matched. Transparent
output requires PNG/WebP. No unsupported `response_format` is sent.

`createBackgroundImageClient(runtime, trustedDependencies?)` exposes:

- `submit(token)`: consumes a one-use prepared token and sends exactly one
  `POST /v1/responses` with `background:true`, `store:true`, a forced
  `image_generation` tool and the requested image model.
- `uploadFile(bytes,format)`: sends one bounded multipart `POST /v1/files` with
  `purpose=vision` and24-hour expiration through the same fixed target/strict proxy.
  File IDs stay server-controlled; browsers submit account-bound local upload tokens,
  never arbitrary provider file IDs or remote URLs. Upstream uploads happen before
  the durable image-generation dispatch intent, sequentially, without POST retries.
  Upload failure cannot mean image generation was submitted; image precharge is
  refunded exactly once through the existing not-submitted classification.
- `retrieve(responseId)`: only allowlisted `resp_...` IDs, fixed
  `GET /v1/responses/{id}`. Read-only lookup failures do not authorize another POST.

Mainline models may rewrite prompts and incur additional token costs. Mainline
usage counts are recorded separately; they are not image procurement token counts,
not a USD cost and not a customer charge. Missing image usage remains unknown.
Valid image siblings survive missing/invalid siblings, with partial-delivery issues.
Top-level nonterminal Responses can already contain valid image bytes: these are
preserved privately without finalizing the Response or settling financially.

`store:true` requests retrievability beyond background's short temporary polling
window, subject to project policy and upstream retention. It is not infinite
retention; ZDR/project restrictions require operational verification. Once retrieved,
assets are archived locally. The response ID is delivered to the runner only after
complete-body parsing/normalization, including local image decoding. A crash before
that durable receipt—including this local decoding interval—can still leave an
unknown submission. Do not promise universal recovery or blindly resubmit.

Primary sources: [background mode](https://developers.openai.com/api/docs/guides/background),
[image tool](https://developers.openai.com/api/docs/guides/tools-image-generation),
[image generation](https://developers.openai.com/api/docs/guides/image-generation).

## Explicit operator activation without live testing

An owner may explicitly accept rollout without new paid conformance. This does not
turn configuration or model metadata into verified generation evidence.
`OPENAI_IMAGES_OPERATOR_AUTHORIZATION_FILE` optionally names a private0600 regular
operator authorization file, checked with the same ownership/no-follow/fingerprint
rules as access evidence. It uses `method=operator-authorized-without-live-test` and
`authorizedAt` (not `verifiedAt`), otherwise the same version/mainModel/imageModels
identity. Runtime exposes `operatorAuthorized=true`, `accessVerified=false`, and
`liveConformance=not-verified` when enabled this way. A matching authorization enables
readiness but never makes `loadVerifiedAccess` accept a waiver. No browser flag,
key fallback, automatic paid retry or key2-to-key1 resubmission is introduced.

## Local upload and editor lifecycle

`POST /api/image-inputs` accepts raw single-image bytes after session/origin checks.
The resulting opaque token belongs to that account, expires after24 hours, and
resolves only through an authenticated same-origin GET. Private metadata binds
normalized size, dimensions and SHA256. Per-account300 MiB/128-file staging and
shared2 GiB staging budgets, at most two active ingress operations (one/account),
a30-second body deadline and disk capacity checks bound ingestion. Expired staging
is removed lazily during new staging; archived task inputs and paid receipts are
never part of this cleanup. No cleanup daemon is added.

Admission records private staging metadata for semantic idempotency replay even
after the expendable staging expires. Execution archives effective input bytes into
owned task inputs before uploading them, and commits generation intent only after
all file IDs are ready. A crash before that intent permits only the existing
not-submitted refund, not automatic regeneration. Files expiration is requested,
not a guarantee independent of upstream policy.

The editor keeps annotations and local-repaint selections separate. Mask painting,
filled rectangles/ellipses, erasing, undo and clear export a separate alpha PNG with
transparent edit regions and opaque preserved regions. Base and mask are submitted
as dimension-matched PNG; conversion and per-file limits are explicit. In the
separate annotation mode, the owner explicitly authorizes rasterizing visible
strokes into the base for all three channels. Official annotated bases are exported
as PNG (10 MiB maximum) and staged as ordinary image input, not a native markup
parameter. Text-only official edits retain original bytes. Mask mode never includes
annotation strokes and requires a compatible Flare/Sunburst selection; incompatible
model options are disabled without silently switching the selected model. Masks guide the model but do not guarantee
pixel-exact boundaries. Drafts preserve strokes/independent masks; hydration refreshes
and persists tokens only under the original account/revision. Workspace copy retains
allowlisted input roles and refuses incomplete masks. Responses-native markup remains
unsupported rather than silently using the synchronous Images adapter.

## Durable execution and recovery

`prepareDirectDescriptor({id,email,pricingSnapshot,options,mainModel?})` copies inputs,
validates the selected protocol and creates opaque process-local proof. An existing
atomically admitted log must match its provider/version/task identity, original
account, exact settings and ordered typed input hashes, and immutable opaque quote.
This helper does not create a user/log, debit, quote, or authorize admission.
`mainModel` selects Responses preparation; omission retains the foundation Images
preparer for offline compatibility only. Browser-supplied descriptors/clients are
never authority.

`createOpenAIImageTaskRunner({client,clock?})` uses the actual v2 store and exposes
`start`, `recoverLocal`, `pollPending({force=false})`, `stopScheduling`, `drain`, and
`isActive`. Start commits dispatch intent before one POST. Repeated active starts
share a promise. Failed/uncertain dispatch commit prevents the POST. No restart,
GET timeout, missing usage, partial image or file failure authorizes regeneration,
refund or settlement. Drain waits for every tracked operation, including when one
rejects; the parent retains the writer lock until all work is drained.

Received provider IDs are journaled privately in
`pending-responses/<task>.json` (or complete `.json.tmp` candidate), then committed
to the task store before acknowledgement. Every normalized valid image result is
independently journaled even if the ID journal fails: terminal results use
`pending-results/<task>.json`; nonterminal results use content-addressed
`<task>.progress_<sha256>.json` candidates. A private progress receipt is not whole
Response completion. These receipts contain bounded metadata/bytes, never secrets,
raw provider JSON or headers. No base64 is published into the application store.

Writes use private exclusive no-follow candidates, file fsync, rename, directory
fsync and parent-directory fsync for newly linked storage directories. Existing
candidates are retained on uncertainty. Inputs use distinct existing `_input_`
slots and explicit base/reference/markup/mask roles; outputs use `_result_` slots.
The helpers assume operator-controlled parents, not a hostile writable filesystem.

Cold recovery is local-only after acquiring the existing writer lock. It validates
account/quote and freshly recomputes the execution digest from actual settings and
typed manifest before adopting any receipt. A queued record without dispatch proof
is definitively not-submitted and its validated fixed precharge is refunded once.
A dispatch marker without an ID/receipt is unknown and is not refunded or reposted.
Durable terminal/no-result or rejected/not-submitted classifications replay the
idempotent financial callback before any reclassification, closing the crash gap
between result classification and settlement. Valid ID receipts restore GET polling. Valid
terminal image receipts can recover archival without provider traffic. Private
in-progress bytes remain evidence without finalizing the whole Response.

Polling uses bounded batches, per-task backoff and ordinary-error isolation. A
broken task retains evidence and attention status; healthy later tasks and legacy
refresh continue. Store uncertainty/readiness failure still propagates fail-stop.
Settled/tombstoned records cannot republish assets. Direct records never enter
legacy Market polling or settlement.

The runner archives before invoking the trusted billing callback. For a validated
fixed-price snapshot, one complete archived image with provider status completed
settles exactly the locked customer price. Missing procurement usage does not
change that selling price. A verified failed/cancelled/incomplete Response with no
private paid-image evidence, or a definite rejected/not-submitted request, refunds
the precharge exactly once. Unknown outcomes, partial delivery and any paid progress
remain attention-required rather than receiving a guessed refund or surcharge.
Callback/store failure remains retryable through cold recovery and bounded polling;
operator recovery never authorizes another POST. Store uncertainty remains fail-stop.

Private receipts are retained while outstanding. Explicit permanent deletion first
requires settled terminal authority and a durable tombstone, then removes only that
task's exact ID/final/progress receipt candidates and assets; unrelated tasks remain
untouched. Do not manually purge evidence to clear an error. History serializers
omit upstream response/request IDs and execution-private fields while retaining
local IDs, supported reuse settings and typed input metadata.

## Pricing and activation gates

Approved total RMB/USD coefficients: low10.5, medium12, high13.5. These already
include conversion; do not multiply by currency rate again. Existing floors are
300000/550000/850000 RMB micros for1k/2k/4k. The owner-approved website selling
price is max(output estimate × quality coefficient, resolution floor), locked at
submission. It is not measured procurement cost or an upper bound on platform cost;
the platform covers all input and Terra variance. The browser confirms an exact
`acceptedPriceMicros`, which must match the server quote for a new intent. Atomic
admission checks account/session, capacity, balance and idempotency. Same-account
exact replays resolve the original locked task before new-price, disk and readiness
gates; changed semantic input under the same key conflicts. There is no additional
charge or debt from upstream usage. xhigh/max/auto and n>1 remain unavailable.
New upload/mask upstream conformance and native markup compatibility remain separate
from the original background-generation access proof.

## Validation boundary

Offline tests inject synthetic clients/configuration and deny provider sockets
before consumers load. Real loopback CONNECT/TLS fixtures use isolated temporary
CA trust, verify HTTP/HTTPS proxy paths and trusted wrong-SAN rejection even with
`NODE_TLS_REJECT_UNAUTHORIZED=0`. Local store/fsync/rename faults, duplicate start,
ID receipt recovery, settings/manifest identity, valid siblings, private progress,
and malformed-spool isolation are exercised. Syntax checks are not semantic type
checks. Re-instantiating runners is not fresh-process recovery evidence; fsync fault
injection is not a physical power-cut test. Unit/mock tests do not prove browser
mask pixels or new upstream file/mask acceptance. Original two-model background
conformance does not establish those new capabilities. No real Safari verification
is claimed.

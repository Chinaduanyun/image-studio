# Image Studio 2.6 — implementation and activation contract

This is the current 2.6 implementation contract. `openai-images.md` also records the earlier 2.5 release and must not be used to infer 2.6 activation or pricing. Source implementation and offline tests do not constitute paid provider conformance or a production release.

## Models and features

New official requests use `gpt-image-2.6-flare` or `gpt-image-2.6-sunburst`. The quick model remains unchanged. Exact 2.5 aliases/snapshots and `openai-direct-fixed-output-v1` remain readable for old tasks; they are not silently rewritten to 2.6 or repriced. Copies of retired requests require explicit model choice and new price confirmation.

Supported new settings:

- Explicit quality: `low`, `medium`, `high`, `xhigh`, `max`; no automatically priced `auto` quality.
- `complexity`: low/medium/high, explicit default high, independent of quality.
- PNG/JPEG/WebP generation and raster reference/mask editing through Responses background.
- GIF generation: platform subset 2–16 frames, default 9; 20–2000 ms/frame in 10 ms increments, default 200; frame canvas pixels multiplied by frames at most 40 × 1024 × 1024. No edit inputs or custom compression.
- SVG generation: one output, no edit inputs or custom compression. Default provider author policy; explicit Terra author selection is disabled unless separately enabled.
- Native markup: separate transparent PNG overlay, first base/overlay matching oriented dimensions, each at most 16,777,216 pixels. Distinct from ordinary raster annotation and alpha-mask editing. Platform upload limit remains 10 MiB/file and 100 MiB total, at most 16 ordinary inputs.

Native markup uses Images edits as a tracked local asynchronous operation. It does **not** have a pollable Responses ID. Ambiguous upstream submission remains unknown, with no automatic POST retry, key/model fallback, or refund. Other official operations use durable Responses IDs and GET-only recovery. A disconnected browser does not cancel admitted work.

## Fixed selling price v2

Current version: `openai-direct-fixed-format-v3` (RMB0.50 static 1k starting floor). Admitted `openai-direct-fixed-format-v2` quotes retain their exact original formula/snapshots and settlement/recovery; they are never repriced. Quote after staging inputs using authenticated `POST /api/image-quotes`. Quote calculation uses trusted input dimensions/bytes and effective settings. New admission recomputes the amount and requires both `acceptedPriceMicros` and `acceptedPricingVersion`. A mismatch does not authorize a debit or paid call. Exact admitted duplicates return the original task before current pricing/readiness/expiry checks.

The owner delegated price-setting. Policy targets approximately 50% gross margin against a conservative **estimated** procurement reserve, with buffered conversion of RMB8/USD; sale is reserve USD × 16, rounded up to RMB0.01 and subject to floors:

| Output | Minimum |
|---|---:|
| Static 1k | RMB0.50 |
| Static 2k | RMB1.50 |
| Static 4k | RMB2.50 |
| GIF | RMB3.00 |
| SVG | RMB12.00 |

The reserve includes image output estimate, prompt UTF-8 bytes at USD6/million bytes, USD0.006 request overhead, input oriented pixels at USD0.08/megapixel plus USD0.01/file, and, for GIF/SVG only, Responses outer-output reserve USD0.04096. Static v3 quotes no longer add the entire outer-output ceiling as a per-request reserve; the platform absorbs main-model variance using the remaining margin. Historical v2 static quotes retain USD0.04096. GIF image reserve is static output estimate × frames × 1.5. SVG adds USD0.75 author reserve. These GIF/input/author reserves are selling-policy estimates, **not official token formulae or enforceable provider spending bounds**. Real procurement can differ. No claim of guaranteed per-order or net profit is made.

Official 2.6 raster calculator: original grid-based token estimate, then low × 4.2 or medium × 3.3, rounded to nearest integer; high/xhigh/max multiplier 1. Standard image output remains USD30/million tokens. Existing 2.5 formula stays unchanged.

The server-owned Responses `max_output_tokens=8192` bounds outer response generation only; it is not represented as an image/GIF/nested SVG author spending cap. The user's accepted sale is fixed; no later procurement-driven surcharge or debt. Unknown/missing procurement usage remains unknown, not zero. SVG author and outer usage must not be double-counted.

New-composer defaults are low quality, low complexity, PNG, automatic background, auto aspect ratio, 1k and one image; saved drafts and admitted execution settings are not rewritten. Server normalization's historical omitted-complexity default remains unchanged for exact replay, while the current browser sends low explicitly. A short default no-input 1024 PNG quote is RMB0.50, but longer prompts and reference images can raise it. This is an estimated fixed selling price, not postpaid actual provider usage.

## Media handling

Generated GIF/SVG is accepted only under the versioned 2.6 result profile, not as raster editing inputs. Originals are preserved byte-for-byte. GIF gallery covers are static poster thumbnails with explicit playback. SVG must pass a bounded static XML subset validator before rendering. Original SVG is always an authenticated attachment with nosniff and sandbox CSP; previews are raster WebP, never inline XML/active documents. Unsupported SVG content is rejected without destroying private paid-result evidence.

Private wire receipts precede asynchronous result decoding, preserving otherwise rejected paid candidates. These are not served publicly and count as evidence against blind refunds. Existing owner checks, final post-await authorization, tombstone-before-unlink and shared-file protection apply to the new formats.

## Activation is separate

Runtime credentials remain outside source and build context. Never print them, copy Admin Keys into the application, or put credentials in argv.

- Existing `OPENAI_IMAGES_CONFIG_FILE` selects the dedicated runtime key/proxy.
- `OPENAI_IMAGES_V2_ACCESS_FILE` is separate actual conformance evidence.
- `OPENAI_IMAGES_V2_OPERATOR_AUTHORIZATION_FILE` is an explicit no-live-test operator waiver, not verified conformance.
- V2 evidence uses version 2, exact key/proxy fingerprint, main model Terra, exact two 2.6 aliases, and authorized operation subset: generation/edit/mask/markup/gif/svg.
- Existing 2.5 evidence does not enable 2.6.
- `OPENAI_IMAGES_SVG_AUTHOR_SELECTION_ENABLED` defaults false; enabling it is not proof the configured account can select that author.

Default 2.6 runtime is unready until separately scoped evidence/authorization is supplied. Do not manufacture proof from a model listing, offline tests or another key. No paid test or production activation is implied by the implementation request.

For release, preserve the actual authoritative v2 data mount, writer lock and graceful drain, take a complete frozen backup, compare accounts/balances/payment/log/asset invariants, and do not restore stale data over later financial activity. Require original/requested-feature verification and explicit reporting of skipped live checks before activation.

## Primary sources

- https://openai.com/index/introducing-images-2-6
- https://developers.openai.com/api/docs/models/gpt-image-2.6-flare
- https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst
- https://developers.openai.com/api/docs/guides/image-generation
- https://developers.openai.com/api/docs/pricing
- https://github.com/openai/openai-python/blob/main/src/openai/types/responses/tool_param.py

Fetched 2026-11-05 through the operator-supplied proxy. The guide and SDK disagree on some GIF limits; the application deliberately uses the conservative 2–16 subset and states it as an application limit. Stale API reference pages are not evidence that the newly published parameters do not exist.

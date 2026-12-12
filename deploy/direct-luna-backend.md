# Direct Images / optional Luna backend

New official requests use `use_responses` (strict boolean, omitted means false). False chooses `images-generations` without originals or `images-edits` with originals/auxiliary; true chooses `responses-background`, `gpt-6-luna`, reasoning `none`, forced one image tool call and max output tokens 8192. That output limit is not an image spending cap. Native markup plus true is rejected. Internal selection is not passed into strict provider settings validation.

Quote response includes `protocol`, `mainModel` (null for direct), `components`, `policy`, and `effectiveSettings.use_responses`. Stored task settings expose `use_responses`. Public capabilities expose canonical `protocols`, default `protocol: images-generations`, `mainModel: null`, `responsesMainModel: gpt-6-luna`. Existing public pricing key `directFixedV2` now publishes immutable policy version `openai-direct-fixed-format-v4`. Shared fields: `inputMaxEdge:2048`, `inputTileSize:512`, `inputBaseTokens:256`, `inputTokensPerTile:256`, `inputUsdMicrosPerToken:8`, `responsesMainModel:'gpt-6-luna'`, `responsesBaseUsdMicros:4096`, `responsesPromptBytesPerUsdMicro:8`, `responsesInputUsdMicrosPerFile:2048`. `originalInputCount` is server-derived from original upload tokens, excluding auxiliaries; arbitrary client counts are rejected by the request whitelist.

v4 is an estimated fixed selling policy, not an official image tokenizer: fit trusted oriented metadata into 2048 square without upscale for pricing only, ceil fitted dimensions, count 512 tiles; reserve `(256+256*tiles)*8` USD micros per input, including auxiliary. Uploaded pixels are not compressed or resized by this estimate. Sizes are validated, not price multipliers. Luna adds 4096 + ceil(prompt UTF8 bytes / 8) + 2048 per original, not per auxiliary. Direct outer reserve is zero; SVG author reserve remains independent. Multiply reserve by 16, apply existing format/resolution floors, ceil cents. Final server quote is authoritative, fixed at admission; no after-cost debit. Actual procurement may differ, platform covers variance. Unknown dimensions should be pending in client estimates.

## Operator authorization (no live proof)

Parent/operator creates an absolute-path regular JSON file owned by current UID or root, mode exactly 0600, not a symlink. Set `OPENAI_IMAGES_V3_OPERATOR_AUTHORIZATION_FILE` to its path. Do not reuse v2/Terra authorization as proof. Schema:

```json
{
  "version": 3,
  "configurationFingerprint": "<configurationFingerprint(runtime) for exact API key/proxy configuration>",
  "mainModel": "gpt-6-luna",
  "imageModels": ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
  "operations": ["generation", "edit", "mask", "markup", "gif", "svg"],
  "protocols": ["images-generations", "images-edits", "responses-background"],
  "method": "operator-authorized-without-live-test",
  "authorizedAt": "<past/current ISO timestamp>"
}
```

Authorization is not conformance testing: new feature liveConformance remains not-verified. No credentials, private config or paid calls were used for implementation. Old runtime recovery is not blocked by new authorization. Historical v1/v2/v3 snapshots retain their formulas and shapes. Old exact admitted keys are checked before current feature readiness, pricing and capacity; historical omission does not gain the new hash discriminator. New hashes bind explicit false/true. Direct results use local raw receipts; uncertainty never authorizes repeat POST or provider GET recovery. Process owns admitted jobs after browser disconnect. All runners are scheduled without awaiting image generation in the HTTP admission handler.

Backend fixture changes pin existing Terra execution tests explicitly to v3; new tests cover v4 rather than changing historical identities. Frontend fixtures are intentionally untouched.

# Production Alipay adapter (C2a only, NOT enabled)

Runtime, router, UI and reconciliation wiring are implemented; see `payment-runtime.md`. Real recharge remains disabled until owner configuration, deployment and live verification are complete. Never expose loader results, keys, SDK instances, forms or provider errors via public status/DTOs/logs.

## Operator configuration

- `ALIPAY_MODE=production` (any other mode returns null).
- `ALIPAY_APP_ID=2021000000000000`, example only; replace the matching allowlisted APP_ID in lib/alipay-production-config.js with your approved application ID before a private deployment.
- `ALIPAY_SELLER_ID`: owner PID, exactly 16 decimal digits beginning 2088.
- `APP_ORIGIN`: canonical HTTPS origin, no slash/path/query/fragment/credentials; example origin `https://studio.example.com:5578`.
- `ALIPAY_GATEWAY`: omit or exactly `https://openapi.alipay.com/gateway.do`.
- `ALIPAY_KEY_TYPE`: `PKCS1` (default) or explicitly `PKCS8`, matching the original private-key file. The official SDK supports both; the application does not convert between them.
- `ALIPAY_PRIVATE_KEY_FILE`, `ALIPAY_PUBLIC_KEY_FILE`: absolute regular non-symlink files, effective process UID owned, exactly mode 0600, 1..16384 bytes. Deployment operator must arrange UID ownership (intended deployment UID 1000); the agent creates no production keys.

Files contain original canonical raw base64: no PEM, spaces or embedded whitespace. One terminal LF or CRLF is accepted as a text-file delimiter and omitted from the SDK value; original files and key encodings are unchanged. Multiple terminal lines or other whitespace are rejected. Application private key must be original DER RSA >=2048 in the explicitly configured PKCS1 or PKCS8 format; public key must be **Alipay verification public key**, SPKI DER RSA >=2048, NOT the application public key. They are not a matching pair. Confirm app/private/application-public ownership in the platform separately. Incorrect formats must be supplied correctly by the operator, never converted by this adapter. Private/public contents are read only at runtime. Open uses O_NOFOLLOW, lstat/fstat identity comparison and bounded reads; trusted parent directories are an explicit assumption, not full-path race protection.

## Consumer API and caching

`loadProductionAlipayConfig(env = process.env)` from `lib/alipay-production-config.js` returns a frozen internal config or null for absent/invalid configuration. All failures have the same disabled result; no underlying error/cause is exposed. Initialize/cache once at runtime startup/first initialization, NOT for every public-user request. Null disables payments only, not image application availability. There is deliberately no public configuration status API.

`createProductionAlipayClient(config, { Sdk, clock } = {})` from `lib/alipay-production-client.js` accepts only the original loader-issued config; default Sdk is the official named CJS `AlipaySdk` 4.14.0. Injection is a trusted test seam, never an environment-selected mock. Returns a frozen client:

- `binding`: frozen `{mode, appId, sellerId}` suitable for accepted `createProductionPayments(config, client)`.
- `exec(method, biz, binding)`: only query/close; biz exactly `{out_trade_no: 'pr' + 32 lowercase hex}`; binding must match. Calls `sdk.exec(method, {bizContent, timestamp}, {validateSign:true})`, awaits official signature verification, requires object response (including business errors), returns `{verified:true,binding,response}`. No refund/auth-token overrides or raw-response fallback. Generic sanitized rejection without cause.
- `verify(fullParams)`: checks own app/seller/RSA2, clones the COMPLETE parameter map, passes it unchanged to `checkNotifySignV2`, awaits strict boolean true; returns false on any failure. C2b must not filter fields before this call.
- `page(order)`: internal immutable full owned raw order snapshot, NOT public DTO/input. Requires binding, pr ID, amount 1..100000 fen, consistent creditMicros, credit policy version 1, pending/uncredited, account/key/creation/expiry context. C2b must authenticate ownership before obtaining and freezing this snapshot. Unknown caller fields are never spread to SDK. Returns internal signed POST HTML using fixed notify `/api/payments/notify` and return `/payments/return`, exact decimal amount, product FAST_INSTANT_TRADE_PAY and fixed subject. No SDK network request for page generation.

Absolute stored `expiresAt` is rounded down to seconds, never renewed on retries; refuse <1 minute remaining or >15 days ahead. Old-order query/close remains possible. Formatting uses fixed UTC+08 (Asia/Shanghai conventional China Alipay interpretation), NOT a claim that source specifies timezone. Request timestamp is explicitly pinned too: SDK 4.14.0 types have no timezoneOffset; its default util uses host-local timestamp, so adapter supplies the timestamp request field. Page source reviewed in supplied contract: https://aipay.alipay.com/docs/vibe-pay/ai-web-app-payment-qianyi/api-list/alipay-trade-page-pay.md (fetched 2026-10-29), absolute time_expire 1m..15d, timezone unspecified.

C2b must validate form gateway and strip auto-submit script before manual submit, implement/validate real notify and return routes, preserve signed evidence and core financial authority, and never treat return parameters as proof of payment. No route/UI/browser validation has occurred in C2a. Configuration and adapter existence are not production readiness.

## Evidence

Pinned package exports/types/source inspected: package.json, dist/commonjs/index.d.ts, src/types.ts, src/alipay.ts and timestamp/sign portions of src/util.ts. SDK uses named CJS constructor; declared keyType PKCS1 or PKCS8, RSA2, timeout 10000, camelcase false; public key always supplied. Focused tests generate synthetic keys and 0600 temporary files, use actual signed POST forms and SDK response verification with mocked `require('urllib').default.request`. A process-isolated test file blocks Socket.connect, tls.connect and DNS lookup before SDK load and restores transport mocks. A deliberate wrong-hook test invokes the actual urllib default request path against a reserved .invalid hostname with no allowed hosts; it proves the miss hits the local deny guard, not the wrong hook. Signed-response tests assert exactly three intercepted POSTs at the fixed gateway. Final focused run: 5/5; full suite: 471/471. Never enable SDK debug logging in production (SDK itself can log signed request/response details).

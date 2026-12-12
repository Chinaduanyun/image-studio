# Payment runtime integration

The process pins one configuration/client/core capability on first use. Production uses the production loader and adapter only; invalid production configuration is unavailable, never sandbox fallback. A configuration change requires process restart. Public account fields: `paymentsAvailable`, `paymentMode`, `paymentAppId`; legacy `sandboxPaymentsAvailable` is true only for sandbox. No seller ID, keys, paths or loader errors are public.

Existing URLs remain: `GET /payments`, neutral `GET /payments/return`, `GET|POST /api/payments`, `POST /api/payments/:id/query|close`, and unauthenticated signed `POST /api/payments/notify`. Production refund endpoints return 403 before adapter invocation. Close requires `{confirmedOrderId, confirmedAmountFen}`. Create accepts fixed `small|twenty|medium` with no amount override, or `custom` ASCII decimal normalized to two fractional digits, and a stable intent `key`. Terminal/near-expiry replay returns 400 with safe order and `PAYMENT_INTENT_TERMINAL|PAYMENT_INTENT_EXPIRED`, never a new intent automatically.

Production list returns `{mode,appId,isAdmin,balanceMicros,orders}` from the authenticated account, last twenty safe DTOs. Browser pins server HTML mode/app ID, checks list handshake, and scopes stored intents by mode/app/account/token. It reconstructs hidden-only forms and manually POSTs only the matching official gateway path. Return query parameters never establish credit.

After listen, production reconciliation selects at most five due matching pending orders from the entire store per cycle, two concurrent queries, with one-minute to fifteen-minute in-memory backoff and oldest-attempt fairness. It never creates, closes or refunds. Shutdown stops scheduling and drains active core operations before writer-lock release. Fatal-store readiness fails closed; raw provider errors are not logged.

Validation: `npm test`, `npm run check`, `node test/browser-production-payments.cjs`. Browser harness uses existing external Playwright, disposable password-bound v2 data, pre-consumer config/client replacement and fail-closed server outbound guards. Cashier POSTs are intercepted, never sent. Screens/logs are under `/tmp/alipay-production-20261029/integration-*`.

This is not live-payment acceptance. Real seller ownership/configuration, key installation, deployment and user-authorized small-amount live verification remain operator/parent tasks. No NAS enablement is authorized by these tests.

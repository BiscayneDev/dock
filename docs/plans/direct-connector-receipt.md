# Direct Chief receipt v1

This is an unconnected server-side projection. No endpoint, feature switch, database change or worker uses it. The current connector POST can schedule execution and ignores negotiation headers. Never probe support by submitting work.

## What a future reader needs

1. Authenticate the live connection and independently pin the current owner, workspace, connection, opaque link and generation. Negotiate v1 before submission. This subset covers only projectless direct Chief requests using the vic key and a stable lowercase 64-hex client ID.
2. Treat a 201 or replayed 200 run ID as a candidate. The legacy lookup checks only connection and client ID. A display name cannot establish attribution. After a lost response keep the original key and treat the outcome as unknown.
3. Read the exact committed receipt through a protected lookup, using the original request and candidate ID. Never construct the record from the ACK, caller fields, ordinary task rows or a text notification. The fingerprint covers the trimmed UTF-8 message. Keep it private.
4. A null projection means no proof. An acceptance with a null event can support a 202 acceptance read. A terminal projection can support a 200 acceptance read. An ordinary status read returns only the event or a pending response. Keep acceptance metadata out of signed events. Supply the projected event ID to the existing webhook sender.

Sequence 1 is the only revision. Duplicate reads must reproduce the same event. Reject conflicting copies under the same identity before delivery. A saved result requires separately committed nonblank output. A succeeded run can lack one. Neither status nor storage proves delivery, approval, billing or business completion.

## Activation hold

Before wiring a route, prove atomic enrollment and request uniqueness, owner and revocation checks at write and read, and a lease- and attempt-fenced immutable terminal write with protected output. Cover cancellation, old workers, interrupted commits and same-key recovery. The formatter cannot enforce these storage invariants. A staged reservation cancellation exercises only that outcome.

Run the offline contract and legacy tests with Node 22 or newer.

    node --experimental-strip-types --test test/connector-receipt.test.mjs test/connector.test.mjs test/connector-url.test.mjs

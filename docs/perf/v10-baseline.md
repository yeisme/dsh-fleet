# V10 W0 performance baseline

Measured from committed artifacts with local fixture data.

## Bundle

| Metric | Bytes |
|---|---:|
| client.js raw | 5892094 |
| client.js gzip level 6 | 1141407 |

Breakdown

- bundle-prefix: 114917 bytes
- legacy: 3819490 bytes
- styles: 1957687 bytes

## SSE fixture payload

- Fixture: fixtures/fleet.json (busy)
- Pane count: 10
- Full state: 7027 bytes
- Single-pane delta: 733 bytes
- Reduction: 89.57%

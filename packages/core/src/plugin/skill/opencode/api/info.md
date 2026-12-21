# info

## GET /api/info

Return the server identity, connection URLs, paths, and readiness status.

Returns: `ServerInfo`

## Types

- `ServerInfo`: `{ version, pid, hostname, urls, paths, capabilities }`

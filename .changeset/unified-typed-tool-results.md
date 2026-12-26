---
'@modelcontextprotocol/client': minor
'@modelcontextprotocol/server': minor
---

Support [SEP-3676](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3676) typed tool results for the planned MCP revision `2027-03-30` over HTTP and stdio. Clients using `versionNegotiation: { mode: 'auto' }` prefer March. To serve both March and July after reviewing your tool outputs, set `modernVersions: ['2027-03-30', '2026-07-28']` on `createMcpHandler` or `serveStdio`. Existing servers keep their current versions by default.

Use `registerValueTool` or `registerTypedTool` for one handler across revisions and `callToolValue` to receive its value. March requires an output schema on every listed tool. Earlier revisions keep `content` and optional `structuredContent`.

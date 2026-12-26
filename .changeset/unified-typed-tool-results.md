---
'@modelcontextprotocol/client': minor
'@modelcontextprotocol/server': minor
---

Add experimental support for [SEP-3676](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3676) over HTTP and stdio. Enable `experimentalTypedResults` on both endpoints to negotiate `draft-sep-3676`. Use `registerValueTool` or `registerTypedTool` to serve a single handler across revisions and `callToolValue` to receive a validated value. Released revisions keep their existing tool result formats.

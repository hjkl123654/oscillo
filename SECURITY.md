# Security Policy

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories for `hjkl123654/oscillo` rather than opening a public issue.

## Security Model
- Oscillo binds exclusively to `127.0.0.1` by default.
- Control endpoints under `/_oscillo/*` verify loopback `Host` headers and block cross-origin mutating `Origin` headers.
- Credentials (`Authorization`, `x-api-key`, `x-goog-api-key`, `Cookie`, URL API key query params, and common inline token formats) are redacted before persistence or cassette export.
- Never run Oscillo bound to a public interface (`0.0.0.0`) on an untrusted network.

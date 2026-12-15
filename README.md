# app-pastebin

Self-contained Pastebin server and ephemeral code-sharing workbench built with strict TypeScript, `Bun.serve`, and `bun:sqlite` (WAL mode), featuring transactional **burn-after-read** self-destruction, TTL expiration, constant-time SHA-256 delete-token authentication, and XSS-hardened HTML/raw views.

Live Demo (Static Browser Vault Mode): `https://jmjlabs.github.io/app-pastebin/`

---

## System Intention & Functional Specification

The engineering goal of `app-pastebin` is to deliver a secure, fast snippet storage and sharing service capable of serving raw text to CLI pipelines (`curl`) and formatted line-numbered views to browsers without stored-XSS vectors or race conditions:

1. **Snippet Ingestion & Payload Bounding (`POST /api/pastes`):** Validates UTF-8 byte size ceilings (`413 Payload Too Large`), assigns unbiased 10-character cryptographic Base62 slugs ($62^{10} pprox 8.39 	imes 10^{17}$ space), and issues a one-time secret `deleteToken` persisted exclusively as a SHA-256 hex digest.
2. **Visibility Tiers (`public` vs. `unlisted`):** Exposes recent non-expired `public` pastes in the discovery feed (`GET /api/pastes`) while isolating `unlisted` and `burnAfterRead` snippets to direct-slug access only.
3. **Transactional Burn-After-Read Self-Destruction:** Wraps paste retrieval and row deletion inside an immediate SQLite transaction so a single-view paste is guaranteed to be delivered at most once across concurrent readers.
4. **TTL Expiration & Lazy/Active Reaping:** Enforces per-snippet `expiresInSeconds` deadlines, returning `410 Gone` and purging expired records automatically on read or feed listing.
5. **Dual Raw (`GET /raw/:id`) & Hardened HTML (`GET /p/:id`) Views + Token Deletion (`DELETE /api/pastes/:id`):** Serves raw `text/plain` with `X-Content-Type-Options: nosniff`, renders HTML-escaped line-numbered views under `Content-Security-Policy: default-src 'none'`, and authenticates deletions via `timingSafeEqual`.

---

## Architecture & Data Flow

```text
+-------------------------------------------------------------------------+
|                 HTTP Client / CLI (curl) / Browser UI                   |
|  POST /api/pastes | GET /api/pastes/:id | GET /raw/:id | GET /p/:id     |
+---------+---------+----------+----------+------+-------+-------+--------+
          |                    |                 |               |
          v                    +--------+--------+-------+-------+
+--------------------+                  |                |
| Crypto & Sanitizer |                  v                v
| - Unbiased Base62  |     +-------------------------+  +-----------------+
| - SHA-256 token    |     | PastebinStore (SQLite)  |  | Hardened Views  |
| - timingSafeEqual  |     | - Atomic consumePaste() |  | - HTML escaping |
+---------+----------+     |   (view++ or DELETE)    |  | - CSP: none     |
          |                | - TTL expiry reaper     |  | - nosniff raw   |
          +--------------->+-------------------------+  +-----------------+
```

---

## Module Responsibilities

| Module | Path | Responsibility |
| :--- | :--- | :--- |
| **Types & Contracts** | `src/types.ts` | Paste metadata/document interfaces, visibility unions, and service configuration schemas. |
| **Crypto & Escaping** | `src/crypto.ts` | Rejection-sampled unbiased Base62 slug generator, `base64url` delete tokens, SHA-256 hashing, `timingSafeEqual` verification, and HTML entity escaping. |
| **SQLite WAL Store** | `src/store.ts` | Persistent `pastes` schema, transactional `consumePaste` (burn-after-read + TTL enforcement), public feed query, and authenticated deletion. |
| **HTTP Router & Views** | `src/app.ts`, `src/ui.ts` | REST endpoints, `Bearer` / `X-Delete-Token` extraction, `nosniff` + `CSP` security headers, and editorial `#FAF9F6` workbench UI. |
| **Universal Pages Client** | `src/client.ts`, `public/*` | Dual-mode frontend operating against `Bun.serve` locally or standalone on GitHub Pages via Web Crypto SHA-256 + `localStorage` burn-after-read vault. |
| **Server Entrypoint** | `src/index.ts` | Environment configuration (`PORT`, `DB_PATH`) and `Bun.serve` bootstrap. |

---

## Design Decisions & Trade-offs

1. **Rejection-Sampled Cryptographic Random Slugs vs. Hash-of-Content Slugs**
   - *Decision:* Generate random 10-character Base62 IDs from `crypto.randomBytes` (rejecting bytes $\ge 248$ to avoid `256 % 62` modulo bias) rather than content-addressing pastes by `SHA-256(content)`.
   - *Trade-off:* Content-hashed slugs leak whether a specific secret/config exists via chosen-plaintext probing and prevent two users from having independent TTL/burn lifecycles on identical text; random 60-bit slugs eliminate content oracle attacks completely.
2. **Hashed One-Time `deleteToken` vs. Mandatory User Accounts**
   - *Decision:* Return a 192-bit random `deleteToken` upon `201 Created` and store only `SHA-256(deleteToken)` in SQLite, verified in constant time via `timingSafeEqual`.
   - *Trade-off:* Allows anonymous CLI and browser users to revoke pastes cleanly without session cookies or OAuth databases, while ensuring a database read-only backup leak never exposes valid deletion credentials.
3. **Exclusion of `burnAfterRead` from Creation Consumption & Public Feed**
   - *Decision:* Return only `PasteMetadata` (plus URLs and `deleteToken`) on `POST /api/pastes` without incrementing `views`, and hide `burn_after_read = 1` rows from `GET /api/pastes`.
   - *Trade-off:* Ensures the author receives a shareable link that remains intact until the intended recipient performs the first `GET /p/:id`, `GET /raw/:id`, or `GET /api/pastes/:id`.

---

## Time & Space Complexity

| Operation | Time Complexity | Space Complexity | Notes |
| :--- | :---: | :---: | :--- |
| Create Paste (`POST /api/pastes`) | $O(B + \log N)$ | $O(B)$ | $B =$ UTF-8 byte length ($\le 512	ext{ KiB}$); indexed PK insert. |
| Consume / Burn Paste (`GET`) | $O(B + \log N)$ | $O(B)$ | Single SQLite transaction (`SELECT` + `UPDATE` or `DELETE`). |
| Public Feed (`GET /api/pastes`) | $O(K + E \log N)$ | $O(K)$ | Composite index `(visibility, created_at DESC)`, $K \le 100$ metadata rows (zero content column load). |
| Delete Paste (`DELETE`) | $O(\log N)$ | $O(1)$ | PK lookup + constant-time 64-byte hex digest comparison. |

---

## Edge Cases Handled

- **Stored XSS via HTML/SVG Polyglot Pastes:** Raw responses enforce `Content-Type: text/plain; charset=utf-8` paired with `X-Content-Type-Options: nosniff`, while `/p/:id` escapes `& < > " '` and locks down `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`.
- **Multi-Byte UTF-8 Payload Bypass:** Enforces `maxContentBytes` against `Buffer.byteLength(content, "utf8")` rather than `String.prototype.length` (UTF-16 code units), preventing 4-byte emoji/CJK floods from exceeding byte limits.
- **Modulo Bias in Base62 Random IDs:** `256` is not divisible by `62` (`256 = 4 * 62 + 8`); discarding random bytes $\ge 248$ guarantees every character in `[0-9A-Za-z]` is selected with exact $1/62$ uniform probability.
- **Concurrent Race on Burn-After-Read:** Executing `SELECT` and `DELETE` inside `db.transaction(...)` serializes writers in SQLite WAL so two simultaneous requests cannot both read a burn-after-read secret.

---

## Usage & Verification Commands

```bash
# Install dependencies
bun install

# Typecheck & lint strict TypeScript
make lint

# Run unit & security integration test suite
make test

# Build production Bun bundle into ./dist
make build

# Start server locally on http://localhost:3001
make dev
```

---

## Key Engineering Learnings

- **Omitting `content` from Feed Queries (`'' AS content`):** When a SQLite table stores up to `512 KiB` text blobs inline, projecting only metadata columns in `listPublicFeed` prevents unnecessary overflow-page I/O across dozens of rows.
- **Defense-in-Depth Headers on User-Supplied Text Endpoints:** `text/plain` alone was historically insufficient against legacy MIME-sniffing browsers; pairing `X-Content-Type-Options: nosniff` with `Cache-Control: no-store` ensures sensitive or ephemeral snippets are neither MIME-executed nor cached on shared proxies.

---

## License

MIT License © 2026 Jinto Josan / jmjlabs

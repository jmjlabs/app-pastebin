import { Database } from "bun:sqlite";
import {
  generateDeleteToken,
  generateRandomSlug,
  hashTokenSha256,
  verifyTokenConstantTime,
} from "./crypto";
import type {
  CreatePasteInput,
  CreatePasteResult,
  PasteDocument,
  PasteMetadata,
  PasteVisibility,
  PastebinConfig,
} from "./types";

interface PasteRow {
  id: string;
  title: string;
  content: string;
  language: string;
  visibility: PasteVisibility;
  size_bytes: number;
  created_at: number;
  expires_at: number | null;
  burn_after_read: number;
  views: number;
  delete_token_hash: string;
}

const ALLOWED_LANGUAGES = new Set([
  "plaintext",
  "typescript",
  "javascript",
  "rust",
  "go",
  "java",
  "python",
  "sql",
  "json",
  "yaml",
  "markdown",
  "bash",
  "html",
  "css",
]);

export class PastebinError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "PastebinError";
    this.statusCode = statusCode;
  }
}

export class PastebinStore {
  private readonly db: Database;
  private readonly config: PastebinConfig;

  constructor(config: PastebinConfig) {
    this.config = config;
    this.db = new Database(config.dbPath, { create: true });
    this.initializeSchema();
  }

  private initializeSchema(): void {
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pastes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        language TEXT NOT NULL,
        visibility TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER,
        burn_after_read INTEGER NOT NULL DEFAULT 0,
        views INTEGER NOT NULL DEFAULT 0,
        delete_token_hash TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_pastes_public_feed
        ON pastes(visibility, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_pastes_expires
        ON pastes(expires_at) WHERE expires_at IS NOT NULL;
    `);
  }

  public createPaste(input: CreatePasteInput, nowMs = Date.now()): CreatePasteResult {
    if (typeof input.content !== "string" || input.content.length === 0) {
      throw new PastebinError("Paste content must be a non-empty string", 400);
    }

    const sizeBytes = Buffer.byteLength(input.content, "utf8");
    if (sizeBytes > this.config.maxContentBytes) {
      throw new PastebinError(
        `Paste exceeds maximum size of ${this.config.maxContentBytes} bytes`,
        413
      );
    }

    const rawTitle = (input.title ?? "Untitled Snippet").trim();
    const title = rawTitle.length > 0 ? rawTitle.slice(0, 120) : "Untitled Snippet";

    const rawLang = (input.language ?? "plaintext").trim().toLowerCase();
    const language = ALLOWED_LANGUAGES.has(rawLang) ? rawLang : "plaintext";

    const visibility: PasteVisibility =
      input.visibility === "unlisted" ? "unlisted" : "public";

    let expiresAt: number | null = null;
    if (input.expiresInSeconds !== undefined && input.expiresInSeconds !== null) {
      if (!Number.isFinite(input.expiresInSeconds) || input.expiresInSeconds <= 0) {
        throw new PastebinError("expiresInSeconds must be a positive number", 400);
      }
      expiresAt = nowMs + Math.round(input.expiresInSeconds * 1000);
    }

    const burnAfterRead = Boolean(input.burnAfterRead);
    const deleteToken = generateDeleteToken();
    const tokenHash = hashTokenSha256(deleteToken);

    let id = "";
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate = generateRandomSlug(this.config.slugLength);
      const exists = this.db.query("SELECT 1 FROM pastes WHERE id = ?").get(candidate);
      if (!exists) {
        id = candidate;
        break;
      }
    }
    if (!id) {
      throw new PastebinError("Failed to allocate unique paste identifier", 500);
    }

    this.db
      .query(
        `INSERT INTO pastes (
          id, title, content, language, visibility, size_bytes,
          created_at, expires_at, burn_after_read, views, delete_token_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        id,
        title,
        input.content,
        language,
        visibility,
        sizeBytes,
        nowMs,
        expiresAt,
        burnAfterRead ? 1 : 0,
        tokenHash
      );

    return {
      metadata: {
        id,
        title,
        language,
        visibility,
        sizeBytes,
        createdAt: nowMs,
        expiresAt,
        burnAfterRead,
        views: 0,
      },
      deleteToken,
    };
  }

  /**
   * Atomically reads a paste, increments its view counter, and—if `burnAfterRead` is set—
   * deletes the row within the same SQLite transaction so concurrent readers can never
   * double-read a single-view secret paste.
   */
  public consumePaste(
    id: string,
    nowMs = Date.now()
  ): { status: "OK"; paste: PasteDocument } | { status: "EXPIRED" } | { status: "NOT_FOUND" } {
    const tx = this.db.transaction(
      (): { status: "OK"; paste: PasteDocument } | { status: "EXPIRED" } | { status: "NOT_FOUND" } => {
        const row = this.db
          .query("SELECT * FROM pastes WHERE id = ?")
          .get(id) as PasteRow | null;

        if (!row) {
          return { status: "NOT_FOUND" };
        }

        if (row.expires_at !== null && row.expires_at <= nowMs) {
          this.db.query("DELETE FROM pastes WHERE id = ?").run(id);
          return { status: "EXPIRED" };
        }

        const updatedViews = row.views + 1;
        if (row.burn_after_read === 1) {
          this.db.query("DELETE FROM pastes WHERE id = ?").run(id);
        } else {
          this.db
            .query("UPDATE pastes SET views = ? WHERE id = ?")
            .run(updatedViews, id);
        }

        return {
          status: "OK",
          paste: {
            id: row.id,
            title: row.title,
            content: row.content,
            language: row.language,
            visibility: row.visibility,
            sizeBytes: row.size_bytes,
            createdAt: row.created_at,
            expiresAt: row.expires_at,
            burnAfterRead: row.burn_after_read === 1,
            views: updatedViews,
          },
        };
      }
    );

    return tx();
  }

  /**
   * Lists recent `public`, non-expired, non-burn-after-read pastes for discovery feed.
   * Unlisted and burn-after-read pastes are strictly excluded from public enumeration.
   */
  public listPublicFeed(limit = 20, nowMs = Date.now()): PasteMetadata[] {
    this.purgeExpired(nowMs);
    const clamped = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = this.db
      .query(
        `SELECT id, title, '' AS content, language, visibility, size_bytes,
                created_at, expires_at, burn_after_read, views, '' AS delete_token_hash
         FROM pastes
         WHERE visibility = 'public'
           AND burn_after_read = 0
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(nowMs, clamped) as PasteRow[];

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      language: r.language,
      visibility: r.visibility,
      sizeBytes: r.size_bytes,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      burnAfterRead: r.burn_after_read === 1,
      views: r.views,
    }));
  }

  public deletePaste(
    id: string,
    providedToken: string | null
  ): "DELETED" | "NOT_FOUND" | "UNAUTHORIZED" {
    const row = this.db
      .query("SELECT delete_token_hash FROM pastes WHERE id = ?")
      .get(id) as { delete_token_hash: string } | null;

    if (!row) {
      return "NOT_FOUND";
    }

    if (!providedToken || !verifyTokenConstantTime(providedToken, row.delete_token_hash)) {
      return "UNAUTHORIZED";
    }

    this.db.query("DELETE FROM pastes WHERE id = ?").run(id);
    return "DELETED";
  }

  public purgeExpired(nowMs = Date.now()): number {
    const res = this.db
      .query("DELETE FROM pastes WHERE expires_at IS NOT NULL AND expires_at <= ?")
      .run(nowMs);
    return res.changes;
  }

  public close(): void {
    this.db.close();
  }
}

export type PasteVisibility = "public" | "unlisted";

export interface PasteMetadata {
  id: string;
  title: string;
  language: string;
  visibility: PasteVisibility;
  sizeBytes: number;
  createdAt: number;
  expiresAt: number | null;
  burnAfterRead: boolean;
  views: number;
}

export interface PasteDocument extends PasteMetadata {
  content: string;
}

export interface CreatePasteInput {
  title?: string;
  content: string;
  language?: string;
  visibility?: PasteVisibility;
  expiresInSeconds?: number | null;
  burnAfterRead?: boolean;
}

export interface CreatePasteResult {
  metadata: PasteMetadata;
  deleteToken: string;
}

export interface PastebinConfig {
  dbPath: string;
  maxContentBytes: number;
  slugLength: number;
}

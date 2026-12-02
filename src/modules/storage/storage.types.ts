export interface UploadInput {
  storageKey: string;
  content: Buffer;
  mimeType: string;
}

// Referência devolvida pelo upload. A storageKey é opaca para o consumidor e é
// a única coisa necessária para download, delete e getUrl.
export interface StoredObject {
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
}

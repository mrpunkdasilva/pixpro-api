export enum ImageStatus {
  UPLOADED = 'UPLOADED',
  PROCESSING = 'PROCESSING',
  DONE = 'DONE',
  FAILED = 'FAILED',
  // O objeto não existe mais no storage (limpeza de abandonados); terminal.
  EXPIRED = 'EXPIRED',
}

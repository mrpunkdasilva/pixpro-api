export type StorageObjectEventKind = 'object.created' | 'object.deleted';

export interface StorageObjectEvent {
  kind: StorageObjectEventKind;
  storageKey: string;
}

export interface ParsedStorageNotification {
  notificationType: string;
  events: StorageObjectEvent[];
}

/** Corpo assinado corretamente, mas que não é uma notificação reconhecível. */
export class InvalidStorageNotificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidStorageNotificationError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// Só strings não vazias viram chave: o valor vai direto para filtros do
// MongoDB, e um objeto ali seria interpretado como operador.
const readKey = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

/**
 * Traduz a notificação do Cloudinary para eventos neutros de storage:
 * - `upload`: { public_id } → object.created
 * - `delete`: { resources: [{ public_id }] } → object.deleted (um por recurso)
 * Outros tipos (eager, rename, moderation...) são aceitos e ignorados.
 */
export function parseStorageNotification(
  rawBody: Buffer,
): ParsedStorageNotification {
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new InvalidStorageNotificationError('Corpo não é um JSON válido.');
  }

  if (!isRecord(payload) || typeof payload.notification_type !== 'string') {
    throw new InvalidStorageNotificationError(
      'Campo notification_type ausente.',
    );
  }

  const notificationType = payload.notification_type;

  if (notificationType === 'upload') {
    const storageKey = readKey(payload.public_id);
    if (!storageKey) {
      throw new InvalidStorageNotificationError(
        'Notificação de upload sem public_id.',
      );
    }
    return {
      notificationType,
      events: [{ kind: 'object.created', storageKey }],
    };
  }

  if (notificationType === 'delete') {
    if (!Array.isArray(payload.resources)) {
      throw new InvalidStorageNotificationError(
        'Notificação de remoção sem resources.',
      );
    }
    const events = payload.resources
      .map((resource) =>
        isRecord(resource) ? readKey(resource.public_id) : null,
      )
      .filter((key): key is string => key !== null)
      .map((storageKey): StorageObjectEvent => ({
        kind: 'object.deleted',
        storageKey,
      }));
    return { notificationType, events };
  }

  return { notificationType, events: [] };
}

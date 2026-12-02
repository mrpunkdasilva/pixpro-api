import {
  InvalidStorageNotificationError,
  parseStorageNotification,
} from './storage-webhook.parser';

const body = (payload: unknown) => Buffer.from(JSON.stringify(payload));

describe('parseStorageNotification', () => {
  it('converte upload em object.created', () => {
    expect(
      parseStorageNotification(
        body({ notification_type: 'upload', public_id: 'p/a.jpg' }),
      ),
    ).toEqual({
      notificationType: 'upload',
      events: [{ kind: 'object.created', storageKey: 'p/a.jpg' }],
    });
  });

  it('converte cada recurso removido em object.deleted, ignorando entradas inválidas', () => {
    expect(
      parseStorageNotification(
        body({
          notification_type: 'delete',
          resources: [
            { public_id: 'p/a.jpg' },
            { public_id: { $ne: null } },
            null,
            { public_id: 'processed/b.webp' },
          ],
        }),
      ),
    ).toEqual({
      notificationType: 'delete',
      events: [
        { kind: 'object.deleted', storageKey: 'p/a.jpg' },
        { kind: 'object.deleted', storageKey: 'processed/b.webp' },
      ],
    });
  });

  it('aceita e ignora tipos sem efeito no ciclo de vida', () => {
    expect(
      parseStorageNotification(
        body({ notification_type: 'eager', public_id: 'p/a.jpg' }),
      ),
    ).toEqual({ notificationType: 'eager', events: [] });
  });

  it.each([
    ['JSON inválido', Buffer.from('{oops')],
    ['array no lugar de objeto', body([])],
    ['sem notification_type', body({ public_id: 'a' })],
    ['upload sem public_id', body({ notification_type: 'upload' })],
    [
      'public_id que não é string',
      body({ notification_type: 'upload', public_id: { $gt: '' } }),
    ],
    ['delete sem resources', body({ notification_type: 'delete' })],
  ])('rejeita %s', (_label, raw) => {
    expect(() => parseStorageNotification(raw)).toThrow(
      InvalidStorageNotificationError,
    );
  });
});

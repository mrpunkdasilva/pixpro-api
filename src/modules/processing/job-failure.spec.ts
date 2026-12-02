import { HttpException } from '@nestjs/common';
import {
  StorageObjectNotFoundError,
  StorageOperationError,
} from '../storage/errors/storage.errors';
import { describeJobFailure, runJobStep } from './job-failure';

describe('runJobStep', () => {
  it('shares only three automatic retries across job stages with exponential backoff', async () => {
    const retries = { count: 0 };
    const wait = jest.fn().mockResolvedValue(undefined);
    const unavailable = Object.assign(new Error('offline'), {
      code: 'SERVICE_UNAVAILABLE',
    });
    const download = jest
      .fn()
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce(Buffer.alloc(1));
    await runJobStep(download, retries, wait);
    const inference = jest.fn().mockRejectedValue(unavailable);

    await expect(runJobStep(inference, retries, wait)).rejects.toBe(
      unavailable,
    );
    expect(inference).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[1000], [2000], [4000]]);
    expect(retries.count).toBe(3);
  });

  it('does not retry a storage provider rejection', () => {
    const error = new StorageOperationError('download', { http_code: 403 });
    expect(describeJobFailure(error)).toMatchObject({
      code: 'PROVIDER_REJECTED',
      transient: false,
    });
  });

  it('fails immediately when the original is missing', async () => {
    const missing = new StorageObjectNotFoundError('private/original.jpg');
    const download = jest.fn().mockRejectedValue(missing);
    const wait = jest.fn();
    await expect(runJobStep(download, { count: 0 }, wait)).rejects.toBe(
      missing,
    );
    expect(download).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    expect(describeJobFailure(missing)).toMatchObject({
      code: 'ORIGINAL_UNAVAILABLE',
      transient: false,
    });
    expect(describeJobFailure(missing).message).not.toContain('private/');
  });
  it.each([
    [new HttpException('Limite temporário', 429), 'SERVICE_UNAVAILABLE', true],
    [new HttpException('Formato recusado', 415), 'INVALID_INPUT', false],
    [new HttpException('Sem acesso', 401), 'PROVIDER_REJECTED', false],
    [new StorageOperationError('download'), 'SERVICE_UNAVAILABLE', true],
    [
      new StorageOperationError('download', { http_code: 'unavailable' }),
      'SERVICE_UNAVAILABLE',
      true,
    ],
    [{ retriable: true }, 'SERVICE_UNAVAILABLE', true],
  ])(
    'classifica falhas de dependências em retries automáticos',
    (error, code, transient) => {
      expect(describeJobFailure(error)).toMatchObject({ code, transient });
    },
  );

  it('trata mensagens sem metadados de erro como falha permanente genérica', () => {
    expect(describeJobFailure('unexpected')).toMatchObject({
      code: 'PROCESSING_FAILED',
      transient: false,
    });
  });
});

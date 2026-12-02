import { DeadLetterQueueService } from './dead-letter-queue.service';

describe('DeadLetterQueueService', () => {
  it('stores failure entries with default type and retryability', () => {
    const queue = new DeadLetterQueueService();

    queue.enqueue('processing.failed', {
      code: 'UNKNOWN_FAILURE',
      message: 'Unexpected failure',
      stage: 'image-processing',
    });

    expect(queue.getEntries()).toEqual([
      expect.objectContaining({
        eventType: 'processing.failed',
        code: 'UNKNOWN_FAILURE',
        type: 'transient',
        retryable: false,
      }),
    ]);
  });

  it('returns a copy of entries and clears the queue', () => {
    const queue = new DeadLetterQueueService();
    queue.enqueue('processing.failed', {
      code: 'INVALID_INPUT',
      message: 'Unsupported format',
      stage: 'validation',
      type: 'permanent',
      retryable: false,
    });

    const snapshot = queue.getEntries();
    snapshot.pop();
    expect(queue.getEntries()).toHaveLength(1);

    queue.clear();
    expect(queue.getEntries()).toEqual([]);
  });
});

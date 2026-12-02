import {
  classifyProcessingFailure,
  getRetryDelayMs,
  shouldRetryProcessingFailure,
  type ProcessingFailure,
} from './processing-retry.policy';

describe('processing retry policy', () => {
  it('classifies transient provider errors as retryable', () => {
    const failure = classifyProcessingFailure({
      code: 'PROVIDER_TIMEOUT',
      message: 'The provider timed out while processing the image.',
      stage: 'image-processing',
    });

    expect(failure.type).toBe('transient');
    expect(failure.retryable).toBe(true);
    expect(failure.retryCount).toBe(0);
  });

  it('classifies permanent validation issues as non retryable', () => {
    const failure = classifyProcessingFailure({
      code: 'INVALID_INPUT',
      message: 'The uploaded image format is not supported.',
      stage: 'validation',
    });

    expect(failure.type).toBe('permanent');
    expect(failure.retryable).toBe(false);
    expect(failure.retryCount).toBe(0);
  });

  it('classifies cancellation and unknown failures', () => {
    const cancellation = classifyProcessingFailure({
      code: 'USER_CANCELLED',
      message: 'The user cancelled processing.',
      stage: 'image-processing',
    });
    const unknown = classifyProcessingFailure({
      code: 'UNLISTED_ERROR',
      message: 'Unexpected provider response.',
      stage: 'image-processing',
    });

    expect(cancellation).toMatchObject({
      type: 'cancellation',
      retryable: false,
      retryCount: 0,
    });
    expect(unknown).toMatchObject({
      type: 'transient',
      retryable: true,
      retryCount: 0,
    });
  });

  it('calculates exponential backoff for retry attempts', () => {
    expect(getRetryDelayMs(0)).toBe(1000);
    expect(getRetryDelayMs(1)).toBe(2000);
    expect(getRetryDelayMs(2)).toBe(4000);
  });

  it('allows retries only until the maximum configured attempts', () => {
    const failure: ProcessingFailure = {
      code: 'PROVIDER_TIMEOUT',
      message: 'Timed out',
      stage: 'image-processing',
      type: 'transient',
      retryable: true,
      retryCount: 2,
      maxRetries: 3,
    };

    expect(shouldRetryProcessingFailure(failure)).toBe(true);

    const exhausted: ProcessingFailure = {
      ...failure,
      retryCount: 3,
    };

    expect(shouldRetryProcessingFailure(exhausted)).toBe(false);
  });

  it('uses default retry metadata when optional values are absent', () => {
    expect(
      shouldRetryProcessingFailure({
        code: 'PROVIDER_TIMEOUT',
        message: 'Timed out',
        stage: 'image-processing',
        retryable: true,
      }),
    ).toBe(true);

    expect(
      shouldRetryProcessingFailure({
        code: 'INVALID_INPUT',
        message: 'Invalid input',
        stage: 'validation',
      }),
    ).toBe(false);
  });
});

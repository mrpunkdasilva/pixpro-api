import { ImageFailureCode } from './enums/image-failure-code.enum';
import { ImageStatus } from './enums/image.status.enum';
import { isImageRetryable } from './image-retry.policy';

describe('isImageRetryable', () => {
  it.each([
    [{ status: ImageStatus.DONE }, true],
    [{ status: ImageStatus.UPLOADED }, true],
    [
      {
        status: ImageStatus.FAILED,
        failureCode: ImageFailureCode.PROCESSING_FAILED,
      },
      true,
    ],
    [{ status: ImageStatus.FAILED }, true],
    [
      {
        status: ImageStatus.FAILED,
        failureCode: ImageFailureCode.UPLOAD_MISSING,
      },
      false,
    ],
    [
      {
        status: ImageStatus.FAILED,
        failureCode: ImageFailureCode.UPLOAD_MISSING,
        storageConfirmedAt: new Date(),
      },
      true,
    ],
    [
      { status: ImageStatus.EXPIRED, failureCode: ImageFailureCode.ABANDONED },
      false,
    ],
  ])('%j → %s', (state, expected) => {
    expect(isImageRetryable(state)).toBe(expected);
  });
});

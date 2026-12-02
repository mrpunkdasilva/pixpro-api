import { ImageFailureCode } from './enums/image-failure-code.enum';
import { ImageStatus } from './enums/image.status.enum';

export interface RetryableImageState {
  status: ImageStatus;
  failureCode?: ImageFailureCode | null;
  storageConfirmedAt?: Date | null;
}

/**
 * Uma imagem só pode ser reprocessada se o original ainda existe no storage.
 * EXPIRED nunca volta; FAILED por upload ausente só volta se o storage
 * confirmou o objeto depois (webhook atrasado ou reconciliação do job).
 */
export function isImageRetryable(image: RetryableImageState): boolean {
  if (image.status === ImageStatus.EXPIRED) return false;
  if (
    image.status === ImageStatus.FAILED &&
    image.failureCode === ImageFailureCode.UPLOAD_MISSING
  ) {
    return Boolean(image.storageConfirmedAt);
  }
  return true;
}

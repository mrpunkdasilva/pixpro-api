import type { NotificationKind } from './schemas/notification.schema';

export type { NotificationKind } from './schemas/notification.schema';

export interface ProcessingStartedPayload {
  jobId: string;
  imageId: string;
  status: 'running';
  startedAt: string;
  correlationId: string;
}

export interface ProcessingCompletedPayload {
  jobId: string;
  imageId: string;
  resultKeys: {
    processedKey?: string;
    processedUrl?: string;
    detections?: unknown;
  };
  completedAt: string;
}

export interface NotificationEventMap {
  'processing.started': ProcessingStartedPayload;
  'processing.completed': ProcessingCompletedPayload;
  'processing.failed': {
    jobId: string;
    imageId: string;
    failureCode: string;
    failureMessage: string;
    stage: string;
  };
}

export function isNotificationEventType(
  type: string,
): type is NotificationKind {
  return (
    type === 'processing.started' ||
    type === 'processing.completed' ||
    type === 'processing.failed'
  );
}

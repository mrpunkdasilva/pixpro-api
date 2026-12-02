export interface FieldError {
  field: string;
  reason: string;
}

export interface ErrorResponse {
  statusCode: number;
  message: string;
  errors: FieldError[];
  timestamp: string;
  path: string;
  requestId: string;
  code?: string;
}

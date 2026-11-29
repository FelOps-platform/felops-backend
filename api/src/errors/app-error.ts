export const UPSTREAM_SERVICES = ['storage', 'ai_service', 'email'] as const;
export type UpstreamService = (typeof UPSTREAM_SERVICES)[number];

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: readonly unknown[],
    readonly isOperational = true,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class BadRequestError extends AppError {
  constructor(
    message = 'Malformed request',
    code = 'MALFORMED_REQUEST',
    details?: readonly unknown[],
    options?: ErrorOptions,
  ) {
    super(400, code, message, details, true, options);
  }
}

export class UnauthorizedError extends AppError {
  constructor(
    message = 'Authentication required',
    code = 'UNAUTHENTICATED',
    details?: readonly unknown[],
    options?: ErrorOptions,
  ) {
    super(401, code, message, details, true, options);
  }
}

export class ForbiddenError extends AppError {
  constructor(
    message = 'Forbidden',
    code = 'FORBIDDEN',
    details?: readonly unknown[],
    options?: ErrorOptions,
  ) {
    super(403, code, message, details, true, options);
  }
}

export class NotFoundError extends AppError {
  constructor(
    message = 'Resource not found',
    code = 'NOT_FOUND',
    details?: readonly unknown[],
    options?: ErrorOptions,
  ) {
    super(404, code, message, details, true, options);
  }
}

export class ConflictError extends AppError {
  constructor(
    message = 'Resource conflict',
    code = 'CONFLICT',
    details?: readonly unknown[],
    options?: ErrorOptions,
  ) {
    super(409, code, message, details, true, options);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(
    message = 'Request payload too large',
    code = 'PAYLOAD_TOO_LARGE',
    details?: readonly unknown[],
    options?: ErrorOptions,
  ) {
    super(413, code, message, details, true, options);
  }
}

export class UnprocessableEntityError extends AppError {
  constructor(
    message = 'Validation failed',
    code = 'VALIDATION_ERROR',
    details?: readonly unknown[],
    options?: ErrorOptions,
  ) {
    super(422, code, message, details, true, options);
  }
}

export class TooManyRequestsError extends AppError {
  constructor(
    message = 'Rate limit exceeded',
    code = 'RATE_LIMITED',
    details?: readonly unknown[],
    options?: ErrorOptions,
  ) {
    super(429, code, message, details, true, options);
  }
}

export class BadGatewayError extends AppError {
  constructor(
    message = 'Upstream returned an invalid response',
    code = 'UPSTREAM_INVALID_RESPONSE',
    details?: readonly unknown[],
    options?: ErrorOptions,
  ) {
    super(502, code, message, details, true, options);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(
    message = 'Upstream service unavailable',
    code = 'UPSTREAM_UNAVAILABLE',
    details?: readonly { service: UpstreamService }[],
    options?: ErrorOptions,
  ) {
    super(503, code, message, details, true, options);
  }
}

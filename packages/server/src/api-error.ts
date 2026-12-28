export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly headers?: HeadersInit,
    public readonly code?: string,
    public readonly details?: unknown,
  ) {
    super(message)
  }
}

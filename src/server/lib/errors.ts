export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly errors?: Record<string, string>,
  ) {
    super(message);
  }
}

export const notFound = (what = 'Resource') => new AppError(404, 'not_found', `${what} was not found.`);
export const forbidden = (message = 'You do not have permission to perform this action.') => new AppError(403, 'forbidden', message);
export const badRequest = (message: string, errors?: Record<string, string>) => new AppError(400, 'invalid_request', message, errors);
export const conflict = (message: string, code = 'conflict') => new AppError(409, code, message);
export const unauthorized = () => new AppError(401, 'unauthenticated', 'Sign in to continue.');

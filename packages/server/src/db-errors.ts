import { ApiError } from '@/server/api-error'

// The note and folder indexes are separate. A conflicting allocation
// across those tables needs the same retry as a database uniqueness error.
export class NameConflict extends ApiError {
  constructor() {
    super(409, 'Unable to allocate name')
  }
}

export function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }

  if ('code' in error && ['SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_CONSTRAINT_PRIMARYKEY'].includes(String(error.code))) {
    return true
  }

  if (error instanceof Error && /(?:^|D1_ERROR: )UNIQUE constraint failed:/.test(error.message)) return true

  return 'cause' in error && isUniqueViolation((error as { cause?: unknown }).cause)
}

export async function runUniqueMutation<T>(operation: () => Promise<T>, message = 'Unable to allocate name') {
  try {
    return await operation()
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ApiError(409, message)
    }
    throw error
  }
}

// The operation must re-read sibling names on every attempt. An import
// reuses the IDs already committed by earlier attempts.
export async function retryUniqueName<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await operation()
    } catch (error) {
      if (!(error instanceof NameConflict) && !isUniqueViolation(error)) throw error
    }
  }
  return runUniqueMutation(operation)
}

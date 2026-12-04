// SPDX-License-Identifier: AGPL-3.0-only
export class MaaHelperError extends Error {
  constructor(code, message, details = undefined, options = undefined) {
    super(message, options)
    this.name = 'MaaHelperError'
    this.code = code
    this.details = details
  }
}

export function helperError(code, message, details, options) {
  return new MaaHelperError(code, message, details, options)
}

export function toErrorPayload(error) {
  if (error instanceof MaaHelperError) {
    return {
      name: error.name,
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    }
  }
  return {
    name: error?.name ?? 'Error',
    code: error?.code ?? 'MAA_HELPER_ERROR',
    message: error instanceof Error ? error.message : String(error),
  }
}

export function assert(condition, code, message, details) {
  if (!condition) throw helperError(code, message, details)
}

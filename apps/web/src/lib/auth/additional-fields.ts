export const authUserAdditionalFields = {
  suspendedAt: {
    type: 'date',
    required: false,
    input: false,
  },
  handle: {
    type: 'string',
    required: false,
    input: false,
  },
  defaultWorkspaceId: {
    type: 'string',
    required: false,
    input: false,
  },
  config: {
    type: 'json',
    required: false,
    input: false,
    defaultValue: {},
  },
} as const

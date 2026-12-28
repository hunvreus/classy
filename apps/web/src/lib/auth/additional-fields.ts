export const authUserAdditionalFields = {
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

import { html } from 'hono/html'
import type { consentDetails } from './oauth'

export const durations = ['never', '7', '30', '90', '365'] as const

export function renderConsent(
  { name, redirect, workspaces }: Awaited<ReturnType<typeof consentDetails>>,
  email: string,
  query: string,
) {
  return html`<!doctype html>
    <html lang="en">
      <meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Connect to Classy</title
      ><style>
        body {
          max-width: 30rem;
          margin: 8vh auto;
          padding: 1rem;
          font: 16px/1.5 system-ui;
          overflow-wrap: anywhere;
        }
        fieldset {
          margin: 1.5rem 0;
          border: 1px solid #aaa;
          border-radius: 10px;
        }
        label {
          display: block;
          padding: 0.4rem;
        }
        button {
          padding: 0.6rem 1rem;
          border: 0;
          border-radius: 8px;
          font: inherit;
          cursor: pointer;
        }
        button[value='yes'] {
          background: #171717;
          color: white;
        }
      </style>
      <h1>Connect ${name} to Classy?</h1>
      <p>Signed in as ${email}. Only approve applications you trust. The app supplied this name.</p>
      <p>Return address<br /><code>${redirect}</code></p>
      <form method="post" action="/api/connections/consent">
        <input type="hidden" name="query" value="${query}" />
        <fieldset>
          <legend>Permissions</legend>
          <label><input type="radio" name="access" value="view" checked /> Read only</label>
          <label><input type="radio" name="access" value="edit" /> Read and edit</label>
        </fieldset>
        <fieldset>
          <legend>Access duration</legend>
          <select name="duration" aria-label="Access duration">
            ${durations.map(
              (value) =>
                html`<option value="${value}">
                  ${value === 'never' ? 'Until revoked' : value + ' days'}
                </option>`,
            )}
          </select>
        </fieldset>
        <fieldset>
          <legend>Workspaces</legend>
          ${workspaces.map(
            (ws) =>
              html`<label
                ><input type="checkbox" name="workspace" value="${ws.id}" ${ws.default ? 'checked' : ''} />
                ${ws.name}</label
              >`,
          )}
          <hr />
          <label
            ><input type="checkbox" name="all" /> All current and future workspaces, regardless of selections
            above</label
          >
        </fieldset>
        <button name="accept" value="no">Cancel</button>
        <button name="accept" value="yes">Allow access</button>
      </form>
    </html>`
}

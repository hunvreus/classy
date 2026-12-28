# Classy engineering documentation

This repository holds contributor and operator documentation. Edit public guides and navigation in `../classy-website/docs/` and its `docs.json`.

## Develop and test

- [Run Classy locally](development/local.md)
- [Run tests](development/testing.md) and [change the schema](development/migrations.md)
- [Build Classy Editor](development/desktop.md) or set up standalone Drive for [Windows](development/windows.md) or [Linux](development/drive.md#linux-service)
- [Follow the interface conventions](development/interface.md) and [contribution rules](../AGENTS.md)

## Operate a server

- [Set up and recover a single node](development/sqlite.md)
- [Deploy with Docker Compose](development/deployment.md) or [try Cloudflare Workers](development/worker.md)
- [Prepare release artifacts](development/releases.md)
- [Operator commands](../ops/README.md)

## Understand the system

Start with [architecture and data flow](../ARCHITECTURE.md). Use these notes when changing behavior or writing regression tests.

- [Workspace navigation and retention](features/workspaces.md) and [permission checks](features/sharing-and-permissions.md)
- [Editor behavior](features/editor-modes.md) and [file references](features/files-and-references.md)
- [Collaboration and recovery](features/collaboration.md) and [comments, activity and history](features/comments-activity-history.md)
- [Jobs, imports, exports and notifications](features/async.md)
- [Connection policies](features/agents.md), [API conventions](api/concepts.md) and [agent contracts and local tools](api/agent.md)

## Track changes

See the [changelog](../CHANGELOG.md) for shipped changes and [open work](../TODO.md) for outstanding tasks.

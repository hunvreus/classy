# Ops reference

For a [Cloudflare Worker deployment](../docs/development/worker.md#experimental-deployment), use `node ops/setup.mjs worker`. The Terraform under `ops/cloudflare/terraform` manages DNS and optional backups for the VPS path. Keep the two deployments on separate hostnames.

This directory contains the deployment and operations tooling for Classy. The human runbook is `docs/development/deployment.md`; this file is the technical reference for commands, environment files, and scripts.

## Portable setup

Run `node ops/setup.mjs --help` with the repository's Node version. No JavaScript packages are required for the Docker target. Use the [Docker installation guide](https://classy.md/docs/self-hosting/docker/) for a fresh VPS. The existing Compose project in `ops/hetzner` works without provisioning credentials. The commands below manage infrastructure separately.

The helper accepts `docker`, `worker-local` or `worker` and a mode-600 input file with uppercase KEY=value pairs. Use single quotes for spaces and special characters. Acceptable inputs are provider credentials, email settings, ACME_EMAIL, SUPERADMIN_EMAILS and existing secrets. Set the Docker or remote Worker hostname with `--domain`. Only `worker-local` uses localhost:8787. The remote Worker requires `CLOUDFLARE_ACCOUNT_ID` and supports GitHub, Google and Resend. Use a file outside the checkout and keep its contents out of shell history. Run with `--dry-run` to preview keys, omit the flag to save, and use `--health` separately after startup. Health requests never follow redirects. Configuration alone makes no remote changes. Only `worker provision` and `worker deploy` modify Cloudflare resources. The latter applies pending remote migrations before publishing.

Run `node --test scripts/test/setup.mjs` to test with isolated files and simulated Docker and Wrangler commands.

## Entry point

Run `ops/run` from the repository root. Choose one command at a time. Verify the target account, host and Terraform plan before applying changes. **Destroy commands remove managed resources.** Back up data and check the destruction plan before confirming. Setting `SYNC_SERVER_ENV=1` replaces the remote runtime configuration on deploy.

```sh
ops/run verify
ops/run hetzner-plan
ops/run hetzner-apply
ops/run cloudflare-plan
ops/run cloudflare-apply
ops/run setup
ops/run deploy
ops/run status
ops/run proof
ops/run smoke
ops/run backup-data
ops/run sync-backups
```

`ops/run` loads `ops/.env` when present. Existing shell environment values take precedence, so do not export long-lived provider tokens globally in shell startup files.

For decommissioning only, use `ops/run hetzner-destroy` or `ops/run cloudflare-destroy` for the relevant target.

## Environment files

`ops/.env` is local operator configuration. It is used by `ops/run`, Terraform, SSH, and remote orchestration. It should not be committed.

`ops/hetzner/.env` is server runtime configuration. `deploy` uploads it only when the remote file is missing, unless `SYNC_SERVER_ENV=1` is set. Keep production-only runtime values here, including `SUPERADMIN_EMAILS`.

`ops/hetzner/.env.generated-secrets` may be created on the server when no local runtime env exists. Copy useful generated values into the real remote `.env`; do not treat the generated file as the runtime env.

## Operator environment

`CLASSY_HOST`: SSH/deploy target. Usually the Hetzner public IPv4 after `hetzner-apply`.

`CLASSY_DOMAIN`: Public app hostname. Must match server runtime `CLASSY_DOMAIN`.

`BOOTSTRAP_USER`: SSH user for root-level bootstrap and maintenance installation. Default `root`.

`DEPLOY_USER`: SSH user for deploy commands. Default `classy`.

`DEPLOY_PATH`: Remote checkout path. Default `/opt/classy/current`.

`SSH_OPTS`: Extra SSH options, commonly `-i ~/.ssh/classy_hetzner`.

`SYNC_SERVER_ENV`: When `1`, overwrite remote `ops/hetzner/.env` from local `ops/hetzner/.env` during deploy.

`HCLOUD_TOKEN`: Hetzner Cloud API token for Terraform.

`HETZNER_SERVER_NAME`: Server name used by Hetzner Terraform.

`HETZNER_LOCATION`: Hetzner location. Current default is `hil`.

`HETZNER_SERVER_TYPE`: Hetzner server type. Current default is `cpx31`.

`HETZNER_IMAGE`: Server image. Current default is `ubuntu-24.04`.

`HETZNER_SSH_KEY_NAMES`: JSON array of SSH key names already registered in Hetzner Cloud.

`HETZNER_SSH_ALLOWED_IPS`: JSON array of CIDRs allowed to reach SSH.

`TAILSCALE_AUTH_KEY`: Optional Tailscale auth key used by `ops/run setup` to install Tailscale and join the server to the tailnet.

`TAILSCALE_HOSTNAME`: Optional Tailscale machine name. Defaults to the Ansible inventory hostname.

`TAILSCALE_TAGS`: Optional comma-separated Tailscale tags, for example `tag:server`. Configure tag ownership in the Tailscale ACL policy before using this.

`TAILSCALE_SSH`: Whether `ops/run setup` enables Tailscale SSH. Defaults to `true` when `TAILSCALE_AUTH_KEY` is set.

`CLOUDFLARE_API_TOKEN`: Cloudflare API token for DNS and optional R2 Terraform.

`CLOUDFLARE_ZONE_ID`: Cloudflare zone id for `CLASSY_DOMAIN`.

`CLOUDFLARE_ACCOUNT_ID`: Cloudflare account id. Required when creating R2 buckets.

`CREATE_R2_BUCKETS` controls whether Terraform creates an off-host backup bucket.

`R2_BACKUPS_BUCKET_NAME`: Backup bucket name to reserve.

`CLOUDFLARE_DNS_RECORD_NAME`: Optional DNS record override. Defaults to `CLASSY_DOMAIN`.

`CLOUDFLARE_ORIGIN_IPV4`: Optional DNS origin override. Use when `CLASSY_HOST` is an SSH alias or private/Tailscale address.

## Server runtime environment

See the [deployment runbook](../docs/development/deployment.md). The app owns one SQLite volume. Use the [runtime template](hetzner/.env.example) for secrets, mail, TLS and backup settings.

## Terraform

`ops/hetzner/terraform` creates one Hetzner server and firewall.

`ops/cloudflare/terraform` manages proxied DNS and the optional R2 backup bucket. Review any existing storage bindings before applying a plan. Previously managed app buckets remain intact.

Terraform state files are local and ignored. Treat them as sensitive operational state.

## Ansible

Ansible is the canonical remote orchestration layer. Terraform creates infrastructure; Ansible bootstraps the host, syncs deploys, installs maintenance timers, and runs remote operational commands.

`setup` first records the server SSH host key with Ansible `known_hosts`, then runs the bootstrap and maintenance playbooks. If a server is deleted and recreated at the same IP, remove the stale key with `ssh-keygen -R <host>` before running `setup`; changed host keys are not silently accepted. The bootstrap playbook installs Docker, the Compose plugin, `fail2ban`, `ufw`, unattended upgrades, `rsync`, optional swap, the deploy user, SSH hardening, firewall rules, and `/opt/classy`. When `TAILSCALE_AUTH_KEY` is set, it also installs Tailscale, joins the server to the tailnet, allows `41641/udp` and `tailscale0` through UFW, and enables Tailscale SSH by default.

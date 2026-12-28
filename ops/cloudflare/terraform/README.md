# Cloudflare Terraform

This is the minimal Cloudflare front-door setup for the Hetzner deployment:

- proxied DNS record for the app hostname
- optional R2 bucket for volume backups

It intentionally does not manage WAF rulesets yet. Cloudflare ruleset resources need to own the zone entry-point rulesets; existing dashboard rules should be imported or deliberately replaced before Terraform manages them.

## Usage

```sh
cp ops/.env.example ops/.env
$EDITOR ops/.env
ops/run cloudflare-plan
ops/run cloudflare-apply
```

Required token permissions:

- Zone DNS Edit for the target zone
- Account Workers R2 Storage Edit when `CREATE_R2_BUCKETS=true`

`ops/run` passes Cloudflare Terraform variables from `ops/.env`, including `CLASSY_HOST`, `CLASSY_DOMAIN`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_ACCOUNT_ID`, and the R2 bucket settings. Set `CLOUDFLARE_ORIGIN_IPV4` when `CLASSY_HOST` is a Tailscale IP or SSH alias instead of the public Hetzner IPv4.

Keep state files and API tokens out of git.

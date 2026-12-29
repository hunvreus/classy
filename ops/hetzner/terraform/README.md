# Hetzner Terraform

This optional starter creates the first Classy server and attaches a Hetzner Cloud firewall:

- `22/tcp` from `ssh_allowed_ips`
- `80/tcp` from the internet
- `443/tcp` from the internet
- `41641/udp` from the internet for direct Tailscale connections

## Usage

**The example allows SSH from anywhere.** Set `HETZNER_SSH_ALLOWED_IPS` to your administration network before applying. Preserve an existing `ops/.env` and check the plan before provisioning.

```sh
test -f ops/.env || cp ops/.env.example ops/.env
$EDITOR ops/.env
ops/run hetzner-plan
ops/run hetzner-apply
```

After apply, copy the Terraform IPv4 output into `CLASSY_HOST` in `ops/.env`, then run the initial deploy:

```sh
ops/run setup
ops/run deploy
```

`setup` uses the Ansible playbook to create the deploy user, install Docker, enable host firewall rules, and copy root `authorized_keys` to the deploy user if the deploy user has no key yet. `HETZNER_SSH_KEY_NAMES` must refer to SSH public key objects that already exist in Hetzner Cloud; it is not the local private key path.

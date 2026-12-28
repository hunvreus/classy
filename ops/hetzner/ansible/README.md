# Hetzner Ansible

These playbooks manage the remote Hetzner host lifecycle for the Docker Compose deployment.

`trust-host.yml` adds the server SSH host key to the local operator `known_hosts` file before remote playbooks run.

`bootstrap.yml` installs host packages, Docker Engine, the Compose plugin, `fail2ban`, `ufw`, unattended upgrades, `rsync`, a 2GB swapfile when no swap exists, the deploy user, SSH hardening, firewall rules for SSH/HTTP/HTTPS, and `/opt/classy`.

`deploy.yml` syncs the local checkout, preserves or uploads the runtime `.env`, validates config, and runs the single-node deployment.

`maintenance.yml` installs systemd timers for status checks, data-volume backups, off-server backup sync, and Docker cleanup.

`ops.yml` runs one-off remote operations such as status, proof, smoke, and backups.

## Usage

The normal path is:

```sh
ops/run setup
ops/run deploy
```

To run the playbook directly:

```sh
cd ops/hetzner/ansible
cp inventory.example.ini inventory.ini
$EDITOR inventory.ini
ansible-playbook -i inventory.ini bootstrap.yml
```

Override the deploy user or swap size with extra vars:

```sh
ansible-playbook -i inventory.ini bootstrap.yml -e deploy_user=classy -e swap_file_size_mb=2048
```

Run the server doctor after cloning the app checkout:

```sh
sudo APP_DIR=/opt/classy/current DEPLOY_USER=classy /opt/classy/current/ops/hetzner/doctor.sh
```

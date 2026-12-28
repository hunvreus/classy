terraform {
  required_version = ">= 1.7.0"

  required_providers {
    hcloud = {
      source  = "hetznercloud/hcloud"
      version = "~> 1.50"
    }
  }
}

provider "hcloud" {
  # Read from HCLOUD_TOKEN.
}

resource "hcloud_firewall" "classy" {
  name = "${var.name}-firewall"

  dynamic "rule" {
    for_each = length(var.ssh_allowed_ips) > 0 ? [var.ssh_allowed_ips] : []

    content {
      direction  = "in"
      protocol   = "tcp"
      port       = "22"
      source_ips = rule.value
    }
  }

  rule {
    direction  = "in"
    protocol   = "tcp"
    port       = "80"
    source_ips = ["0.0.0.0/0", "::/0"]
  }

  rule {
    direction  = "in"
    protocol   = "tcp"
    port       = "443"
    source_ips = ["0.0.0.0/0", "::/0"]
  }

  rule {
    direction  = "in"
    protocol   = "udp"
    port       = "41641"
    source_ips = ["0.0.0.0/0", "::/0"]
  }
}

resource "hcloud_server" "classy" {
  name        = var.name
  image       = var.image
  server_type = var.server_type
  location    = var.location
  ssh_keys    = var.ssh_key_names
  firewall_ids = [
    hcloud_firewall.classy.id,
  ]

  labels = {
    app = "classy"
  }

  public_net {
    ipv4_enabled = true
    ipv6_enabled = true
  }
}

terraform {
  required_version = ">= 1.7.0"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5"
    }
  }
}

provider "cloudflare" {
  # Read from CLOUDFLARE_API_TOKEN.
}

resource "cloudflare_dns_record" "app" {
  zone_id = var.cloudflare_zone_id
  name    = var.dns_record_name
  content = var.origin_ipv4
  type    = "A"
  ttl     = 1
  proxied = true
  comment = "Classy Hetzner origin"
}

# Keep previously provisioned data in place when dropping management of app storage.
removed {
  from = cloudflare_r2_bucket.uploads
  lifecycle {
    destroy = false
  }
}

removed {
  from = cloudflare_r2_bucket_cors.uploads
  lifecycle {
    destroy = false
  }
}

removed {
  from = cloudflare_r2_bucket.imports
  lifecycle {
    destroy = false
  }
}

removed {
  from = cloudflare_r2_bucket.exports
  lifecycle {
    destroy = false
  }
}

resource "cloudflare_r2_bucket" "backups" {
  count      = var.create_r2_buckets ? 1 : 0
  account_id = var.cloudflare_account_id
  name       = var.r2_backups_bucket_name
}

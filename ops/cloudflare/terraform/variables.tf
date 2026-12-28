variable "cloudflare_account_id" {
  description = "Cloudflare account id. Required for account-level resources such as R2."
  type        = string
  default     = null
  nullable    = true

  validation {
    condition     = !var.create_r2_buckets || var.cloudflare_account_id != null
    error_message = "cloudflare_account_id is required when create_r2_buckets is true."
  }
}

variable "cloudflare_zone_id" {
  description = "Cloudflare zone id for the app domain."
  type        = string
}

variable "create_r2_buckets" {
  description = "Create the R2 bucket for off-server backups."
  type        = bool
  default     = false
}

variable "dns_record_name" {
  description = "DNS record name for the app hostname, for example classy.example.com, classy, or @."
  type        = string
}

variable "origin_ipv4" {
  description = "Hetzner server public IPv4 address."
  type        = string
}

variable "r2_backups_bucket_name" {
  description = "R2 bucket name reserved for off-server database and data backups."
  type        = string
  default     = "classy-backups"
}

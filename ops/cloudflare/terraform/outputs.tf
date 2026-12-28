output "app_hostname" {
  value = cloudflare_dns_record.app.name
}

output "r2_backups_bucket_name" {
  value = var.create_r2_buckets ? cloudflare_r2_bucket.backups[0].name : null
}

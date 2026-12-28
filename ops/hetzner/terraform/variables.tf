variable "image" {
  description = "Hetzner server image."
  type        = string
  default     = "ubuntu-24.04"
}

variable "location" {
  description = "Hetzner location code. Use hil for Hillsboro."
  type        = string
  default     = "hil"
}

variable "name" {
  description = "Server name."
  type        = string
}

variable "server_type" {
  description = "Hetzner server type."
  type        = string
  default     = "cpx31"
}

variable "ssh_allowed_ips" {
  description = "CIDR ranges allowed to reach SSH. Restrict this before production."
  type        = list(string)
}

variable "ssh_key_names" {
  description = "Existing Hetzner SSH key names installed for root login."
  type        = list(string)
}

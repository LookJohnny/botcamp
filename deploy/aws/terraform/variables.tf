variable "site" {
  type = string
  validation {
    condition     = contains(["cn", "us"], var.site)
    error_message = "Use one independent state per site: cn or us."
  }
}
variable "account_id" {
  type = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "The approved AWS account ID must have 12 digits."
  }
}
variable "domains" {
  type = object({ cn = string, us = string })
  validation {
    condition     = var.domains.cn != var.domains.us && alltrue([for domain in values(var.domains) : length(domain) <= 253 && can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$", domain))])
    error_message = "Provide two different lowercase DNS names without schemes, ports or paths."
  }
}
variable "operator_email" {
  type = string
  validation {
    condition     = can(regex("^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+[.][A-Za-z]{2,}$", var.operator_email))
    error_message = "Set an address for alarms and TLS notices."
  }
}
variable "monthly_limit" {
  description = "Account-wide alert threshold in CNY for cn, USD for us. Not a spending cap."
  type        = number
  validation {
    condition     = var.monthly_limit > 0
    error_message = "Specify a positive monthly alert threshold."
  }
}
variable "https_sources" {
  description = "IPv4 CIDRs for approved pilot clients. The peer EIP is configured separately."
  type        = set(string)
  default     = []
  validation {
    condition     = alltrue([for cidr in var.https_sources : can(cidrnetmask(cidr)) && try(tonumber(split("/", cidr)[1]) >= 24 && cidrhost(cidr, 0) == split("/", cidr)[0], false)])
    error_message = "Allow only specific IPv4 networks (/24 or narrower)."
  }
}
variable "ami_id" {
  description = "Region-specific, pinned Amazon Linux 2023 x86_64 AMI."
  type        = string
  validation {
    condition     = can(regex("^ami-[a-f0-9]{17}$", var.ami_id))
    error_message = "Supply a pinned AL2023 AMI ID."
  }
}
variable "az" {
  type = string
  validation {
    condition     = can(regex(var.site == "cn" ? "^cn-northwest-1[a-z]$" : "^us-east-1[a-z]$", var.az))
    error_message = "Availability zone must be in the selected home region."
  }
}
variable "paired_checkpoints" {
  description = "Explicitly allow the signed peer to compare opaque backup proofs. Set on both sites together."
  type        = bool
  default     = false
}
variable "relay_concurrency" {
  type    = number
  default = 1
  validation {
    condition     = floor(var.relay_concurrency) == var.relay_concurrency && var.relay_concurrency >= 1 && var.relay_concurrency <= 16
    error_message = "Use 1 for v1 or 2..16 for coordinated v2."
  }
}

variable "peer_ipv4" {
  description = "Other site's verified EIP. Leave null only during initial provisioning."
  type        = string
  default     = null
  validation {
    condition     = var.peer_ipv4 == null || try(cidrnetmask("${var.peer_ipv4}/32") == "255.255.255.255" && cidrhost("${var.peer_ipv4}/32", 0) == var.peer_ipv4, false)
    error_message = "The exchange peer must be a single canonical IPv4 address, without a CIDR suffix."
  }
}

variable "public_https" {
  description = "Separate TCP 8443 entry. Set only with a reviewed release decision. Null disables it."
  type = object({
    approval_ref = string
    sources      = set(string)
  })
  default = null
  validation {
    condition = var.public_https == null || try(
      var.peer_ipv4 != null && length(trimspace(var.public_https.approval_ref)) > 0 &&
      length(var.public_https.sources) > 0 && alltrue([for cidr in var.public_https.sources :
        can(cidrnetmask(cidr)) && cidrhost(cidr, 0) == split("/", cidr)[0]
      ]), false
    )
    error_message = "Require a configured peer, approval reference and explicit canonical IPv4 sources for public HTTPS."
  }
}

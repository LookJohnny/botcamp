variable "site" {
  type = string
  validation {
    condition     = contains(["cn", "us"], var.site)
    error_message = "Select cn or us in a dedicated state."
  }
}
variable "account_id" {
  type = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "Provide the approved 12-digit home account."
  }
}
variable "vpc_id" {
  type = string
  validation {
    condition     = can(regex("^vpc-[0-9a-f]{17}$", var.vpc_id))
    error_message = "Provide a home-region VPC ID."
  }
}
variable "public_subnet_ids" {
  type = set(string)
  validation {
    condition     = length(var.public_subnet_ids) == 2 && alltrue([for id in var.public_subnet_ids : can(regex("^subnet-[0-9a-f]{17}$", id))])
    error_message = "Provide two distinct public subnet IDs."
  }
}
variable "private_subnet_ids" {
  type = set(string)
  validation {
    condition     = length(var.private_subnet_ids) == 2 && length(setintersection(var.private_subnet_ids, var.public_subnet_ids)) == 0 && alltrue([for id in var.private_subnet_ids : can(regex("^subnet-[0-9a-f]{17}$", id))])
    error_message = "Provide two distinct private subnet IDs outside the public pair."
  }
}
variable "certificate_arn" {
  description = "Issued regional ACM certificate for the future home site."
  type        = string
  validation {
    condition     = can(regex("^arn:${local.partition}:acm:${local.region}:${var.account_id}:certificate/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$", var.certificate_arn))
    error_message = "ACM certificate must belong to the selected account, partition and region."
  }
}
variable "https_sources" {
  description = "Approved client networks. The enabled gateway separately restricts peer NAT addresses to the exchange path."
  type        = set(string)
  validation {
    condition = length(var.https_sources) > 0 && alltrue([
      for cidr in var.https_sources : can(cidrnetmask(cidr)) && try(tonumber(split("/", cidr)[1]) >= 24 && cidrhost(cidr, 0) == split("/", cidr)[0], false)
    ])
    error_message = "Specify explicit IPv4 networks with canonical addresses, /24 through /32."
  }
}
variable "multi_az" {
  description = "Enable a synchronous standby for this site's RDS instance."
  type        = bool
  default     = false
}

variable "quiesced_replacement" {
  description = "Temporarily shorten ALB drain and probe intervals during an approved replacement. The operator must first pause traffic and verify all requests, streams and queues have drained."
  type        = bool
  default     = false
  nullable    = false
  validation {
    condition     = !var.quiesced_replacement || var.application != null
    error_message = "The shorter maintenance timers require an application. Restore normal timers before disabling the gateway."
  }
}

variable "application" {
  description = "Optional single-writer pilot service. Leave null to provision just the regional foundation. Supply references only, never secret values."
  type = object({
    domain                  = string
    peer_domain             = string
    peer_nat_ipv4           = set(string)
    image                   = string
    db_password_secret_arn  = string
    relay_secret_arn        = string
    data_access_point_id    = string
    mount_target_ids        = set(string)
    mount_security_group_id = string
    admission               = optional(string, "closed")
    relay_concurrency       = optional(number, 1)
  })
  default = null
  validation {
    condition = var.application == null ? true : (
      var.application.domain != var.application.peer_domain &&
      alltrue([for host in [var.application.domain, var.application.peer_domain] :
        length(host) <= 253 && can(regex("^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$", host))
      ]) &&
      length(var.application.peer_nat_ipv4) >= 1 && length(var.application.peer_nat_ipv4) <= 2 &&
      alltrue([for ip in var.application.peer_nat_ipv4 : try(cidrhost("${ip}/32", 0) == ip, false) && !strcontains(ip, ":")])
    )
    error_message = "Supply distinct lowercase regional DNS names and one or two exact peer NAT IPv4 addresses."
  }
  validation {
    condition = var.application == null ? true : (
      startswith(var.application.image, local.registry) &&
      can(regex("^[a-z0-9]+([._/-][a-z0-9]+)*@sha256:[a-f0-9]{64}$", trimprefix(var.application.image, local.registry)))
    )
    error_message = "Pin an image from this account's regional private ECR registry by SHA-256 digest."
  }
  validation {
    condition = var.application == null ? true : alltrue([
      for name, arn in { db-password = var.application.db_password_secret_arn, relay = var.application.relay_secret_arn } :
      can(regex("^arn:${local.partition}:secretsmanager:${local.region}:${var.account_id}:secret:botcamp/${var.site}/${name}-[A-Za-z0-9]{6}$", arn))
    ])
    error_message = "Use the full regional botcamp/<site>/db-password and botcamp/<site>/relay Secrets Manager ARNs. RDS master secrets are never application inputs."
  }
  validation {
    condition = var.application == null ? true : (
      can(regex("^fsap-[a-f0-9]{17}$", var.application.data_access_point_id)) &&
      can(regex("^sg-[a-f0-9]{17}$", var.application.mount_security_group_id)) &&
      length(var.application.mount_target_ids) == 2 &&
      alltrue([for id in var.application.mount_target_ids : can(regex("^fsmt-[a-f0-9]{17}$", id))])
    )
    error_message = "Provide the dedicated EFS access point, mount target security group and one mount target ID per private subnet."
  }
  validation {
    condition = var.application == null ? true : (
      contains(["closed", "invite"], var.application.admission) &&
      contains(range(1, 17), var.application.relay_concurrency)
    )
    error_message = "Use closed or invite admission, with an integer relay concurrency from 1 to 16 agreed by both sites."
  }
}

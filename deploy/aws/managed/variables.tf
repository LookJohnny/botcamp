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
  description = "Approved tester networks and the peer's fixed outbound IPv4 addresses."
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

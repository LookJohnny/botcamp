locals {
  subnet_ids  = setunion(var.public_subnet_ids, var.private_subnet_ids)
  public_azs  = toset([for id in var.public_subnet_ids : data.aws_subnet.site[id].availability_zone])
  private_azs = toset([for id in var.private_subnet_ids : data.aws_subnet.site[id].availability_zone])
}

data "aws_subnet" "site" {
  for_each = local.subnet_ids
  id       = each.value
  vpc_id   = var.vpc_id
  lifecycle {
    postcondition {
      condition     = self.vpc_id == var.vpc_id && self.owner_id == var.account_id && startswith(self.availability_zone, local.region)
      error_message = "Every subnet must be in the home VPC, account and region."
    }
    postcondition {
      condition     = contains(var.public_subnet_ids, each.value) ? tonumber(split("/", self.cidr_block)[1]) <= 27 : !self.map_public_ip_on_launch
      error_message = "Use /27 or larger ALB subnets. Private subnets must not auto-assign public addresses."
    }
  }
}

# The four subnets must have explicit route table associations.
data "aws_route_table" "site" {
  for_each  = local.subnet_ids
  subnet_id = each.value
  vpc_id    = var.vpc_id
  lifecycle {
    postcondition {
      condition = contains(var.public_subnet_ids, each.value) ? anytrue([
        for r in self.routes : r.cidr_block == "0.0.0.0/0" && try(startswith(r.gateway_id, "igw-"), false)
        ]) : alltrue([
        for r in self.routes : !try(startswith(r.gateway_id, "igw-"), false)
      ])
      error_message = "Require default internet gateway routes on both public subnets and none on private ones."
    }
  }
}

# Reuse the VPC's regional S3 gateway instead of adding a NAT or changing shared routes.
data "aws_vpc_endpoint" "files" {
  vpc_id            = var.vpc_id
  vpc_endpoint_type = "Gateway"
  service_name      = "com.amazonaws.${local.region}.s3"
  state             = "available"
  lifecycle {
    postcondition {
      condition     = alltrue([for id in var.private_subnet_ids : contains(self.route_table_ids, data.aws_route_table.site[id].id)])
      error_message = "Both private route tables must use the VPC's regional S3 gateway endpoint."
    }
  }
}

resource "aws_security_group" "tier" {
  for_each    = toset(["edge", "api", "database"])
  name        = "${local.name}-${each.key}"
  description = "BotCamp managed ${each.key}"
  vpc_id      = var.vpc_id
}
resource "aws_vpc_security_group_ingress_rule" "https" {
  for_each          = setunion(var.https_sources, local.peer_sources)
  security_group_id = aws_security_group.tier["edge"].id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = each.value
}
locals {
  flows = {
    api      = { from = "edge", to = "api", port = 4020 }
    postgres = { from = "api", to = "database", port = 5432 }
  }
}
resource "aws_vpc_security_group_egress_rule" "flow" {
  for_each                     = local.flows
  security_group_id            = aws_security_group.tier[each.value.from].id
  referenced_security_group_id = aws_security_group.tier[each.value.to].id
  ip_protocol                  = "tcp"
  from_port                    = each.value.port
  to_port                      = each.value.port
}
resource "aws_vpc_security_group_ingress_rule" "flow" {
  for_each                     = local.flows
  security_group_id            = aws_security_group.tier[each.value.to].id
  referenced_security_group_id = aws_security_group.tier[each.value.from].id
  ip_protocol                  = "tcp"
  from_port                    = each.value.port
  to_port                      = each.value.port
}
resource "aws_vpc_security_group_egress_rule" "files" {
  security_group_id = aws_security_group.tier["api"].id
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  prefix_list_id    = data.aws_vpc_endpoint.files.prefix_list_id
}

# Private ENIs never receive a public IP. Reuse an existing public NAT per
# route table for ECR, Secrets Manager, CloudWatch Logs and the peer's ALB
# (its addresses rotate). S3 is still scoped to the regional gateway by IAM.
data "aws_nat_gateway" "site" {
  for_each = var.application == null ? toset([]) : var.private_subnet_ids
  id = one([
    for route in data.aws_route_table.site[each.key].routes :
    route.nat_gateway_id if route.cidr_block == "0.0.0.0/0"
  ])
  vpc_id = var.vpc_id
  state  = "available"
  lifecycle {
    precondition {
      condition = anytrue([
        for route in data.aws_route_table.site[each.key].routes : route.cidr_block == "0.0.0.0/0" && try(startswith(route.nat_gateway_id, "nat-"), false)
      ])
      error_message = "Each application subnet must already route outbound HTTPS through a public NAT gateway."
    }
    postcondition {
      condition     = self.connectivity_type == "public" && can(cidrnetmask("${self.public_ip}/32")) && length(self.secondary_allocation_ids) == 0
      error_message = "Each outbound NAT gateway must have one stable public IP for the peer allowlist."
    }
  }
}
resource "aws_vpc_security_group_egress_rule" "outbound" {
  for_each          = local.service
  security_group_id = aws_security_group.tier["api"].id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

# Keep an existing, independently backed up, encrypted filesystem across
# container replacement, service rollback and foundation-only plans.
data "aws_efs_access_point" "data" {
  for_each        = local.service
  access_point_id = each.value.data_access_point_id
  lifecycle {
    postcondition {
      condition = self.owner_id == var.account_id && try(
        self.root_directory[0].path == "/botcamp/${var.site}" &&
        self.posix_user[0].uid == 1000 && self.posix_user[0].gid == 1000,
      false)
      error_message = "Use the local account's site-specific EFS access point with POSIX 1000:1000."
    }
  }
}
data "aws_efs_file_system" "data" {
  for_each       = local.service
  file_system_id = data.aws_efs_access_point.data[each.key].file_system_id
  lifecycle {
    postcondition {
      condition     = self.encrypted
      error_message = "The BotCamp filesystem must be encrypted."
    }
  }
}
data "aws_efs_mount_target" "data" {
  for_each        = var.application == null ? toset([]) : var.application.mount_target_ids
  mount_target_id = each.key
  lifecycle {
    postcondition {
      condition = (
        self.owner_id == var.account_id &&
        self.file_system_id == data.aws_efs_access_point.data["api"].file_system_id &&
        contains(var.private_subnet_ids, self.subnet_id) &&
        contains(self.security_groups, var.application.mount_security_group_id)
      )
      error_message = "Use both local EFS mount targets in the API subnets with the dedicated mount security group."
    }
  }
}
resource "aws_vpc_security_group_egress_rule" "mount" {
  for_each                     = local.service
  security_group_id            = aws_security_group.tier["api"].id
  referenced_security_group_id = each.value.mount_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 2049
  to_port                      = 2049
}
resource "aws_vpc_security_group_ingress_rule" "mount" {
  for_each                     = local.service
  security_group_id            = each.value.mount_security_group_id
  referenced_security_group_id = aws_security_group.tier["api"].id
  ip_protocol                  = "tcp"
  from_port                    = 2049
  to_port                      = 2049
  lifecycle {
    precondition {
      condition     = toset([for mount in data.aws_efs_mount_target.data : mount.subnet_id]) == var.private_subnet_ids
      error_message = "Place a working EFS mount target in each private subnet."
    }
  }
}
resource "aws_iam_role_policy" "mount" {
  for_each = local.service
  name     = "regional-data"
  role     = aws_iam_role.files.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow", Action = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
      Resource = data.aws_efs_access_point.data[each.key].file_system_arn
      Condition = {
        StringEquals = { "elasticfilesystem:AccessPointArn" = data.aws_efs_access_point.data[each.key].arn }
        Bool         = { "aws:SecureTransport" = "true" }
      }
    }]
  })
}

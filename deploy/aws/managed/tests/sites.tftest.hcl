mock_provider "aws" {
  mock_data "aws_vpc_endpoint" {
    defaults = {
      id              = "vpce-1234567890abcdef0"
      route_table_ids = ["rtb-aaaaaaaaaaaaaaaaa", "rtb-bbbbbbbbbbbbbbbbb"]
      prefix_list_id  = "pl-12345678"
    }
  }
}
variables {
  site               = "cn"
  account_id         = "111111111111"
  vpc_id             = "vpc-00000000000000000"
  public_subnet_ids  = ["subnet-11111111111111111", "subnet-22222222222222222"]
  private_subnet_ids = ["subnet-33333333333333333", "subnet-44444444444444444"]
  certificate_arn    = "arn:aws-cn:acm:cn-northwest-1:111111111111:certificate/12345678-1234-1234-1234-1234567890ab"
  https_sources      = ["192.0.2.50/32", "198.51.100.0/28"]
}

override_data {
  target = data.aws_route_table.site["subnet-11111111111111111"]
  values = { routes = [{ cidr_block = "0.0.0.0/0", gateway_id = "igw-1234567890abcdef0" }] }
}
override_data {
  target = data.aws_route_table.site["subnet-22222222222222222"]
  values = { routes = [{ cidr_block = "0.0.0.0/0", gateway_id = "igw-1234567890abcdef0" }] }
}
override_data {
  target = data.aws_route_table.site["subnet-33333333333333333"]
  values = { id = "rtb-aaaaaaaaaaaaaaaaa", routes = [] }
}
override_data {
  target = data.aws_route_table.site["subnet-44444444444444444"]
  values = { id = "rtb-bbbbbbbbbbbbbbbbb", routes = [] }
}
override_data {
  target = data.aws_subnet.site["subnet-11111111111111111"]
  values = { owner_id = "111111111111", availability_zone = "cn-northwest-1a", cidr_block = "10.10.1.0/24", map_public_ip_on_launch = false }
}
override_data {
  target = data.aws_subnet.site["subnet-22222222222222222"]
  values = { owner_id = "111111111111", availability_zone = "cn-northwest-1b", cidr_block = "10.10.2.0/24", map_public_ip_on_launch = false }
}
override_data {
  target = data.aws_subnet.site["subnet-33333333333333333"]
  values = { owner_id = "111111111111", availability_zone = "cn-northwest-1a", cidr_block = "10.10.3.0/24", map_public_ip_on_launch = false }
}
override_data {
  target = data.aws_subnet.site["subnet-44444444444444444"]
  values = { owner_id = "111111111111", availability_zone = "cn-northwest-1b", cidr_block = "10.10.4.0/24", map_public_ip_on_launch = false }
}

run "us_standby" {
  command = plan
  variables {
    site            = "us"
    certificate_arn = "arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-1234567890ab"
    multi_az        = true
  }
  override_data {
    target = data.aws_subnet.site["subnet-11111111111111111"]
    values = { owner_id = "111111111111", availability_zone = "us-east-1a", cidr_block = "10.10.1.0/24", map_public_ip_on_launch = false }
  }
  override_data {
    target = data.aws_subnet.site["subnet-22222222222222222"]
    values = { owner_id = "111111111111", availability_zone = "us-east-1b", cidr_block = "10.10.2.0/24", map_public_ip_on_launch = false }
  }
  override_data {
    target = data.aws_subnet.site["subnet-33333333333333333"]
    values = { owner_id = "111111111111", availability_zone = "us-east-1a", cidr_block = "10.10.3.0/24", map_public_ip_on_launch = false }
  }
  override_data {
    target = data.aws_subnet.site["subnet-44444444444444444"]
    values = { owner_id = "111111111111", availability_zone = "us-east-1b", cidr_block = "10.10.4.0/24", map_public_ip_on_launch = false }
  }
  assert {
    condition = (
      output.region == "us-east-1" &&
      aws_db_instance.site.multi_az &&
      startswith(jsondecode(aws_iam_role_policy.files.policy).Statement[0].Resource, "arn:aws:s3:::") &&
      alltrue([for stmt in jsondecode(aws_iam_role_policy.files.policy).Statement : startswith(stmt.Resource, "arn:aws:s3:::botcamp-us-managed-files-111111111111-us-east-1/attachments/us/")])
    )
    error_message = "US standby or partition and attachment scope changed."
  }
}
run "reject_quiesced_foundation" {
  command = plan
  variables {
    quiesced_replacement = true
  }
  expect_failures = [var.quiesced_replacement]
}

run "cn_single_az" {
  command = plan
  assert {
    condition = (
      output.gateway == null &&
      length(aws_ecs_service.service) == 0 &&
      length(aws_ecs_task_definition.service) == 0 &&
      length(aws_iam_role.execution) == 0 &&
      length(aws_vpc_security_group_egress_rule.outbound) == 0 &&
      length(aws_lb_listener_rule.client) == 0 &&
      length(aws_vpc_security_group_ingress_rule.mount) == 0
    )
    error_message = "Foundation-only plans must not create workloads or open application routes."
  }
  assert {
    condition = (
      output.region == "cn-northwest-1" &&
      !aws_db_instance.site.multi_az &&
      aws_db_instance.site.engine_version == "17" &&
      aws_db_instance.site.manage_master_user_password &&
      aws_db_instance.site.storage_encrypted &&
      !aws_db_instance.site.publicly_accessible &&
      aws_db_instance.site.deletion_protection &&
      !aws_db_instance.site.skip_final_snapshot &&
      aws_db_instance.site.backup_retention_period == 14
    )
    error_message = "Check RDS version, access, credential, retention and deletion settings."
  }
  assert {
    condition = (
      aws_lb.site.idle_timeout > 20 &&
      aws_lb.site.idle_timeout < 65 &&
      aws_lb_listener.https.protocol == "HTTPS" &&
      aws_lb_listener.https.port == 443 &&
      aws_lb_target_group.api.target_type == "ip" &&
      aws_lb_target_group.api.health_check[0].path == "/readyz" &&
      aws_lb_listener_rule.private_metrics.action[0].fixed_response[0].status_code == "404"
    )
    error_message = "Check HTTPS, health, SSE keepalive and metrics handling."
  }
  assert {
    condition = (
      toset(aws_ecs_cluster_capacity_providers.site.capacity_providers) == toset(["FARGATE"]) &&
      length(aws_vpc_security_group_ingress_rule.https) == 2 &&
      alltrue([for k, r in aws_vpc_security_group_ingress_rule.https : r.from_port == 443 &&
      contains(var.https_sources, k)]) &&
      aws_vpc_security_group_ingress_rule.flow["postgres"].to_port == 5432 &&
      aws_vpc_security_group_ingress_rule.flow["api"].from_port == 4020
    )
    error_message = "Check Fargate and restricted service traffic."
  }
  assert {
    condition = (
      aws_s3_bucket_versioning.files.versioning_configuration[0].status == "Enabled" &&
      aws_s3_bucket_public_access_block.files.block_public_acls &&
      aws_s3_bucket_public_access_block.files.ignore_public_acls &&
      aws_s3_bucket_public_access_block.files.restrict_public_buckets &&
      aws_s3_bucket_public_access_block.files.block_public_policy &&
      !aws_s3_bucket.files.force_destroy &&
      one(one(aws_s3_bucket_server_side_encryption_configuration.files.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256" &&
      jsondecode(aws_s3_bucket_policy.files.policy).Statement[0].Effect == "Deny"
    )
    error_message = "Attachments must be versioned, encrypted and private."
  }
  assert {
    condition = (
      length(jsondecode(aws_iam_role_policy.files.policy).Statement) == 2 &&
      alltrue([for stmt in jsondecode(aws_iam_role_policy.files.policy).Statement :
        stmt.Condition.StringEquals["aws:SourceVpce"] == "vpce-1234567890abcdef0" &&
        stmt.Condition.StringEquals["aws:ResourceAccount"] == "111111111111" &&
        (stmt.Resource == "arn:aws-cn:s3:::botcamp-cn-managed-files-111111111111-cn-northwest-1/attachments/cn/uploads/*" ?
          toset(stmt.Action) == toset(["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]) :
          stmt.Resource == "arn:aws-cn:s3:::botcamp-cn-managed-files-111111111111-cn-northwest-1/attachments/cn/models/*" &&
        toset(stmt.Action) == toset(["s3:GetObject"]))
      ])
    )
    error_message = "Use only the CN attachment prefix and this VPC endpoint."
  }
}
run "reject_public_ingress_and_foreign_acm" {
  command = plan
  variables {
    https_sources   = ["0.0.0.0/0"]
    certificate_arn = "arn:aws:acm:us-east-1:222222222222:certificate/12345678-1234-1234-1234-1234567890ab"
  }
  expect_failures = [var.https_sources, var.certificate_arn]
}
run "reject_same_az" {
  command = plan
  override_data {
    target = data.aws_subnet.site["subnet-22222222222222222"]
    values = { owner_id = "111111111111", availability_zone = "cn-northwest-1a", cidr_block = "10.10.2.0/24" }
  }
  expect_failures = [aws_lb.site]
}
run "reject_public_database_route" {
  command = plan
  override_data {
    target = data.aws_route_table.site["subnet-33333333333333333"]
    values = { id = "rtb-aaaaaaaaaaaaaaaaa", routes = [{ cidr_block = "0.0.0.0/0", gateway_id = "igw-1234567890abcdef0" }] }
  }
  expect_failures = [data.aws_route_table.site["subnet-33333333333333333"]]
}
run "reject_missing_private_s3_route" {
  command = plan
  override_data {
    target = data.aws_vpc_endpoint.files
    values = { id = "vpce-1234567890abcdef0", route_table_ids = ["rtb-aaaaaaaaaaaaaaaaa"] }
  }
  expect_failures = [data.aws_vpc_endpoint.files]
}

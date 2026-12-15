# Provider reads and plan-time computed identifiers are synthetic. Exposing
# the plan-time container JSON lets tests cover the actual task definition.
mock_provider "aws" {
  mock_resource "aws_db_instance" {
    override_during = plan
    defaults        = { address = "botcamp-cn-managed.abcdefghijkl.cn-northwest-1.rds.amazonaws.com.cn" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    override_during = plan
    defaults        = { arn = "arn:aws-cn:logs:cn-northwest-1:111111111111:log-group:/ecs/botcamp-cn-managed" }
  }
  mock_data "aws_efs_access_point" {
    defaults = {
      owner_id        = "111111111111"
      file_system_id  = "fs-0123456789abcdef0"
      file_system_arn = "arn:aws-cn:elasticfilesystem:cn-northwest-1:111111111111:file-system/fs-0123456789abcdef0"
      arn             = "arn:aws-cn:elasticfilesystem:cn-northwest-1:111111111111:access-point/fsap-11111111111111111"
      root_directory  = [{ path = "/botcamp/cn" }]
      posix_user      = [{ uid = 1000, gid = 1000 }]
    }
  }
  mock_data "aws_efs_file_system" {
    defaults = { encrypted = true }
  }
  mock_data "aws_nat_gateway" {
    defaults = { connectivity_type = "public", public_ip = "198.51.100.17", secondary_allocation_ids = [] }
  }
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
  https_sources      = ["192.0.2.50/32"]
  application = {
    domain                  = "cn.botcamp.example"
    peer_domain             = "us.botcamp.example"
    peer_nat_ipv4           = ["203.0.113.10", "203.0.113.20"]
    image                   = "111111111111.dkr.ecr.cn-northwest-1.amazonaws.com.cn/botcamp/api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    db_password_secret_arn  = "arn:aws-cn:secretsmanager:cn-northwest-1:111111111111:secret:botcamp/cn/db-password-AbC123"
    relay_secret_arn        = "arn:aws-cn:secretsmanager:cn-northwest-1:111111111111:secret:botcamp/cn/relay-dEf456"
    data_access_point_id    = "fsap-11111111111111111"
    mount_target_ids        = ["fsmt-22222222222222222", "fsmt-33333333333333333"]
    mount_security_group_id = "sg-44444444444444444"
  }
}

override_data {
  target = data.aws_efs_mount_target.data["fsmt-22222222222222222"]
  values = { owner_id = "111111111111", file_system_id = "fs-0123456789abcdef0", subnet_id = "subnet-33333333333333333", security_groups = ["sg-44444444444444444"] }
}
override_data {
  target = data.aws_efs_mount_target.data["fsmt-33333333333333333"]
  values = { owner_id = "111111111111", file_system_id = "fs-0123456789abcdef0", subnet_id = "subnet-44444444444444444", security_groups = ["sg-44444444444444444"] }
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
  values = { id = "rtb-aaaaaaaaaaaaaaaaa", routes = [{ cidr_block = "0.0.0.0/0", nat_gateway_id = "nat-0123456789abcdef0" }] }
}
override_data {
  target = data.aws_route_table.site["subnet-44444444444444444"]
  values = { id = "rtb-bbbbbbbbbbbbbbbbb", routes = [{ cidr_block = "0.0.0.0/0", nat_gateway_id = "nat-0123456789abcdef0" }] }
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

run "cn_gateway" {
  command = plan
  assert {
    condition = (
      !var.quiesced_replacement &&
      tonumber(aws_lb_target_group.api.deregistration_delay) == 90 &&
      aws_lb_target_group.api.health_check[0].interval == 15 &&
      aws_lb_target_group.api.health_check[0].timeout == 5 &&
      aws_lb_target_group.api.health_check[0].healthy_threshold == 2 &&
      aws_lb_target_group.api.health_check[0].unhealthy_threshold == 3
    )
    error_message = "Keep the normal drain window and readiness settings when maintenance is not requested."
  }
  assert {
    condition = (
      output.gateway.outbound_ipv4 == toset(["198.51.100.17"]) &&
      aws_ecs_service.service["api"].desired_count == 1 &&
      aws_ecs_service.service["api"].deployment_maximum_percent == 100 &&
      aws_ecs_service.service["api"].deployment_minimum_healthy_percent == 0 &&
      aws_ecs_service.service["api"].deployment_circuit_breaker[0].rollback &&
      aws_ecs_service.service["api"].wait_for_steady_state &&
      !aws_ecs_service.service["api"].network_configuration[0].assign_public_ip &&
      aws_ecs_service.service["api"].network_configuration[0].subnets == var.private_subnet_ids &&
      one(aws_ecs_service.service["api"].load_balancer).container_port == aws_lb_target_group.api.port &&
      one(aws_ecs_service.service["api"].load_balancer).container_name == "api"
    )
    error_message = "Keep one Fargate writer on both private subnets and let ECS register the API target."
  }
  assert {
    condition = alltrue([for container in jsondecode(aws_ecs_task_definition.service["api"].container_definitions) :
      container.image == var.application.image &&
      container.command == ["node", "deploy/aws/start-managed.mjs"] &&
      container.user == "1000:1000" &&
      container.logConfiguration.options.awslogs-group == "/ecs/botcamp-cn-managed" &&
      container.mountPoints[0].containerPath == "/app/.botcamp-data" &&
      strcontains(container.healthCheck.command[3], "4020/readyz") &&
      container.secrets == [
        { name = "BOTCAMP_DB_PASSWORD", valueFrom = var.application.db_password_secret_arn },
        { name = "BOTCAMP_RELAY_SECRET", valueFrom = var.application.relay_secret_arn }
      ] &&
      alltrue([for setting in container.environment : !contains(["BOTCAMP_POSTGRES_URL", "BOTCAMP_DB_PASSWORD", "BOTCAMP_RELAY_SECRET", "BOTCAMP_S3_ACCESS_KEY_ID", "BOTCAMP_S3_SECRET_ACCESS_KEY"], setting.name)]) &&
      alltrue([for name, value in {
        BOTCAMP_STORAGE_DRIVER    = "postgres"
        BOTCAMP_DB_HOST           = "botcamp-cn-managed.abcdefghijkl.cn-northwest-1.rds.amazonaws.com.cn"
        BOTCAMP_DB_USER           = "botcamp_app"
        BOTCAMP_POSTGRES_SCHEMA   = "botcamp"
        BOTCAMP_REGION_ADMISSION  = "closed"
        BOTCAMP_RELAY_CONCURRENCY = "1"
        BOTCAMP_PEER_URL          = "https://us.botcamp.example"
        BOTCAMP_S3_BUCKET         = "botcamp-cn-managed-files-111111111111-cn-northwest-1"
        BOTCAMP_S3_PREFIX         = "attachments/cn"
        BOTCAMP_S3_ENDPOINT       = "https://s3.cn-northwest-1.amazonaws.com.cn"
        BOTCAMP_S3_CREDENTIALS    = "ecs"
        BOTCAMP_COOKIE_SECURE     = "true"
      } : contains(container.environment, { name = name, value = value })])
    ])
    error_message = "The task must run the strict managed entry point with approved runtime settings and secret references."
  }
  assert {
    condition = (
      one(aws_ecs_task_definition.service["api"].volume).efs_volume_configuration[0].transit_encryption == "ENABLED" &&
      one(aws_ecs_task_definition.service["api"].volume).efs_volume_configuration[0].authorization_config[0].iam == "ENABLED" &&
      one(aws_ecs_task_definition.service["api"].volume).efs_volume_configuration[0].authorization_config[0].access_point_id == var.application.data_access_point_id &&
      aws_vpc_security_group_ingress_rule.mount["api"].from_port == 2049 &&
      aws_vpc_security_group_egress_rule.mount["api"].to_port == 2049 &&
      jsondecode(aws_iam_role_policy.mount["api"].policy).Statement[0].Condition.StringEquals["elasticfilesystem:AccessPointArn"] == data.aws_efs_access_point.data["api"].arn &&
      jsondecode(aws_iam_role_policy.execution["api"].policy).Statement[1].Resource == "arn:aws-cn:ecr:cn-northwest-1:111111111111:repository/botcamp/api" &&
      jsondecode(aws_iam_role_policy.execution["api"].policy).Statement[3].Resource == [var.application.db_password_secret_arn, var.application.relay_secret_arn]
    )
    error_message = "Check the encrypted persistent volume, task permissions and the separate execution identity."
  }
  assert {
    condition = (
      aws_lb_listener.https.default_action[0].fixed_response[0].status_code == "404" &&
      aws_lb_listener_rule.peer_only["api"].action[0].fixed_response[0].status_code == "404" &&
      length(aws_vpc_security_group_ingress_rule.https) == 3 &&
      one([for c in aws_lb_listener_rule.peer["api"].condition : one(c.source_ip).values if length(c.source_ip) > 0]) == toset(["203.0.113.10/32", "203.0.113.20/32"]) &&
      one([for c in aws_lb_listener_rule.peer["api"].condition : one(c.http_request_method).values if length(c.http_request_method) > 0]) == toset(["POST"]) &&
      one([for c in aws_lb_listener_rule.peer["api"].condition : one(c.path_pattern).values if length(c.path_pattern) > 0]) == toset(["/v1/regions/exchange"]) &&
      alltrue([for route in ["/v1/platform/botrank", "/v1/platform/botrank/assistant", "/v1/platform/circle-hub", "/v1/platform/events", "/v1/regions/info", "/v1/platform/auth/*", "/v1/mcp/reverse", "/v1/platform/memory-sync", "/v1/memory-sync/inbox"] : contains(local.client_paths, route)]) &&
      alltrue([for route in ["/metrics", "/*", "/v1/*", "/v1/platform/*", "/v1/platform/admin/*", "/v1/regions/*", "/v1/regions/exchange", "/v1/platform/memory-sync/*", "/v1/memory-sync/*"] : !contains(local.client_paths, route)]) &&
      toset(flatten([for rule in aws_lb_listener_rule.client : [for c in rule.condition : tolist(one(c.path_pattern).values) if length(c.path_pattern) > 0]])) == toset(local.client_paths)
    )
    error_message = "Never expose metrics, admin or exchange via the approved client paths."
  }
}

run "cn_quiesced_replacement" {
  command = plan
  variables {
    quiesced_replacement = true
  }
  assert {
    condition = (
      tonumber(aws_lb_target_group.api.deregistration_delay) == 5 &&
      aws_lb_target_group.api.health_check[0].path == "/readyz" &&
      aws_lb_target_group.api.health_check[0].matcher == "200" &&
      aws_lb_target_group.api.health_check[0].interval == 6 &&
      aws_lb_target_group.api.health_check[0].timeout == 5 &&
      aws_lb_target_group.api.health_check[0].healthy_threshold == 2 &&
      aws_lb_target_group.api.health_check[0].unhealthy_threshold == 8 &&
      aws_lb.site.idle_timeout == 60
    )
    error_message = "Only the ALB drain delay and probe cadence with its failure threshold should change."
  }
  assert {
    condition = (
      length(aws_ecs_service.service) == 1 &&
      aws_ecs_service.service["api"].desired_count == 1 &&
      aws_ecs_service.service["api"].deployment_maximum_percent == 100 &&
      aws_ecs_service.service["api"].deployment_minimum_healthy_percent == 0 &&
      aws_ecs_service.service["api"].deployment_circuit_breaker[0].enable &&
      aws_ecs_service.service["api"].deployment_circuit_breaker[0].rollback &&
      aws_ecs_service.service["api"].wait_for_steady_state &&
      aws_ecs_service.service["api"].health_check_grace_period_seconds == 120 &&
      one(jsondecode(aws_ecs_task_definition.service["api"].container_definitions)).stopTimeout == 60
    )
    error_message = "Maintenance must preserve one stop-first writer, shutdown time, startup grace and rollback."
  }
}

run "us_gateway" {
  command = plan
  variables {
    quiesced_replacement = true
    site                 = "us"
    certificate_arn      = "arn:aws:acm:us-east-1:111111111111:certificate/12345678-1234-1234-1234-1234567890ab"
    application = merge(var.application, {
      domain                 = "us.botcamp.example"
      peer_domain            = "cn.botcamp.example"
      peer_nat_ipv4          = ["203.0.113.30"]
      image                  = "111111111111.dkr.ecr.us-east-1.amazonaws.com/botcamp@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      db_password_secret_arn = "arn:aws:secretsmanager:us-east-1:111111111111:secret:botcamp/us/db-password-AbC123"
      relay_secret_arn       = "arn:aws:secretsmanager:us-east-1:111111111111:secret:botcamp/us/relay-dEf456"
      admission              = "invite"
      relay_concurrency      = 4
    })
  }
  override_resource {
    target          = aws_db_instance.site
    override_during = plan
    values          = { address = "botcamp-us-managed.abcdefghijkl.us-east-1.rds.amazonaws.com" }
  }
  override_data {
    target = data.aws_efs_access_point.data["api"]
    values = {
      owner_id        = "111111111111"
      file_system_id  = "fs-0123456789abcdef0"
      file_system_arn = "arn:aws:elasticfilesystem:us-east-1:111111111111:file-system/fs-0123456789abcdef0"
      arn             = "arn:aws:elasticfilesystem:us-east-1:111111111111:access-point/fsap-11111111111111111"
      root_directory  = [{ path = "/botcamp/us" }]
      posix_user      = [{ uid = 1000, gid = 1000 }]
    }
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
      tonumber(aws_lb_target_group.api.deregistration_delay) == 5 &&
      aws_lb_target_group.api.health_check[0].interval == 6 &&
      aws_lb_target_group.api.health_check[0].unhealthy_threshold == 8 &&
      aws_ecs_service.service["api"].desired_count == 1 &&
      aws_ecs_service.service["api"].deployment_maximum_percent == 100 &&
      aws_ecs_service.service["api"].deployment_minimum_healthy_percent == 0
    )
    error_message = "The US gateway must also keep the stop-first policy during maintenance."
  }
  assert {
    condition = alltrue([for name, value in {
      BOTCAMP_REGION            = "us"
      BOTCAMP_DB_HOST           = "botcamp-us-managed.abcdefghijkl.us-east-1.rds.amazonaws.com"
      BOTCAMP_REGION_ADMISSION  = "invite"
      BOTCAMP_RELAY_CONCURRENCY = "4"
      BOTCAMP_PEER_URL          = "https://cn.botcamp.example"
      BOTCAMP_S3_BUCKET         = "botcamp-us-managed-files-111111111111-us-east-1"
      BOTCAMP_S3_PREFIX         = "attachments/us"
      BOTCAMP_S3_ENDPOINT       = "https://s3.us-east-1.amazonaws.com"
    } : contains(jsondecode(aws_ecs_task_definition.service["api"].container_definitions)[0].environment, { name = name, value = value })])
    error_message = "US site task settings must use the correct AWS partition, role and peer."
  }
}

run "reject_mutable_image" {
  command = plan
  variables {
    application = merge(var.application, { image = "111111111111.dkr.ecr.cn-northwest-1.amazonaws.com.cn/botcamp/api:latest" })
  }
  expect_failures = [var.application]
}
run "reject_master_secret" {
  command = plan
  variables {
    application = merge(var.application, { db_password_secret_arn = "arn:aws-cn:secretsmanager:cn-northwest-1:111111111111:secret:rds!db-000000000-abcdef" })
  }
  expect_failures = [var.application]
}
run "reject_foreign_relay" {
  command = plan
  variables {
    application = merge(var.application, { relay_secret_arn = "arn:aws:secretsmanager:us-east-1:111111111111:secret:botcamp/us/relay-AbC123" })
  }
  expect_failures = [var.application]
}
run "reject_uncontrolled_admission" {
  command = plan
  variables {
    application = merge(var.application, { admission = "open" })
  }
  expect_failures = [var.application]
}
run "reject_same_home_peer" {
  command = plan
  variables {
    application = merge(var.application, { peer_domain = var.application.domain })
  }
  expect_failures = [var.application]
}
run "reject_unencrypted_efs" {
  command = plan
  override_data {
    target = data.aws_efs_file_system.data["api"]
    values = { encrypted = false }
  }
  expect_failures = [data.aws_efs_file_system.data["api"]]
}
run "reject_missing_nat" {
  command = plan
  override_data {
    target = data.aws_route_table.site["subnet-33333333333333333"]
    values = { id = "rtb-aaaaaaaaaaaaaaaaa", routes = [] }
  }
  expect_failures = [data.aws_nat_gateway.site["subnet-33333333333333333"]]
}

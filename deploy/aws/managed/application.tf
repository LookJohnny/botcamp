locals {
  service    = var.application == null ? {} : { api = var.application }
  dns_suffix = var.site == "cn" ? "amazonaws.com.cn" : "amazonaws.com"
  registry   = "${var.account_id}.dkr.ecr.${local.region}.${local.dns_suffix}/"
}

resource "aws_cloudwatch_log_group" "service" {
  for_each          = local.service
  name              = "/ecs/${local.name}"
  retention_in_days = 14
  skip_destroy      = true
}

# ECS uses the execution identity for start-up only. The application cannot read
# other secrets, pull images or write logs using its own task role.
resource "aws_iam_role" "execution" {
  for_each           = local.service
  name               = "${local.name}-execution"
  assume_role_policy = aws_iam_role.files.assume_role_policy
}
resource "aws_iam_role_policy" "execution" {
  for_each = local.service
  name     = "regional-startup"
  role     = aws_iam_role.execution[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = "ecr:GetAuthorizationToken", Resource = "*" },
      {
        Effect   = "Allow", Action = ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"]
        Resource = "arn:${local.partition}:ecr:${local.region}:${var.account_id}:repository/${split("@", trimprefix(each.value.image, local.registry))[0]}"
      },
      {
        Effect   = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.service[each.key].arn}:log-stream:gateway/api/*"
      },
      {
        Effect   = "Allow", Action = "secretsmanager:GetSecretValue"
        Resource = [each.value.db_password_secret_arn, each.value.relay_secret_arn]
      }
    ]
  })
}

resource "aws_ecs_task_definition" "service" {
  for_each                 = local.service
  family                   = local.name
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = "512"
  memory                   = "1024"
  task_role_arn            = aws_iam_role.files.arn
  execution_role_arn       = aws_iam_role.execution[each.key].arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  volume {
    name = "data"
    efs_volume_configuration {
      file_system_id     = data.aws_efs_access_point.data[each.key].file_system_id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = each.value.data_access_point_id
        iam             = "ENABLED"
      }
    }
  }
  container_definitions = jsonencode([{
    name         = "api"
    image        = each.value.image
    command      = ["node", "deploy/aws/start-managed.mjs"]
    user         = "1000:1000"
    essential    = true
    stopTimeout  = 60
    portMappings = [{ containerPort = 4020, protocol = "tcp" }]
    mountPoints  = [{ sourceVolume = "data", containerPath = "/app/.botcamp-data", readOnly = false }]
    healthCheck = {
      command     = ["CMD", "node", "-e", "fetch('http://127.0.0.1:4020/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 90
    }
    environment = [for name, value in {
      NODE_ENV                  = "production"
      HOST                      = "0.0.0.0"
      PORT                      = "4020"
      BOTCAMP_DEPLOYMENT_MODE   = "saas"
      BOTCAMP_DISABLE_DEMO_SEED = "true"
      BOTCAMP_CLEAN_WORKSPACE   = "true"
      BOTCAMP_COOKIE_SECURE     = "true"
      BOTCAMP_STORAGE_DRIVER    = "postgres"
      BOTCAMP_DB_HOST           = aws_db_instance.site.address
      BOTCAMP_DB_USER           = "botcamp_app"
      BOTCAMP_POSTGRES_SCHEMA   = "botcamp"
      BOTCAMP_PG_BLOB_DIR       = "/app/.botcamp-data/pg-botcamp.blobs"
      BOTCAMP_REGION            = var.site
      BOTCAMP_PEER_URL          = "https://${each.value.peer_domain}"
      BOTCAMP_REGION_ADMISSION  = each.value.admission
      BOTCAMP_RELAY_CONCURRENCY = tostring(each.value.relay_concurrency)
      BOTCAMP_OBJECT_STORE      = "s3"
      BOTCAMP_S3_CREDENTIALS    = "ecs"
      BOTCAMP_S3_REGION         = local.region
      BOTCAMP_S3_BUCKET         = aws_s3_bucket.files.bucket
      BOTCAMP_S3_ENDPOINT       = "https://s3.${local.region}.${local.dns_suffix}"
      BOTCAMP_S3_PREFIX         = trimsuffix(local.prefix, "/")
    } : { name = name, value = value }]
    secrets = [
      { name = "BOTCAMP_DB_PASSWORD", valueFrom = each.value.db_password_secret_arn },
      { name = "BOTCAMP_RELAY_SECRET", valueFrom = each.value.relay_secret_arn }
    ]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.service[each.key].name
        awslogs-region        = local.region
        awslogs-stream-prefix = "gateway"
        mode                  = "non-blocking"
        max-buffer-size       = "1m"
      }
    }
  }])
  lifecycle {
    create_before_destroy = true
  }
}

# One writer per home site, including during upgrades. This deliberately
# trades brief update downtime for avoiding overlapping scheduling and writers.
resource "aws_ecs_service" "service" {
  for_each                           = local.service
  name                               = local.name
  cluster                            = aws_ecs_cluster.site.arn
  task_definition                    = aws_ecs_task_definition.service[each.key].arn
  launch_type                        = "FARGATE"
  platform_version                   = "1.4.0"
  desired_count                      = 1
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100
  availability_zone_rebalancing      = "DISABLED"
  enable_execute_command             = false
  wait_for_steady_state              = true
  health_check_grace_period_seconds  = 120
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    assign_public_ip = false
    subnets          = var.private_subnet_ids
    security_groups  = [aws_security_group.tier["api"].id]
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = 4020
  }
  depends_on = [
    aws_ecs_cluster_capacity_providers.site,
    aws_iam_role_policy.execution, aws_iam_role_policy.files, aws_iam_role_policy.mount,
    aws_lb_listener_rule.client, aws_lb_listener_rule.peer, aws_lb_listener_rule.peer_only,
    aws_vpc_security_group_ingress_rule.mount, aws_vpc_security_group_egress_rule.mount,
    aws_vpc_security_group_ingress_rule.flow, aws_vpc_security_group_egress_rule.flow,
    aws_vpc_security_group_egress_rule.files, aws_vpc_security_group_egress_rule.outbound,
    aws_s3_bucket_policy.files, aws_s3_bucket_versioning.files, aws_s3_bucket_server_side_encryption_configuration.files,
    data.aws_efs_file_system.data, data.aws_efs_mount_target.data, data.aws_nat_gateway.site
  ]
}

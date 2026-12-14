resource "aws_lb" "site" {
  name                       = local.name
  load_balancer_type         = "application"
  internal                   = false
  ip_address_type            = "ipv4"
  subnets                    = var.public_subnet_ids
  security_groups            = [aws_security_group.tier["edge"].id]
  drop_invalid_header_fields = true
  enable_deletion_protection = true
  # BotCamp emits SSE data every 20 s. Keep ALB below Node's 65 s idle keepalive.
  idle_timeout = 60
  lifecycle {
    precondition {
      condition     = length(local.public_azs) == 2 && local.public_azs == local.private_azs
      error_message = "Place one public and one private subnet in each of two distinct availability zones."
    }
  }
}
resource "aws_lb_target_group" "api" {
  # Short draining is only safe after the operator has quiesced both sites.
  # This changes ALB timing alone. The single-writer deployment stays stop-first.
  name                 = "${local.name}-api"
  vpc_id               = var.vpc_id
  target_type          = "ip"
  port                 = 4020
  protocol             = "HTTP"
  protocol_version     = "HTTP1"
  deregistration_delay = var.quiesced_replacement ? 5 : 90
  health_check {
    # Keep a comparable failure horizon despite more frequent readiness checks.
    path                = "/readyz"
    protocol            = "HTTP"
    matcher             = "200"
    interval            = var.quiesced_replacement ? 6 : 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = var.quiesced_replacement ? 8 : 3
  }
}
resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.site.arn
  port              = 443
  protocol          = "HTTPS"
  certificate_arn   = var.certificate_arn
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
}
resource "aws_lb_listener_rule" "private_metrics" {
  listener_arn = aws_lb_listener.https.arn
  priority     = 1
  condition {
    path_pattern { values = ["/metrics*"] }
  }
  action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
}

# The foundation remains idle unless an application is explicitly configured.
resource "aws_ecs_cluster" "site" {
  name = local.name
}
resource "aws_ecs_cluster_capacity_providers" "site" {
  cluster_name       = aws_ecs_cluster.site.name
  capacity_providers = ["FARGATE"]
  default_capacity_provider_strategy {
    capacity_provider = "FARGATE"
    weight            = 1
  }
}

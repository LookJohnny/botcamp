# Use the same client allowlist as the regional Caddy deployment. ALB
# supports at most three path comparisons per condition. Fail closed if the
# matcher changes shape. The exchange route is never a public client path.
locals {
  peer_sources = var.application == null ? toset([]) : toset([for ip in var.application.peer_nat_ipv4 : "${ip}/32"])
  client_block = regex("(?s)@client\\s*\\{([^}]*)\\}", file("${path.module}/../Caddyfile"))[0]
  client_paths = flatten([for line in compact([for l in split("\n", local.client_block) : trimspace(l)]) :
    regexall("[^\\s]+", regex("^path\\s+(.+)$", line)[0])
  ])
  client_rules = var.application == null ? {} : { for i, paths in chunklist(local.client_paths, 3) : i => paths }
}

resource "aws_lb_listener_rule" "peer" {
  for_each     = local.service
  listener_arn = aws_lb_listener.https.arn
  priority     = 2
  condition {
    host_header { values = [each.value.domain] }
  }
  condition {
    source_ip { values = local.peer_sources }
  }
  condition {
    http_request_method { values = ["POST"] }
  }
  condition {
    path_pattern { values = ["/v1/regions/exchange"] }
  }
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}
resource "aws_lb_listener_rule" "peer_only" {
  for_each     = local.service
  listener_arn = aws_lb_listener.https.arn
  priority     = 3
  condition {
    source_ip { values = local.peer_sources }
  }
  action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      status_code  = "404"
    }
  }
}
resource "aws_lb_listener_rule" "client" {
  for_each     = local.client_rules
  listener_arn = aws_lb_listener.https.arn
  priority     = 10 + tonumber(each.key)
  condition {
    host_header { values = [var.application.domain] }
  }
  condition {
    path_pattern { values = each.value }
  }
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

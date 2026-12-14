output "site" { value = var.site }
output "region" { value = local.region }
output "account_id" { value = var.account_id }
output "foundation" {
  description = "Regional resources shared by the foundation and optional gateway."
  value = {
    cluster_arn          = aws_ecs_cluster.site.arn
    target_group_arn     = aws_lb_target_group.api.arn
    load_balancer_dns    = aws_lb.site.dns_name
    private_subnet_ids   = var.private_subnet_ids
    api_security_group   = aws_security_group.tier["api"].id
    database_host        = aws_db_instance.site.address
    attachments_bucket   = aws_s3_bucket.files.bucket
    attachments_prefix   = local.prefix
    attachments_role_arn = aws_iam_role.files.arn
  }
}
output "gateway" {
  description = "Enabled gateway and fixed peer allowlist inputs. No DNS change is made."
  value = var.application == null ? null : {
    service_arn         = aws_ecs_service.service["api"].arn
    task_definition_arn = aws_ecs_task_definition.service["api"].arn
    target_group_arn    = aws_lb_target_group.api.arn
    hostname            = var.application.domain
    log_group           = aws_cloudwatch_log_group.service["api"].name
    outbound_ipv4       = toset([for nat in data.aws_nat_gateway.site : nat.public_ip])
  }
}

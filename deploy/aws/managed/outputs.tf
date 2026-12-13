output "site" { value = var.site }
output "region" { value = local.region }
output "account_id" { value = var.account_id }
output "foundation" {
  description = "Regional resource references for future integration. No service or workloads are deployed."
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

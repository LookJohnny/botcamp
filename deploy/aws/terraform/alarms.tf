resource "aws_budgets_budget" "account" {
  name         = "${local.name}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_limit)
  limit_unit   = local.china ? "CNY" : "USD"
  time_unit    = "MONTHLY"
  dynamic "notification" {
    for_each = [80, 100]
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = [var.operator_email]
    }
  }
}
resource "aws_sns_topic" "ops" {
  name = "${local.name}-ops"
}
resource "aws_sns_topic_subscription" "ops" {
  count     = local.china ? 0 : 1
  topic_arn = aws_sns_topic.ops.arn
  protocol  = "email"
  endpoint  = var.operator_email
}
# New SNS email subscriptions are being discontinued in the China partition.
# Keep an independent durable inbox until the local on-call integration acknowledges events.
resource "aws_sqs_queue" "ops" {
  count                     = local.china ? 1 : 0
  name                      = "${local.name}-alarms"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
}
resource "aws_sqs_queue_policy" "ops" {
  count     = local.china ? 1 : 0
  queue_url = aws_sqs_queue.ops[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow", Principal = "*", Action = "sqs:SendMessage"
      Resource = aws_sqs_queue.ops[0].arn
      Condition = {
        ArnEquals    = { "aws:SourceArn" = aws_sns_topic.ops.arn }
        StringEquals = { "aws:SourceAccount" = var.account_id }
      }
    }]
  })
}
resource "aws_sns_topic_subscription" "china" {
  count                = local.china ? 1 : 0
  topic_arn            = aws_sns_topic.ops.arn
  protocol             = "sqs"
  raw_message_delivery = true
  endpoint             = aws_sqs_queue.ops[0].arn
  depends_on           = [aws_sqs_queue_policy.ops]
}
output "alarm_topic" { value = aws_sns_topic.ops.arn }
output "alarm_queue_url" { value = one(aws_sqs_queue.ops[*].url) }
resource "aws_cloudwatch_metric_alarm" "site" {
  for_each = merge({
    Ready           = { threshold = 1, op = "LessThanThreshold", stat = "Minimum", period = 60, count = 3 }
    PeerReachable   = { threshold = 1, op = "LessThanThreshold", stat = "Minimum", period = 60, count = 3 }
    BackupFits      = { threshold = 1, op = "LessThanThreshold", stat = "Minimum", period = 300, count = 2 }
    PendingSeconds  = { threshold = 120, op = "GreaterThanThreshold", stat = "Maximum", period = 60, count = 2 }
    DiskUsedPercent = { threshold = 80, op = "GreaterThanThreshold", stat = "Maximum", period = 60, count = 2 }
    BackupAgeHours  = { threshold = 26, op = "GreaterThanThreshold", stat = "Maximum", period = 300, count = 1 }
    }, var.paired_checkpoints ? {
    PairedAgeHours = { threshold = 26, op = "GreaterThanThreshold", stat = "Maximum", period = 300, count = 1 }
  } : {})
  alarm_name          = "${local.name}-${each.key}"
  namespace           = local.namespace
  metric_name         = each.key
  period              = each.value.period
  evaluation_periods  = each.value.count
  statistic           = each.value.stat
  threshold           = each.value.threshold
  comparison_operator = each.value.op
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.ops.arn]
  ok_actions          = [aws_sns_topic.ops.arn]
}

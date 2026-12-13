mock_provider "aws" {}
variables {
  site           = "cn"
  account_id     = "111111111111"
  operator_email = "operator@example.com"
  domains        = { cn = "cn.example.com", us = "us.example.com" }
  az             = "cn-northwest-1a"
  monthly_limit  = 350
  ami_id         = "ami-0123456789abcdef0"
}
run "cn" {
  command = plan
  assert {
    condition     = contains(keys(aws_cloudwatch_metric_alarm.site), "PeerReachable") && contains(keys(aws_cloudwatch_metric_alarm.site), "BackupFits") && !contains(keys(aws_cloudwatch_metric_alarm.site), "PairedAgeHours")
    error_message = "Always monitor the transport and space. Paired checkpoint exchange must be opt-in."
  }
  assert {
    condition     = length(aws_sns_topic_subscription.ops) == 0 && aws_sns_topic_subscription.china[0].protocol == "sqs" && aws_sqs_queue.ops[0].sqs_managed_sse_enabled
    error_message = "Do not rely on SNS email subscriptions in China."
  }
  assert {
    condition     = aws_budgets_budget.account.limit_unit == "CNY" && startswith(aws_iam_role_policy_attachment.ssm.policy_arn, "arn:aws-cn:") && output.region == "cn-northwest-1"
    error_message = "China's partition, home or billing currency changed."
  }
  assert {
    condition     = aws_ebs_volume.data.encrypted && aws_s3_bucket_public_access_block.site.block_public_policy && aws_s3_bucket_versioning.site.versioning_configuration[0].status == "Enabled"
    error_message = "Durable data must have a protected backup destination."
  }
  assert {
    condition     = length(aws_security_group.host.ingress) == 1 && one(aws_security_group.host.ingress).from_port == 80 && aws_instance.host.metadata_options[0].http_tokens == "required"
    error_message = "The default site must accept only ACME/redirect HTTP."
  }
}
run "us" {
  command = plan
  variables {
    site               = "us"
    az                 = "us-east-1b"
    https_sources      = ["192.0.2.1/32", "198.51.100.0/28"]
    relay_concurrency  = 4
    monthly_limit      = 55
    paired_checkpoints = true
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.site["PairedAgeHours"].treat_missing_data == "breaching"
    error_message = "An unverified recovery point must alert the operator."
  }
  assert {
    condition     = length(aws_sqs_queue.ops) == 0 && aws_sns_topic_subscription.ops[0].protocol == "email"
    error_message = "The US operator needs SNS email confirmation."
  }
  assert {
    condition     = output.region == "us-east-1" && aws_budgets_budget.account.limit_unit == "USD" && startswith(aws_iam_role_policy_attachment.ssm.policy_arn, "arn:aws:")
    error_message = "Unexpected US region or partition."
  }
  assert {
    condition     = length(aws_security_group.host.ingress) == 3 && alltrue([for r in aws_security_group.host.ingress : r.from_port == 80 || (r.from_port == 443 && !contains(r.cidr_blocks, "0.0.0.0/0"))])
    error_message = "Only the approved sources may reach Caddy's HTTPS listener."
  }
}
run "invalid" {
  command = plan
  variables {
    az                = "us-east-1a"
    https_sources     = ["0.0.0.0/0"]
    relay_concurrency = 17
    domains           = { cn = "cn.example.com", us = "https://cn.example.com/path" }
  }
  expect_failures = [var.az, var.https_sources, var.relay_concurrency, var.domains]
}
run "separate_public" {
  command = plan
  variables {
    peer_ipv4     = "192.0.2.1"
    https_sources = ["198.51.100.0/28"]
    public_https  = { approval_ref = "MOCK-ONLY", sources = ["0.0.0.0/0"] }
  }
  assert {
    condition = length(aws_security_group.host.ingress) == 4 && alltrue([
      for r in aws_security_group.host.ingress : r.from_port == 80 ||
      (r.from_port == 443 && !contains(r.cidr_blocks, "0.0.0.0/0")) ||
      (r.from_port == 8443 && r.to_port == 8443 && contains(r.cidr_blocks, "0.0.0.0/0"))
    ])
    error_message = "The public listener must leave pilot and exchange HTTPS restricted."
  }
  assert {
    condition     = output.ingress_bootstrap == "BOTCAMP_PEER_IPV4=192.0.2.1\nBOTCAMP_REGION_ADMISSION=closed\n"
    error_message = "Public routing must never grant signup."
  }
}
run "unapproved_public" {
  command = plan
  variables {
    peer_ipv4    = "192.0.2.1"
    public_https = { approval_ref = " ", sources = ["0.0.0.0/0"] }
  }
  expect_failures = [var.public_https]
}
run "invalid_peer" {
  command = plan
  variables {
    peer_ipv4 = "192.0.2.0/24"
  }
  expect_failures = [var.peer_ipv4]
}

run "cn_paired" {
  command = plan
  variables {
    paired_checkpoints = true
  }
  assert {
    condition     = aws_cloudwatch_metric_alarm.site["PairedAgeHours"].treat_missing_data == "breaching" && output.region == "cn-northwest-1"
    error_message = "An opted-in China site must monitor and exchange checkpoint proofs."
  }
}

run "us_independent" {
  command = plan
  variables {
    site          = "us"
    az            = "us-east-1b"
    monthly_limit = 55
  }
  assert {
    condition     = !contains(keys(aws_cloudwatch_metric_alarm.site), "PairedAgeHours") && output.region == "us-east-1"
    error_message = "US proof exchange must be off by default."
  }
}

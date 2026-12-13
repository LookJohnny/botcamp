# One instance and a separately retained encrypted data volume per site.
data "aws_ami" "host" {
  owners = ["amazon"]
  filter {
    name   = "image-id"
    values = [var.ami_id]
  }
  filter {
    name   = "name"
    values = ["al2023-ami-2023.*-kernel-*-x86_64"]
  }
  filter {
    name   = "state"
    values = ["available"]
  }
}
resource "aws_vpc" "site" {
  cidr_block           = "10.52.0.0/16"
  enable_dns_hostnames = true
}
resource "aws_internet_gateway" "site" {
  vpc_id = aws_vpc.site.id
}
resource "aws_subnet" "host" {
  vpc_id            = aws_vpc.site.id
  availability_zone = var.az
  cidr_block        = "10.52.1.0/24"
}
resource "aws_route_table" "host" {
  vpc_id = aws_vpc.site.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.site.id
  }
}
resource "aws_route_table_association" "host" {
  subnet_id      = aws_subnet.host.id
  route_table_id = aws_route_table.host.id
}
resource "aws_vpc_endpoint" "s3" {
  vpc_id          = aws_vpc.site.id
  service_name    = "com.amazonaws.${local.region}.s3"
  route_table_ids = [aws_route_table.host.id]
}
resource "aws_security_group" "host" {
  name        = local.name
  vpc_id      = aws_vpc.site.id
  description = "Caddy HTTP challenge and approved HTTPS clients only"
  # Caddy's HTTP listener serves ACME challenges and redirects, never the API.
  ingress {
    protocol    = "tcp"
    from_port   = 80
    to_port     = 80
    cidr_blocks = ["0.0.0.0/0"]
  }
  dynamic "ingress" {
    for_each = setunion(var.https_sources, var.peer_ipv4 == null ? [] : ["${var.peer_ipv4}/32"])
    content {
      protocol    = "tcp"
      from_port   = 443
      to_port     = 443
      cidr_blocks = [ingress.value]
    }
  }
  dynamic "ingress" {
    for_each = var.public_https == null ? [] : var.public_https.sources
    content {
      protocol    = "tcp"
      from_port   = 8443
      to_port     = 8443
      cidr_blocks = [ingress.value]
    }
  }
  egress {
    protocol    = "tcp"
    from_port   = 443
    to_port     = 443
    cidr_blocks = ["0.0.0.0/0"]
  }
}
resource "aws_ebs_volume" "data" {
  availability_zone = var.az
  encrypted         = true
  size              = 40
  type              = "gp3"
  tags              = { Name = "${local.name}-data" }
  lifecycle { prevent_destroy = true }
}
resource "aws_instance" "host" {
  ami                         = data.aws_ami.host.id
  instance_type               = "t3.medium"
  subnet_id                   = aws_subnet.host.id
  iam_instance_profile        = aws_iam_instance_profile.host.name
  vpc_security_group_ids      = [aws_security_group.host.id]
  associate_public_ip_address = false
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  root_block_device {
    volume_type = "gp3"
    volume_size = 20
    encrypted   = true
  }
  credit_specification { cpu_credits = "standard" }
  tags                        = { Name = local.name }
  user_data_replace_on_change = true
  user_data                   = <<-BOOT
    #!/bin/bash
    set -euo pipefail
    install -d -m 0700 /etc/botcamp
    cat > /etc/botcamp/region.env <<'ENV'
    AWS_REGION=${local.region}
    BOTCAMP_REGION=${var.site}
    BOTCAMP_DOMAIN=${var.domains[var.site]}
    CADDY_EMAIL=${var.operator_email}
    BOTCAMP_PEER_URL=https://${var.domains[local.china ? "us" : "cn"]}
    BOTCAMP_RELAY_CONCURRENCY=${var.relay_concurrency}
    BOTCAMP_PAIRED_CHECKPOINTS=${var.paired_checkpoints ? 1 : 0}
    BOTCAMP_RELAY_SECRET_FILE=/run/botcamp/pair.key
    BOTCAMP_SECRET_ID=${aws_secretsmanager_secret.pair.arn}
    BOTCAMP_VOLUME_ID=${aws_ebs_volume.data.id}
    BOTCAMP_REGION_BACKUP_ROOT=/srv/botcamp/staging
    BOTCAMP_BACKUP_BUCKET=${aws_s3_bucket.site.id}
    BOTCAMP_BACKUP_BUCKET_OWNER=${var.account_id}
    ENV
    chmod 0600 /etc/botcamp/region.env
  BOOT
  lifecycle {
    precondition {
      condition     = !endswith(var.domains.cn, ".invalid") && !endswith(var.domains.us, ".invalid") && !endswith(var.operator_email, ".invalid")
      error_message = "Replace sample domains and email before provisioning."
    }
  }
}
resource "aws_eip" "host" {
  domain     = "vpc"
  instance   = aws_instance.host.id
  depends_on = [aws_internet_gateway.site]
}
resource "aws_volume_attachment" "data" {
  device_name                    = "/dev/sdf"
  volume_id                      = aws_ebs_volume.data.id
  instance_id                    = aws_instance.host.id
  stop_instance_before_detaching = true
}
output "host_ip" { value = aws_eip.host.public_ip }
output "instance_id" { value = aws_instance.host.id }
output "data_volume_id" { value = aws_ebs_volume.data.id }
output "bucket" { value = aws_s3_bucket.site.id }
output "secret_id" { value = aws_secretsmanager_secret.pair.arn }
output "site" { value = var.site }
output "account_id" { value = var.account_id }
output "region" { value = local.region }

# Keep changeable access settings outside user_data. Modifying user_data
# replaces the instance, including when the peer only just acquired its EIP.
output "ingress_bootstrap" {
  description = "Initial /etc/botcamp/ingress.env for this host. Review before installation."
  value       = var.peer_ipv4 == null ? null : <<-ENV
    BOTCAMP_PEER_IPV4=${var.peer_ipv4}
    BOTCAMP_REGION_ADMISSION=closed
  ENV
}

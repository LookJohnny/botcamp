resource "aws_s3_bucket" "files" {
  bucket        = local.bucket
  force_destroy = false
  lifecycle { prevent_destroy = true }
}
resource "aws_s3_bucket_public_access_block" "files" {
  bucket                  = aws_s3_bucket.files.id
  block_public_acls       = true
  ignore_public_acls      = true
  block_public_policy     = true
  restrict_public_buckets = true
}
resource "aws_s3_bucket_ownership_controls" "files" {
  bucket = aws_s3_bucket.files.id
  rule { object_ownership = "BucketOwnerEnforced" }
}
resource "aws_s3_bucket_server_side_encryption_configuration" "files" {
  bucket = aws_s3_bucket.files.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}
resource "aws_s3_bucket_versioning" "files" {
  bucket = aws_s3_bucket.files.id
  versioning_configuration { status = "Enabled" }
}
locals {
  files_arn = "arn:${local.partition}:s3:::${aws_s3_bucket.files.bucket}"
  files_condition = { StringEquals = {
    "aws:ResourceAccount" = var.account_id
    "aws:SourceVpce"      = data.aws_vpc_endpoint.files.id
  } }
}
resource "aws_s3_bucket_policy" "files" {
  bucket     = aws_s3_bucket.files.id
  depends_on = [aws_s3_bucket_public_access_block.files]
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny", Principal = "*", Action = "s3:*",
      Resource  = [local.files_arn, "${local.files_arn}/*"],
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}
# Application identity. No execution privileges, admin secret access or bucket listing.
resource "aws_iam_role" "files" {
  name = "${local.name}-files"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow", Action = "sts:AssumeRole",
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Condition = {
        StringEquals = { "aws:SourceAccount" = var.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:${local.partition}:ecs:${local.region}:${var.account_id}:*" }
      }
    }]
  })
}
resource "aws_iam_role_policy" "files" {
  name = "regional-attachments"
  role = aws_iam_role.files.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Action    = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource  = "${local.files_arn}/${local.prefix}uploads/*"
        Condition = local.files_condition
      },
      {
        Effect    = "Allow"
        Action    = ["s3:GetObject"]
        Resource  = "${local.files_arn}/${local.prefix}models/*"
        Condition = local.files_condition
      }
    ]
  })
}

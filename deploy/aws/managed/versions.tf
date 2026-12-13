terraform {
  required_version = ">= 1.12.0, < 2.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  backend "s3" {}
}

locals {
  region    = var.site == "cn" ? "cn-northwest-1" : "us-east-1"
  partition = var.site == "cn" ? "aws-cn" : "aws"
  name      = "botcamp-${var.site}-managed"
  bucket    = "${local.name}-files-${var.account_id}-${local.region}"
  prefix    = "attachments/${var.site}/"
}

provider "aws" {
  region              = local.region
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = { Application = "BotCamp", Site = var.site, Stack = "managed" }
  }
}

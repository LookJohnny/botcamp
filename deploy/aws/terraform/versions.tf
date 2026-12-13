terraform {
  required_version = ">= 1.11, < 2"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  backend "s3" {}
}

locals {
  china      = var.site == "cn"
  region     = local.china ? "cn-northwest-1" : "us-east-1"
  partition  = local.china ? "aws-cn" : "aws"
  dns_suffix = local.china ? "amazonaws.com.cn" : "amazonaws.com"
  name       = "botcamp-${var.site}"
  namespace  = "BotCamp/${var.site}"
}

provider "aws" {
  region              = local.region
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = { Application = "BotCamp", Site = var.site }
  }
}

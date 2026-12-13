resource "aws_db_subnet_group" "site" {
  name       = local.name
  subnet_ids = var.private_subnet_ids
}
resource "aws_db_parameter_group" "postgres" {
  name   = "${local.name}-pg17"
  family = "postgres17"
  parameter {
    name         = "rds.force_ssl"
    value        = "1"
    apply_method = "pending-reboot"
  }
}
resource "aws_db_instance" "site" {
  identifier                  = local.name
  engine                      = "postgres"
  engine_version              = "17"
  instance_class              = "db.t3.medium"
  db_name                     = "botcamp"
  username                    = "botcamp_admin"
  manage_master_user_password = true
  parameter_group_name        = aws_db_parameter_group.postgres.name
  db_subnet_group_name        = aws_db_subnet_group.site.name
  vpc_security_group_ids      = [aws_security_group.tier["database"].id]
  port                        = 5432
  multi_az                    = var.multi_az
  publicly_accessible         = false
  storage_type                = "gp3"
  allocated_storage           = 40
  storage_encrypted           = true
  auto_minor_version_upgrade  = true
  allow_major_version_upgrade = false
  backup_retention_period     = 14
  copy_tags_to_snapshot       = true
  delete_automated_backups    = false
  deletion_protection         = true
  skip_final_snapshot         = false
  final_snapshot_identifier   = "${local.name}-final"
  lifecycle { prevent_destroy = true }
}

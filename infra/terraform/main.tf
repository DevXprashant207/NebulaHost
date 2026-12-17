variable "ami_id" { type = string }
variable "instance_type" {
  type    = string
  default = "t4g.small"
}
variable "vpc_id" { type = string }
variable "subnet_id" { type = string }

resource "aws_security_group" "web" {
  name_prefix = "nebulahost-demo-"
  description = "Restricted NebulaHost demo HTTPS and certificate validation"
  vpc_id      = var.vpc_id
  ingress {
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
  tags = { Project = "NebulaHost", Purpose = "restricted-demo" }
}

resource "aws_iam_role" "host" {
  name = "nebulahost-demo-host"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "ec2.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}
resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.host.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}
resource "aws_iam_role_policy_attachment" "ecr" {
  role       = aws_iam_role.host.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly"
}
resource "aws_iam_instance_profile" "host" {
  name = "nebulahost-demo-host"
  role = aws_iam_role.host.name
}

resource "aws_instance" "host" {
  ami                         = var.ami_id
  instance_type               = var.instance_type
  subnet_id                   = var.subnet_id
  associate_public_ip_address = false
  vpc_security_group_ids      = [aws_security_group.web.id]
  iam_instance_profile        = aws_iam_instance_profile.host.name
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  root_block_device {
    volume_size = 20
    volume_type = "gp3"
    encrypted   = true
  }
  tags = { Name = "nebulahost-restricted-demo", Project = "NebulaHost" }
}
resource "aws_eip" "host" {
  domain = "vpc"
  tags   = { Name = "nebulahost-restricted-demo" }
}
resource "aws_eip_association" "host" {
  instance_id   = aws_instance.host.id
  allocation_id = aws_eip.host.id
}
resource "aws_ecr_repository" "services" {
  for_each = toset(["frontend", "upload-service", "request-handler"])
  name     = "nebulahost/${each.key}"
  image_scanning_configuration { scan_on_push = true }
}
output "host_public_ip" { value = aws_eip.host.public_ip }
output "ecr_repositories" { value = { for name, repo in aws_ecr_repository.services : name => repo.repository_url } }

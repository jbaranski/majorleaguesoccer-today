#!/usr/bin/env node
import * as dotenv from 'dotenv';
import * as cdk from 'aws-cdk-lib';
import { GitHubOidcStack } from '../lib/github-oidc-stack';

// Load environment variables
dotenv.config();

const app = new cdk.App();

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

// Create the GitHub OIDC stack
new GitHubOidcStack(app, 'MLSTodayGitHubOidcStack', {
  env: {
    account: requireEnv('CDK_AWS_ACCOUNT'),
    region: requireEnv('CDK_AWS_REGION')
  },
  description: 'GitHub Actions OIDC integration and workflow schedule for MLS Today',
  githubOwner: requireEnv('GITHUB_OWNER'),
  githubRepo: requireEnv('GITHUB_REPO'),
  githubBranch: requireEnv('GITHUB_BRANCH'),
  githubTokenSecretName: requireEnv('GITHUB_DISPATCH_TOKEN_SECRET_NAME'),
  githubTokenSecretKey: requireEnv('GITHUB_DISPATCH_TOKEN_SECRET_KEY'),
  alertEmail: requireEnv('ALERT_EMAIL')
});

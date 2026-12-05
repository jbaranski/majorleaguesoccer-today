import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as iam from 'aws-cdk-lib/aws-iam';
import { GitHubDispatchAlarmConstruct } from './github-dispatch-alarm-construct';
import { GitHubDispatchScheduleConstruct } from './github-dispatch-schedule-construct';

export interface GitHubOidcStackProps extends cdk.StackProps {
  githubOwner: string;
  githubRepo: string;
  githubBranch: string;
  /** Secrets Manager secret holding a GitHub token with Actions read/write on the repo (created outside this stack) */
  githubTokenSecretName: string;
  /** Key inside that secret whose value is the token */
  githubTokenSecretKey: string;
  /** Receives an email when a scheduled workflow dispatch fails */
  alertEmail: string;
}

const GITHUB_OIDC_HOST = 'token.actions.githubusercontent.com';

export class GitHubOidcStack extends cdk.Stack {
  public readonly role: iam.Role;
  /** IAM allows one provider per URL, so this ARN is fixed for the account */
  public readonly oidcProviderArn: string;

  constructor(scope: Construct, id: string, props: GitHubOidcStackProps) {
    super(scope, id, props);

    this.oidcProviderArn = cdk.Arn.format(
      { service: 'iam', region: '', resource: 'oidc-provider', resourceName: GITHUB_OIDC_HOST },
      this
    );

    // Native CloudFormation resource, no Lambda. One-time migration off the old Lambda-backed
    // OpenIdConnectProvider (see cdk/README.md): deploy once with -c skipOidcProvider=true to delete the old
    // provider, then deploy normally to create this one. Remove the flag once migrated.
    const skipOidcProvider = String(this.node.tryGetContext('skipOidcProvider')) === 'true';
    const oidcProvider = skipOidcProvider
      ? undefined
      : new iam.OidcProviderNative(this, 'GitHubOidcProviderNative', {
          url: `https://${GITHUB_OIDC_HOST}`,
          clientIds: ['sts.amazonaws.com'],
          // GitHub's OIDC thumbprints
          thumbprints: ['6938fd4d98bab03faadb97b34396831e3780aea1'],
          removalPolicy: cdk.RemovalPolicy.DESTROY
        });

    // Create DynamoDB permissions policy
    const dynamoPolicy = new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ['dynamodb:Query'],
          resources: [
            `arn:aws:dynamodb:${this.region}:${this.account}:table/EmailCollector`,
            `arn:aws:dynamodb:${this.region}:${this.account}:table/EmailCollector/index/SiteIndex`
          ]
        })
      ]
    });

    // Create IAM role for GitHub Actions
    this.role = new iam.Role(this, 'GitHubActionsRole', {
      roleName: `GitHubActions-${props.githubRepo}-Role`,
      description: `Allows GitHub Actions in ${props.githubOwner}/${props.githubRepo} to query DynamoDB`,
      assumedBy: new iam.WebIdentityPrincipal(this.oidcProviderArn, {
        StringEquals: {
          'token.actions.githubusercontent.com:sub': `repo:${props.githubOwner}/${props.githubRepo}:ref:refs/heads/${props.githubBranch}`,
          'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com'
        }
      }),
      inlinePolicies: {
        DynamoDBQueryPolicy: dynamoPolicy
      },
      maxSessionDuration: cdk.Duration.hours(1)
    });
    if (oidcProvider) {
      this.role.node.addDependency(oidcProvider);
    }

    // Output the role ARN for GitHub Secrets
    new cdk.CfnOutput(this, 'GitHubActionsRoleArn', {
      value: this.role.roleArn,
      description: 'IAM Role ARN for GitHub Actions OIDC authentication',
      exportName: `${this.stackName}-GitHubActionsRoleArn`
    });

    // Output the OIDC provider ARN
    new cdk.CfnOutput(this, 'OidcProviderArn', {
      value: this.oidcProviderArn,
      description: 'GitHub OIDC Provider ARN',
      exportName: `${this.stackName}-OidcProviderArn`
    });

    // Output GitHub repository configuration
    new cdk.CfnOutput(this, 'GitHubRepository', {
      value: `${props.githubOwner}/${props.githubRepo}`,
      description: 'GitHub repository configured for OIDC access'
    });

    const dispatchSchedule = new GitHubDispatchScheduleConstruct(this, 'GitHubDispatchSchedule', {
      githubOwner: props.githubOwner,
      githubRepo: props.githubRepo,
      githubBranch: props.githubBranch,
      githubTokenSecretName: props.githubTokenSecretName,
      githubTokenSecretKey: props.githubTokenSecretKey
    });

    new GitHubDispatchAlarmConstruct(this, 'GitHubDispatchAlarm', {
      eventBusName: dispatchSchedule.eventBusName,
      ruleNames: dispatchSchedule.ruleNames,
      alertEmail: props.alertEmail
    });

    // Last line: also covers resources that constructs create internally.
    cdk.RemovalPolicies.of(this).destroy();
  }
}

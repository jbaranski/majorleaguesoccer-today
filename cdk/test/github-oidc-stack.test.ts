import { describe, expect, it } from '@jest/globals';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { GitHubOidcStack } from '../lib/github-oidc-stack';

const stackProps = {
  env: { account: '111111111111', region: 'us-east-1' },
  githubOwner: 'owner',
  githubRepo: 'repo',
  githubBranch: 'main',
  githubTokenSecretName: 'jbaranski/majorleaguesoccer-today',
  githubTokenSecretKey: 'jbaranski/majorleaguesoccer-today',
  alertEmail: 'alerts@example.com'
};

const template = Template.fromStack(new GitHubOidcStack(new App(), 'TestStack', stackProps));

type PolicyStatement = { Action: string | string[]; Resource: unknown };

function allPolicyStatements(): PolicyStatement[] {
  const policies = [
    ...Object.values(template.findResources('AWS::IAM::Policy')).map((p) => p.Properties.PolicyDocument),
    ...Object.values(template.findResources('AWS::IAM::Role')).flatMap((r) =>
      (r.Properties.Policies ?? []).map((p: { PolicyDocument: unknown }) => p.PolicyDocument)
    )
  ];
  return policies.flatMap((doc) => (doc as { Statement: PolicyStatement[] }).Statement);
}

function dispatchRule(cron: string) {
  const rules = template.findResources('AWS::Events::Rule', { Properties: { ScheduleExpression: cron } });
  expect(Object.keys(rules)).toHaveLength(1);
  return Object.values(rules)[0].Properties;
}

describe('GitHubOidcStack', () => {
  it('POSTs to the generate workflow dispatch endpoint', () => {
    template.hasResourceProperties('AWS::Events::ApiDestination', {
      InvocationEndpoint:
        'https://api.github.com/repos/owner/repo/actions/workflows/generate-matches-and-email-html.yml/dispatches',
      HttpMethod: 'POST'
    });
  });

  it('authenticates with the token from Secrets Manager, never plain text', () => {
    const connections = Object.values(template.findResources('AWS::Events::Connection'));
    expect(connections).toHaveLength(1);
    const apiKey = JSON.stringify(connections[0].Properties.AuthParameters.ApiKeyAuthParameters);
    expect(apiKey).toContain('Authorization');
    expect(apiKey).toContain(
      'Bearer {{resolve:secretsmanager:jbaranski/majorleaguesoccer-today:SecretString:jbaranski/majorleaguesoccer-today::}}'
    );
  });

  it('dispatches the morning run at 09:00 UTC with send_email=true', () => {
    const target = dispatchRule('cron(0 9 * * ? *)').Targets[0];
    expect(JSON.parse(target.Input)).toEqual({ ref: 'main', inputs: { send_email: 'true' } });
  });

  it('dispatches the evening run at 21:00 UTC with send_email=false', () => {
    const target = dispatchRule('cron(0 21 * * ? *)').Targets[0];
    expect(JSON.parse(target.Input)).toEqual({ ref: 'main', inputs: { send_email: 'false' } });
  });

  it('retries failed dispatches, with no dead-letter queue', () => {
    for (const cron of ['cron(0 9 * * ? *)', 'cron(0 21 * * ? *)']) {
      const target = dispatchRule(cron).Targets[0];
      expect(target).toMatchObject({
        RetryPolicy: { MaximumRetryAttempts: 3, MaximumEventAgeInSeconds: 3600 },
        HttpParameters: { HeaderParameters: { Accept: 'application/vnd.github+json' } }
      });
      expect(target.DeadLetterConfig).toBeUndefined();
    }
    template.resourceCountIs('AWS::SQS::Queue', 0);
  });

  it('emails when either rule has a failed invocation', () => {
    template.resourceCountIs('AWS::CloudWatch::Alarm', 1);
    const alarm = Object.values(template.findResources('AWS::CloudWatch::Alarm'))[0].Properties;
    const metricNames = alarm.Metrics.filter((m: { MetricStat?: unknown }) => m.MetricStat).map(
      (m: { MetricStat: { Metric: { MetricName: string } } }) => m.MetricStat.Metric.MetricName
    );
    expect(metricNames).toEqual(['FailedInvocations', 'FailedInvocations']);
    expect(alarm.AlarmActions).toHaveLength(1);
    template.hasResourceProperties('AWS::SNS::Subscription', { Protocol: 'email', Endpoint: 'alerts@example.com' });
  });

  it('creates the GitHub OIDC provider natively, with no Lambda', () => {
    template.resourceCountIs('AWS::Lambda::Function', 0);
    template.resourceCountIs('Custom::AWSCDKOpenIdConnectProvider', 0);
    template.hasResourceProperties('AWS::IAM::OIDCProvider', {
      Url: 'https://token.actions.githubusercontent.com',
      ClientIdList: ['sts.amazonaws.com']
    });
  });

  it('trusts the provider by its fixed ARN', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Principal: {
              Federated: {
                'Fn::Join': [
                  '',
                  [
                    'arn:',
                    { Ref: 'AWS::Partition' },
                    ':iam::111111111111:oidc-provider/token.actions.githubusercontent.com'
                  ]
                ]
              }
            }
          })
        ]
      }
    });
  });

  it('omits the provider for the migration deploy (-c skipOidcProvider=true)', () => {
    const migration = Template.fromStack(
      new GitHubOidcStack(new App({ context: { skipOidcProvider: 'true' } }), 'MigrationStack', stackProps)
    );
    migration.resourceCountIs('AWS::IAM::OIDCProvider', 0);
    migration.resourceCountIs('AWS::Lambda::Function', 0);
    migration.resourceCountIs('AWS::IAM::Role', 2); // GitHub Actions role + EventBridge invoke role
  });

  it('grants no SES access', () => {
    expect(JSON.stringify(template.toJSON())).not.toMatch(/ses:/);
  });

  it('has no wildcard IAM actions', () => {
    for (const statement of allPolicyStatements()) {
      for (const action of [statement.Action].flat()) {
        expect(action).not.toContain('*');
      }
    }
  });

  it('deletes every resource on stack deletion', () => {
    const resources = template.toJSON().Resources as Record<string, { DeletionPolicy?: string }>;
    for (const [id, resource] of Object.entries(resources)) {
      expect({ id, policy: resource.DeletionPolicy }).toEqual({ id, policy: 'Delete' });
    }
  });
});

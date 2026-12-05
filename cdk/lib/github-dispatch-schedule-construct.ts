import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';

const WORKFLOW_FILE = 'generate-matches-and-email-html.yml';

export interface GitHubDispatchScheduleConstructProps {
  githubOwner: string;
  githubRepo: string;
  githubBranch: string;
  /** Secrets Manager secret holding a GitHub token with Actions read/write on the repo (created outside this stack) */
  githubTokenSecretName: string;
  /** Key inside that secret (key/value secret) whose value is the token */
  githubTokenSecretKey: string;
}

/**
 * Starts the generate workflow on a fixed schedule by calling GitHub's workflow_dispatch API.
 * Replaces the workflow's GitHub cron, which started runs hours late.
 */
export class GitHubDispatchScheduleConstruct extends Construct {
  /** The morning and evening rules, for alarming on failed invocations */
  public readonly rules: events.Rule[];

  constructor(scope: Construct, id: string, props: GitHubDispatchScheduleConstructProps) {
    super(scope, id);

    const githubToken = cdk.SecretValue.secretsManager(props.githubTokenSecretName, {
      jsonField: props.githubTokenSecretKey
    }).unsafeUnwrap();
    // CloudFormation reads the secret only when it creates the connection; to rotate the token later,
    // update the connection itself (see cdk/README.md)
    // No removal-policy setter on Connection/ApiDestination; the stack's RemovalPolicies.of(this).destroy() covers them
    const connection = new events.Connection(this, 'GitHubConnection', {
      connectionName: 'MLSTodayGitHub',
      description: 'GitHub API token for dispatching the MLS Today generate workflow',
      authorization: events.Authorization.apiKey(
        'Authorization',
        cdk.SecretValue.unsafePlainText(`Bearer ${githubToken}`)
      )
    });

    const dispatch = new events.ApiDestination(this, 'GenerateWorkflowDispatch', {
      description: `POSTs a workflow_dispatch for ${WORKFLOW_FILE}`,
      connection,
      endpoint: `https://api.github.com/repos/${props.githubOwner}/${props.githubRepo}/actions/workflows/${WORKFLOW_FILE}/dispatches`,
      httpMethod: events.HttpMethod.POST,
      rateLimitPerSecond: 1
    });

    const dispatchTarget = (sendEmail: boolean) =>
      new targets.ApiDestination(dispatch, {
        event: events.RuleTargetInput.fromObject({
          ref: props.githubBranch,
          inputs: { send_email: String(sendEmail) }
        }),
        headerParameters: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28'
        },
        retryAttempts: 3,
        maxEventAge: cdk.Duration.hours(1)
      });

    // EventBridge rule crons are UTC, same as the GitHub cron they replace:
    // 09:00 UTC = 5:00 AM EDT / 4:00 AM EST, 21:00 UTC = 5:00 PM EDT / 4:00 PM EST
    const morningRule = new events.Rule(this, 'MorningDispatchRule', {
      description: 'Morning fetch, deploy and subscriber email',
      schedule: events.Schedule.cron({ minute: '0', hour: '9' }),
      targets: [dispatchTarget(true)]
    });
    morningRule.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);

    const eveningRule = new events.Rule(this, 'EveningDispatchRule', {
      description: 'Evening fetch and deploy, no email',
      schedule: events.Schedule.cron({ minute: '0', hour: '21' }),
      targets: [dispatchTarget(false)]
    });
    eveningRule.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);

    this.rules = [morningRule, eveningRule];
  }
}

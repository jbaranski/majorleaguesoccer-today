import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as schedulerTargets from 'aws-cdk-lib/aws-scheduler-targets';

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

const EVENT_SOURCE = 'mlstoday.schedule';

/**
 * Starts the generate workflow on a fixed schedule by calling GitHub's workflow_dispatch API.
 * Replaces the workflow's GitHub cron, which started runs hours late.
 *
 * EventBridge Scheduler can't call an API destination directly, so each schedule puts an event on a
 * dedicated bus and a rule on that bus sends it to GitHub: Schedule -> event bus -> rule -> API destination.
 */
export class GitHubDispatchScheduleConstruct extends Construct {
  /** Name of the bus the dispatch rules are on, for alarming on failed GitHub calls */
  public readonly eventBusName = 'MLSTodayDispatch';
  /** Names of the morning and evening rules, for alarming on failed GitHub calls */
  public readonly ruleNames: string[];

  constructor(scope: Construct, id: string, props: GitHubDispatchScheduleConstructProps) {
    super(scope, id);

    const githubToken = cdk.SecretValue.secretsManager(props.githubTokenSecretName, {
      jsonField: props.githubTokenSecretKey
    }).unsafeUnwrap();
    // CloudFormation reads the secret only when it creates the connection; to rotate the token later,
    // update the connection itself (aws events update-connection)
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

    const bus = new events.EventBus(this, 'DispatchBus', {
      eventBusName: this.eventBusName,
      description: 'Carries the scheduled MLS Today workflow dispatches from EventBridge Scheduler to GitHub'
    });

    // Scheduler crons follow America/New_York, so the runs stay at 5:00 AM and 5:00 PM ET across daylight saving.
    // Each schedule puts one event on the bus; the matching rule sends it to GitHub.
    const scheduleDispatch = (id: string, hour: string, sendEmail: boolean, description: string) => {
      const detailType = `${id}Dispatch`;
      new scheduler.Schedule(this, `${id}DispatchSchedule`, {
        description,
        schedule: scheduler.ScheduleExpression.cron({ minute: '0', hour, timeZone: cdk.TimeZone.AMERICA_NEW_YORK }),
        target: new schedulerTargets.EventBridgePutEvents(
          {
            eventBus: bus,
            source: EVENT_SOURCE,
            detailType,
            detail: scheduler.ScheduleTargetInput.fromObject({ send_email: sendEmail })
          },
          { retryAttempts: 3, maxEventAge: cdk.Duration.hours(1) }
        )
      });
      // Fixed name: CloudWatch reports this rule's metrics under its plain name, while its CloudFormation Ref
      // on a custom bus is "<bus>|<rule>"
      const ruleName = `MLSToday${id}Dispatch`;
      new events.Rule(this, `${id}DispatchRule`, {
        ruleName,
        description,
        eventBus: bus,
        eventPattern: { source: [EVENT_SOURCE], detailType: [detailType] },
        targets: [dispatchTarget(sendEmail)]
      });
      return ruleName;
    };

    this.ruleNames = [
      scheduleDispatch('Morning', '5', true, 'Morning fetch, deploy and subscriber email'),
      scheduleDispatch('Evening', '17', false, 'Evening fetch and deploy, no email')
    ];
  }
}

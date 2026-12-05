import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatchActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';

export interface GitHubDispatchAlarmConstructProps {
  eventBusName: string;
  ruleNames: string[];
  alertEmail: string;
}

/**
 * Emails alertEmail when a scheduled workflow dispatch fails after its retries.
 */
export class GitHubDispatchAlarmConstruct extends Construct {
  constructor(scope: Construct, id: string, props: GitHubDispatchAlarmConstructProps) {
    super(scope, id);

    const topic = new sns.Topic(this, 'GitHubDispatchAlertTopic', { enforceSSL: true });
    topic.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);
    topic.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));

    // FailedInvocations counts calls that still failed after the target's retries
    const usingMetrics: Record<string, cloudwatch.IMetric> = {};
    // Rules on a custom bus report metrics with both the EventBusName and RuleName dimensions
    props.ruleNames.forEach((ruleName, i) => {
      usingMetrics[`m${i}`] = new cloudwatch.Metric({
        namespace: 'AWS/Events',
        metricName: 'FailedInvocations',
        dimensionsMap: { EventBusName: props.eventBusName, RuleName: ruleName },
        period: cdk.Duration.minutes(5),
        statistic: 'Sum'
      });
    });
    const failedDispatches = new cloudwatch.MathExpression({
      label: 'Failed GitHub workflow dispatches',
      expression: Object.keys(usingMetrics)
        .map((id) => `FILL(${id}, 0)`)
        .join(' + '),
      usingMetrics,
      period: cdk.Duration.minutes(5)
    });

    const alarm = new cloudwatch.Alarm(this, 'GitHubDispatchFailedAlarm', {
      alarmDescription:
        'A scheduled GitHub workflow dispatch failed after retries (expired token or GitHub outage), ' +
        'so the site refresh, and for the morning run the subscriber email, did not happen.',
      metric: failedDispatches,
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING
    });
    alarm.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);
    alarm.addAlarmAction(new cloudwatchActions.SnsAction(topic));
  }
}

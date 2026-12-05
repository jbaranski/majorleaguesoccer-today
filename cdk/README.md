### Commands

```
npm run build
npm test
npm run prettier:fix
npm run deploy
npm run destroy
```

### Required Env. Variables

```
CDK_AWS_ACCOUNT=
CDK_AWS_REGION=

GITHUB_OWNER=
GITHUB_REPO=
GITHUB_BRANCH=

# Secrets Manager key/value secret holding the GitHub token used to dispatch the generate workflow
GITHUB_DISPATCH_TOKEN_SECRET_NAME=jbaranski/majorleaguesoccer-today
GITHUB_DISPATCH_TOKEN_SECRET_KEY=jbaranski/majorleaguesoccer-today
# Emailed when a scheduled dispatch fails
ALERT_EMAIL=
```

### Workflow schedule

GitHub's cron started `generate-matches-and-email-html` hours late, so two EventBridge rules call GitHub's
`workflow_dispatch` API instead, at 09:00 and 21:00 UTC (5:00 AM/PM EDT, 4:00 AM/PM EST). The morning call sets
`send_email=true`, so `deploy-web` emails subscribers after that deploy.

#### GitHub token

Before the first deploy, create a fine-grained token that never expires and can only run workflows in this repo:

1. GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** →
   **Generate new token** (or go to https://github.com/settings/personal-access-tokens/new).
2. **Token name**: `jbaranski/majorleaguesoccer-today`.
3. **Resource owner**: your account (`GITHUB_OWNER`).
4. **Expiration**: **No expiration**.
5. **Repository access**: **Only select repositories** → this repo (`GITHUB_REPO`).
6. **Permissions** → **Repository permissions** → **Actions**: **Read and write**. Leave everything else at
   **No access** (GitHub adds **Metadata: Read-only** automatically).
7. **Generate token** and copy it (it is shown once).
8. AWS console → **Secrets Manager** → **Store a new secret** → **Other type of secret** → **Key/value**:
   key `jbaranski/majorleaguesoccer-today`, value the token (without `Bearer`). Secret name
   `jbaranski/majorleaguesoccer-today`, description `GitHub token for EventBridge to trigger the daily workflow`.

GitHub revokes a fine-grained token after a year without use; this one is used twice a day.

After deploying, confirm the SNS subscription email sent to `ALERT_EMAIL`. If a dispatch still fails after 3
retries (token revoked, GitHub outage), the alarm emails you.

#### Replacing the token

CloudFormation reads the secret only when it creates the EventBridge connection, so if you ever replace the
token, update both the secret and the connection:

```
aws secretsmanager put-secret-value --secret-id jbaranski/majorleaguesoccer-today \
  --secret-string '{"jbaranski/majorleaguesoccer-today":"<token>"}'
aws events update-connection --name MLSTodayGitHub --authorization-type API_KEY \
  --auth-parameters 'ApiKeyAuthParameters={ApiKeyName=Authorization,ApiKeyValue=Bearer <token>}'
```

### Duplicate email guard

`scripts/send-email.sh` sends every email with a Resend `Idempotency-Key` of
`mlstoday-<daily|test>-<date>-<sha256 of the recipient>`. Resend sends at most one email per key within 24 hours, so a
retried dispatch, a duplicate workflow run or a manual re-run of `send_daily_email` can't email anyone twice for the
same date. A repeat is logged as `Skipped: already sent ...` and doesn't fail the run.

`send_test_email` has **force_resend** ticked by default, so repeated test sends while you iterate aren't skipped.

To send again on purpose, for example after fixing the data, run `send_daily_email` (or `send_test_email`) from the
Actions tab with **force_resend** ticked. That appends `-force-<GitHub run ID>` to the key. The run ID stays the same
when you re-run a failed attempt, so re-running a partly failed forced send only reaches the recipients it missed.

### One-time migration to the native OIDC provider

The GitHub OIDC provider used to be CDK's Lambda-backed `OpenIdConnectProvider`; it is now `OidcProviderNative` (no
Lambda). IAM allows only one provider per URL, so the old one has to be deleted before the new one is created:

```
npm run deploy -- -c skipOidcProvider=true   # deletes the old provider and its Lambda
npm run deploy                               # creates the native provider
```

The provider ARN is the same before and after, so the GitHub Actions role and the `AWS_ROLE_ARN` secret don't change.
Between the two deploys GitHub Actions can't assume the AWS role, so don't run them around 09:00 UTC, when
`send_daily_email` uses it. After this, always deploy without the flag.

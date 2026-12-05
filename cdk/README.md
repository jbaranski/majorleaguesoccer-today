### Commands

```
npm run build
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
GITHUB_DISPATCH_TOKEN_SECRET_NAME=
GITHUB_DISPATCH_TOKEN_SECRET_KEY=
# Emailed when a scheduled dispatch fails
ALERT_EMAIL=
```

### Workflow schedule

GitHub's cron started `generate-matches-and-email-html` hours late, so two EventBridge Scheduler schedules call
GitHub's `workflow_dispatch` API instead, at 5:00 AM and 5:00 PM `America/New_York` (follows daylight saving).
Scheduler can't call GitHub directly, so each schedule puts an event on the `MLSTodayDispatch` bus and a rule there
sends it to GitHub. The morning call sets
`send_email=true`, so `deploy-web` emails subscribers after that deploy.

#### GitHub token

Before the first deploy, create a fine-grained token that never expires and can only run workflows in this repo:

1. GitHub → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** →
   **Generate new token** (or go to https://github.com/settings/personal-access-tokens/new).
2. **Token name**: any name you'll recognize.
3. **Resource owner**: your account (`GITHUB_OWNER`).
4. **Expiration**: **No expiration**.
5. **Repository access**: **Only select repositories** → this repo (`GITHUB_REPO`).
6. **Permissions** → **Repository permissions** → **Actions**: **Read and write**. Leave everything else at
   **No access** (GitHub adds **Metadata: Read-only** automatically).
7. **Generate token** and copy it (it is shown once).
8. AWS console → **Secrets Manager** → **Store a new secret** → **Other type of secret** → **Key/value**:
   any key, value the token (without `Bearer`), any secret name. Put the secret name and key in `cdk/.env`
   (`GITHUB_DISPATCH_TOKEN_SECRET_NAME`, `GITHUB_DISPATCH_TOKEN_SECRET_KEY`).

GitHub revokes a fine-grained token after a year without use; this one is used twice a day.

After deploying, confirm the SNS subscription email sent to `ALERT_EMAIL`. If a dispatch still fails after 3
retries (token revoked, GitHub outage), the alarm emails you.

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
Between the two deploys GitHub Actions can't assume the AWS role, so don't run them around 5:00 AM ET, when
`send_daily_email` uses it. After this, always deploy without the flag.

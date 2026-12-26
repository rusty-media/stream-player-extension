# Release

1. On GitHub, open **Actions**, **Release**, **Run workflow** with the branch `main`, or run `gh workflow run release.yml --ref main`.
   Choose what to raise in the version: `patch`, `minor` or `major` (`-f part=minor`).
   Without the store: untick **Also send it to the Chrome Web Store**, or add `-f store=false`. Nothing starts it by itself.
2. It tests and packs `main`, and makes a draft of the release on GitHub that only you can see. Running it again before you publish brings the
   draft up to date, but keeps its text.
3. Look at the draft under **Releases**, change the text if needed, and choose **Publish release**. Only this makes the tag.
4. The store waits for your approval in the same run. Approve it, and the version goes to the review of the Chrome Web Store, which publishes
   it by itself once it is approved.

The workflow finds the version by itself: the last published one, raised in the chosen part. While there is a draft, its number stays, whatever
was chosen. To give it another one, delete the draft first. The version is only in the packages: the manifest in the repository says `dev` and
is not changed for a release.

The package for the store does nothing on YouTube, see "Sites" in [architecture.md](architecture.md). The one on GitHub is complete.

A job that failed can run again. The store takes each version only once, and no new one while it still reviews another.

Until the steps below are done, there are only drafts on GitHub.

## Set up the store, once

The first version cannot come from the workflow: the store only makes new items by hand.

1. Register at the [developer dashboard](https://chrome.google.com/webstore/devconsole) and switch on 2-step verification.
2. Run `VERSION=<version> scripts/package.sh --store`, choose **Add new item** and upload `dist/…-store.zip`. Do not publish yet.
3. Tab **Package**, **View public key**: put it as one line, without the first and last one, into `key` in `extension/manifest.json`. Then the
   extension has the same ID from the store and from a folder. It is a new ID, so everybody has to install it again.
4. Add `https://<item ID>.chromiumapp.org/` to the redirect addresses of the OAuth client in Google Cloud, and set the consent screen to
   **In production**. Without this nobody can sign in with Google.
5. Fill in **Store listing** and **Privacy**, with a link to a privacy policy, and publish this first version by hand.

## Let the workflow in, once

There is no key or password: Google trusts the job of this repository that runs in the environment `production`.

```bash
PROJECT=<project ID>
REPO=rusty-media/stream-player-extension
gcloud services enable chromewebstore.googleapis.com iamcredentials.googleapis.com sts.googleapis.com --project "$PROJECT"
gcloud iam service-accounts create chrome-web-store --project "$PROJECT"
gcloud iam workload-identity-pools create github --project "$PROJECT" --location global
gcloud iam workload-identity-pools providers create-oidc extension --project "$PROJECT" --location global \
  --workload-identity-pool github --issuer-uri https://token.actions.githubusercontent.com \
  --attribute-mapping "google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition "assertion.repository == '$REPO' && assertion.environment == 'production'"
POOL="$(gcloud iam workload-identity-pools describe github --project "$PROJECT" --location global --format 'value(name)')"
gcloud iam service-accounts add-iam-policy-binding "chrome-web-store@$PROJECT.iam.gserviceaccount.com" --project "$PROJECT" \
  --role roles/iam.workloadIdentityUser --member "principalSet://iam.googleapis.com/$POOL/attribute.repository/$REPO"
echo "$POOL/providers/extension"
```

1. Dashboard, **Account**: add `chrome-web-store@<project ID>.iam.gserviceaccount.com` as the service account.
2. GitHub, **Settings**, **Environments**: make `production`, with yourself as **Required reviewer**, and allow only the branch `main`. Do this
   before the next step: without it, GitHub makes the environment by itself and asks nobody.
3. GitHub, **Settings**, **Secrets and variables**, **Actions**, **Variables** of the repository. None of them is secret:

| Variable | Value |
| --- | --- |
| `CWS_IDENTITY_PROVIDER` | The last line of the commands above, `projects/…/providers/extension` |
| `CWS_SERVICE_ACCOUNT` | `chrome-web-store@<project ID>.iam.gserviceaccount.com` |
| `CWS_PUBLISHER_ID` | Dashboard, **Publisher**, **Settings** |
| `CWS_ITEM_ID` | The ID of the extension. The workflow uses the store once this is set, so set it last |

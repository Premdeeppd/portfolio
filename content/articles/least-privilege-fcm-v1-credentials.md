---
title: "My Push Notification Key Could Read Every Production Secret"
slug: "least-privilege-fcm-v1-credentials"
description: "Learn how to check what a Google service account key can really do, and how to give your push service one that sends pushes and little else."
featured: false
source: "local"
date: "2026-12-02"
updated: "2026-12-02"
---

If your app sends push notifications to Android phones through a service like Expo or OneSignal, that service will ask you for a key from Firebase.

[Expo's](https://docs.expo.dev/push-notifications/fcm-credentials/) and [OneSignal's](https://documentation.onesignal.com/docs/android-firebase-credentials) guides show the quickest way to get one. In the Firebase console's project settings, you open Service accounts and click Generate new private key. Then you upload the JSON file it gives you.

I made one, but before uploading it, I checked what it could do. It could act as any other service account in my project, including the one my production server runs as. That account can read every production secret.

Sending a push needs only one permission. Nothing in that setup shows you how much more the key can do.

By the end of this post, you'll be able to:

- Check everything a service account key can do, including what it can do as other accounts.
- Give your push service a key that can send pushes and little else.
- Create that key even when your organization blocks new keys, without leaving the block off.

# What a Service Account Key Can Do

A service account is an identity for software rather than a person. Its key is a JSON file that lets any program holding it sign in as the account. Google recommends [avoiding these user-managed keys](https://docs.cloud.google.com/iam/docs/best-practices-for-managing-service-account-keys) wherever another method works. A key doesn't expire by default, and [anyone who has it can use it](https://docs.cloud.google.com/iam/docs/best-practices-service-accounts). Afterwards, there's no reliable way to tell who did.

So before you hand a key to anyone, work out what its account can do. In Google Cloud's Identity and Access Management (IAM), an account gets its permissions from roles. A role can be granted on the project, on a folder or organization above it, or on a single resource.

Some roles also let one identity act as another, which Google calls [service account impersonation](https://docs.cloud.google.com/iam/docs/service-account-impersonation). An identity that can impersonate a service account can do whatever that account can do.

The most direct of these roles is Service Account Token Creator (`roles/iam.serviceAccountTokenCreator`). It [lets its holder create short-lived credentials](https://docs.cloud.google.com/iam/docs/service-account-permissions) for a service account, such as OAuth 2.0 access tokens. Google APIs accept those tokens as proof of who is calling.

Workload Identity User, meant for Google Kubernetes Engine workloads, lets its holder get access tokens too. Service Account User lets someone attach the account to a resource such as a VM, whose code then runs as the account.

It also matters where a role is granted. On a single service account, Token Creator reaches only that account. On the project, it reaches [every service account in the project](https://docs.cloud.google.com/iam/docs/best-practices-service-accounts). [Resources inherit the roles granted on their project](https://docs.cloud.google.com/iam/docs/resource-hierarchy-access-control). So this includes accounts created after the grant. Impersonation can also chain from one account to the next, even across projects. The diagram follows a key whose account holds Token Creator on its project.

```mermaid
flowchart TD
  K["Key for service account A"] --> R["Everything A's roles allow"]
  K --> T["A has Token Creator on project"]
  T --> O["Can act as any account there"]
  O --> S["Everything their roles allow"]
```

So a key can do everything that any account in this chain can do.

# The One Permission You Need to Send a Push

On Android, push notifications usually go through Firebase Cloud Messaging (FCM). Its HTTP v1 API [authorizes each send with a short-lived token](https://firebase.google.com/docs/cloud-messaging/auth-server) made from a Google service account. That's why push services ask for the account's key.

Each send is a POST request to `https://fcm.googleapis.com/v1/projects/PROJECT_ID/messages:send`. It carries an OAuth 2.0 access token with the `firebase.messaging` scope. The [API reference](https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages/send) names one IAM permission for it, `cloudmessaging.messages.create` on the project.

Providers' guides name the predefined role Firebase Cloud Messaging API Admin (`roles/firebasecloudmessaging.admin`). As of December 2026, the [IAM reference](https://docs.cloud.google.com/iam/docs/roles-permissions/firebasecloudmessaging) says it can send messages, manage topic subscriptions, list delivery data and read the project. [Braze's guide](https://www.braze.com/docs/developer_guide/platform_integration_guides/android/push_notifications/android/migrating_to_firebase_cloud_messaging) warns against a different role with a similar name, Firebase Cloud Messaging Admin.

Braze also suggests a custom role that holds only the send permission. Check what your provider needs before you narrow it that far. OneSignal, for example, also asks for the Firebase Viewer role.

Keep the sending account in the same project as your Firebase app. FCM itself can [send for another project](https://firebase.google.com/docs/cloud-messaging/auth-server) once that project grants your account the role. But OneSignal requires your app and the key to share a project. Braze has you edit the key's `project_id` when they don't.

## What the Console's Key Can Do Instead

The Firebase console's button makes a key for the `firebase-adminsdk-…` service account. Firebase creates that account when you [create a Firebase project or add Firebase to an existing Google Cloud project](https://firebase.google.com/support/guides/service-accounts). It exists to give credentials to the Admin SDK, Firebase's library for servers.

Firebase's page doesn't list the account's roles. In my project, it held two roles on the whole project, with no condition to limit them. The first was Firebase Admin SDK Administrator Service Agent. Google [describes it](https://docs.cloud.google.com/iam/docs/roles-permissions/firebase) as read and write access to the Firebase products in the Admin SDK, such as Cloud Firestore, Cloud Storage and Authentication. The second was Service Account Token Creator, so the key could act as every service account in the project.

# Four Ways to Give Your Push Sender Access

The table compares four ways to let a push provider, or your own server, sign in to FCM.

| Approach | Can do | New key | Fits when |
|---|---|---|---|
| Admin SDK key | Its roles and all it can act as | Yes | Your server needs the SDK |
| Push-only account | Send pushes, little else | Yes | No suitable key yet |
| Provider's existing key | Its old job and pushes | No | That key does more already |
| Keyless sign-in | Short-lived tokens only | No | Your own server sends |

The first row is the path the guides show, and the one to question. The Admin SDK account exists to read and write your Firebase data. A provider that only sends pushes needs none of that. Your own backend may need it. Even then, on Google's platforms, Firebase [recommends Application Default Credentials](https://firebase.google.com/docs/admin/setup) instead of a key file.

The second row follows the principle of least privilege: give each identity only the access its job needs. Braze's guide has you create an account like this. It costs one more long-lived key, plus a short exception if your organization blocks key creation.

The third row avoids both costs. You give the sending role to the account behind a key the provider already holds, then point the provider at that key. Expo's guide (updated November 2026) describes this under using an existing key. The price is that one key now does two jobs. Replacing or revoking it affects both. It fits when that key already does something at least as sensitive, since a second key would sit with the same provider anyway.

The fourth row removes the key file. Code that runs on Google Cloud as an attached service account gets short-lived credentials without one. [Workload identity federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation) lets code on AWS, Azure, GitHub, GitLab or any OpenID Connect provider trade its own identity for Google credentials. A provider that asks for a JSON file usually supports neither, which leaves the middle two rows.

# How to Check an Account and Hand Over a Push-Only Key

The commands use `PROJECT_ID`, `ACCOUNT_EMAIL` and `ORG_ID` as placeholders.

## Find Everything the Account Can Reach

Start with the account's own roles. This command lists each role granted to the account on the project, with the title of any condition. A blank condition means the role applies to the whole project.

```bash
# list-roles.sh
gcloud projects get-iam-policy PROJECT_ID \
  --flatten="bindings[].members" \
  --filter="bindings.members:serviceAccount:ACCOUNT_EMAIL" \
  --format="table(bindings.role, bindings.condition.title)"
```

Next, look for Token Creator, Workload Identity User or Service Account User in that list. Granted on the project, each of them reaches every service account there. This loop prints the roles of each account.

```bash
# list-all-roles.sh
gcloud iam service-accounts list --project=PROJECT_ID --format="value(email)" |
while read -r sa; do
  echo "[$sa]"
  gcloud projects get-iam-policy PROJECT_ID \
    --flatten="bindings[].members" \
    --filter="bindings.members:serviceAccount:$sa" \
    --format="value(bindings.role)"
done
```

In the output, look for anything you wouldn't give a push provider. That includes secret access such as `roles/secretmanager.secretAccessor`, the right to deploy or run code, database admin roles, and Owner or Editor.

Both commands read only the project's policy. So also check grants on single service accounts, with `gcloud iam service-accounts get-iam-policy`, and grants on folders and the organization. [Policy Analyzer](https://docs.cloud.google.com/policy-intelligence/docs/analyze-iam-policies) can check a whole organization. It has an option that includes impersonation, which Google warns is expensive.

## Give a Narrow Account the Sending Role

Pick an account that holds nothing you'd mind a provider having, or create one for the job. Then grant it the sending role. The commands below do both. For a new account, `ACCOUNT_EMAIL` is the address gcloud prints.

```bash
# grant-fcm-send.sh
# Skip the first command when you reuse an existing account.
gcloud iam service-accounts create fcm-sender \
  --project=PROJECT_ID --display-name="Sends FCM pushes only"

# --condition=None binds the role without a condition.
gcloud projects add-iam-policy-binding PROJECT_ID \
  --member="serviceAccount:ACCOUNT_EMAIL" \
  --role=roles/firebasecloudmessaging.admin \
  --condition=None
```

For the send permission alone, create a custom role with `gcloud iam roles create fcmSendOnly --project=PROJECT_ID --permissions=cloudmessaging.messages.create` and grant that instead. I used the predefined role. Either way, only a real send proves that the role is enough.

## Make a Key While Your Organization Blocks New Keys

A Google Cloud organization can block new service account keys with an organization policy. As of December 2026, Google [blocks key creation by default](https://docs.cloud.google.com/resource-manager/docs/secure-by-default-organizations) in organizations created on or after May 3, 2024. If you need a key while the block is on, lift it on one project, only while you create the key.

The block is a [constraint](https://docs.cloud.google.com/resource-manager/docs/organization-policy/restricting-service-accounts) with two versions. My organization enforced the legacy one, `iam.disableServiceAccountKeyCreation`, which the commands below change. The managed one, `iam.managed.disableServiceAccountKeyCreation`, is changed with the newer `gcloud org-policies` commands. Changing either one needs the Organization Policy Administrator role. A change [can take up to 15 minutes](https://docs.cloud.google.com/resource-manager/docs/organization-policy/creating-managing-policies) to apply. The commands below lift the block, create the key and put everything back.

```bash
# make-one-key.sh
gcloud resource-manager org-policies disable-enforce \
  iam.disableServiceAccountKeyCreation --project=PROJECT_ID

gcloud iam service-accounts keys create fcm-sender.json --iam-account=ACCOUNT_EMAIL

# Delete the project's override, so the organization's block applies again.
gcloud resource-manager org-policies delete \
  iam.disableServiceAccountKeyCreation --project=PROJECT_ID

gcloud resource-manager org-policies describe \
  iam.disableServiceAccountKeyCreation --project=PROJECT_ID --effective

# Drop the admin role if you granted it to yourself for this.
gcloud organizations remove-iam-policy-binding ORG_ID \
  --member="user:$(gcloud config get-value account)" \
  --role=roles/orgpolicy.policyAdmin
```

The `disable-enforce` command writes a policy on the project itself. For an on-or-off constraint like this one, the project's own policy [replaces the value it would inherit](https://docs.cloud.google.com/resource-manager/docs/organization-policy/understanding-hierarchy). So the block is off in that project and nowhere else. On my project, `describe` showed `booleanPolicy: {}` while the block was off, and `enforced: true` once it was back.

## Hand Over the Key and Check What Is Left

Upload the key and delete the local file. Then, next to where the key is stored, write down every job it does.

Next, send a real push and read the provider's delivery report. When a provider accepts a message, that doesn't mean it was delivered. [Expo](https://docs.expo.dev/push-notifications/sending-notifications/) reports what FCM did in a receipt, which it suggests reading about 15 minutes after sending. A bad credential shows up there as `InvalidCredentials`.

Last, list the user-managed keys on every account you touched. This catches any key you decided not to use but haven't deleted.

```bash
# list-keys.sh
gcloud iam service-accounts keys list --iam-account=ACCOUNT_EMAIL --managed-by=user
```

# A Worked Example: A Push Key That Could Read Production Secrets

Examlo is an exam-prep app. Its notifications go through Expo's push service, which needs an FCM v1 key for Android. The production server runs on a VM whose service account lives in the same Google Cloud project as the Firebase app. My organization blocks new keys.

My first setup guide followed the path Expo's guide shows. So I lifted the block and generated a key with the console's button. Before uploading it, I listed the Admin SDK account's roles and found the two described above, `roles/firebase.sdkAdminServiceAgent` and `roles/iam.serviceAccountTokenCreator`. Then I checked the other accounts it could act as through Token Creator. The VM's service account held `roles/secretmanager.secretAccessor` and three other roles. So whoever held the Firebase key could have created an access token for the VM's account. That token could read every production secret in Secret Manager.

I never uploaded that key. I deleted it in Google Cloud and on disk, restored the block and removed the temporary admin role. The effective policy read `enforced: true` again, with no project override left. I had lifted the block at 05:47 UTC on December 2, 2026, and a check at 05:59 confirmed all of it. The unused key existed for about eight of those twelve minutes.

Expo already held a better key: the one for the service account that submits builds to Google Play through EAS Submit. That account had no roles in the Cloud project. Its Play access is granted in Play Console instead. I granted it `roles/firebasecloudmessaging.admin`, now its only role there. Then, in Expo's `eas credentials` command, I chose "Select an existing Google Service Account Key for Push Notifications (FCM V1)" to assign the same key to push.

A test notification then reached a Galaxy S24's notification bar through FCM v1 with that key. For a later send through the same key, the receipt was read about twenty minutes afterwards and reported no failure. No new long-lived key exists, and key creation is still blocked.

The cost is that one key now does two jobs. It could already submit builds to Google Play. So I judged that adding pushes changes little about what a leak would expose. Replacing this key now means reassigning it in two places in Expo.

# Mistakes That Widen What a Key Can Do

The first mistake is to use the console's key without checking what it can do. My own first setup guide said to do that.

A project-level impersonation grant also covers service accounts added after your check. Check again whenever one is added.

If you lift the key-creation block "for a minute" and forget to restore it, the project keeps allowing new keys. An admin role you gave yourself can stay behind the same way. Read both back when you're done.

Deleting the file doesn't delete the key. A key you decided against stays valid until you delete it in Google Cloud. That is also Google's [advice for a compromised key](https://docs.cloud.google.com/iam/docs/best-practices-for-managing-service-account-keys).

An IAM grant [typically takes about 2 minutes to apply, and sometimes 7 or longer](https://docs.cloud.google.com/iam/docs/access-change-propagation). A policy change can take up to 15 minutes. If creating a key fails right after you lift the block, wait a few minutes before you grant yourself broader roles.

Even a push-only key needs protecting. Whoever holds it can send notifications to your users, for example to any topic your app subscribes them to.

# Good Practices

- **Check the account before its key leaves your hands.** List its roles and follow every impersonation grant. Judge the key by the most powerful account it can reach.
- **Give each provider an account built for its job.** For FCM v1, grant `cloudmessaging.messages.create` through Firebase Cloud Messaging API Admin, or a custom role with only that permission.
- **Grant impersonation on single accounts, not on the project.** A project-level grant reaches every account in the project, including ones nobody has created yet.
- **Keep key creation blocked, and close every exception.** Lift the block on one project only, then read the effective policy back. Remove any role you gave yourself for the change.
- **Write down what each key does.** When a key serves two jobs, the list tells the next person both places to replace it.
- **Use no key at all for your own servers.** Attached service accounts on Google Cloud and workload identity federation elsewhere give your code short-lived credentials, with no file to leak.

If your push service asks you for a key from Firebase, check what that key can reach before you upload it. Then give the service an account that can send pushes and little else. I'm building Examlo, a smarter way to learn, prepare, and crack an examination: https://examlo.app.

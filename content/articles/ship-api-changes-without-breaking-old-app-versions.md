---
title: "How to Ship API Changes Without Breaking Old App Versions"
slug: "ship-api-changes-without-breaking-old-app-versions"
description: "Learn which API changes break installed app builds, how to serve old and new builds side by side, and how to force an update without locking anyone out."
featured: false
source: "local"
date: "2026-11-27"
updated: "2026-11-27"
---

When you release a web app, everyone gets the new code on their next page load, so an API change and the screen that reads it arrive together. A mobile app breaks that link. The build calling your API is whatever each person installed, and a new one reaches them only after store review, a staged rollout and their own decision to update, which some people never make.

So every backend release also lands on builds you shipped months ago. Rename a response field and a screen in someone's pocket goes blank. Make a request field required and an old form fails on every submit. When a change can't be made safe, the clean way out is a screen that asks the person to update, and it exists only if that build already contains it.

That caught me when I added a forced update to an exam-prep app whose two released builds had never told the server their version. By the end of this post you'll know which API changes break installed builds, how to keep those builds working, and how to build a minimum-version gate that refuses only the builds you mean to refuse, without signing anyone out.

# Why the Server Always Runs Ahead of the App

The gap between the client versions in use and the server they talk to is called version skew. On the web it lasts as long as an open tab. In a mobile app it lasts as long as people keep an old build. A new build waits for store review, then reaches people in stages: a Google Play [staged rollout](https://support.google.com/googleplay/android-developer/answer/6346149) "reaches only a percentage of your users" until you raise it, and Apple's [phased release](https://developer.apple.com/help/app-store-connect/update-your-app/release-a-version-update-in-phases) spreads an update over seven days among people with automatic updates on. Some people turn automatic updates off altogether.

So the API has to keep serving every build still in use. The general technique for an incompatible change is [parallel change](https://martinfowler.com/bliki/ParallelChange.html), also called expand and contract: expand the interface to serve both the old and the new shape, migrate the clients, then contract by removing the old shape. With a web client the migration is one deploy. With a mobile app it's the store rollout plus everyone who never updates, which makes it the phase you can't hurry. The diagram shows one such change lined up with a mobile release.

```mermaid
flowchart TD
  A["Expand: serve old and new"] --> B["New build waits for review"]
  B --> C["Staged rollout, then the rest"]
  C --> D["Logs show old builds fading"]
  D --> E["Contract: drop the old shape"]
```

One more asymmetry decides when you have to act. The server can refuse an old build at any moment, but only code inside that build can explain the refusal and send the person to the store. A build shipped without an update screen can be cut off but not guided, so a forced-update switch has to go into a build before the one you'll need it for.

# Which Changes Break an Installed Build

Before you choose how to ship a change, sort it by what an installed build will do with it. The table covers the usual changes.

| Change | What an old build does |
|---|---|
| Add a response field | Ignores it, if its decoder skips unknown keys |
| Add an endpoint | Never calls it |
| Add an optional request field with a default | Never sends it, and gets the default |
| Add an enum value | Shows nothing, or fails, if it has no case for it |
| Rename or remove a response field | Finds nothing where it expects data |
| Change a field's type or meaning | Misreads it |
| Make a request field required | Fails validation on every submit |
| Remove an endpoint | Gets a 404 |

The first row hides a condition. A new field is harmless only if the client's decoder ignores what it doesn't know, as Martin Fowler's [Tolerant Reader](https://martinfowler.com/bliki/TolerantReader.html) recommends. Kotlin's kotlinx.serialization, for one, throws on an unknown key unless you turn on [ignoreUnknownKeys](https://kotlinlang.org/api/kotlinx.serialization/kotlinx-serialization-json/kotlinx.serialization.json/-json-builder/ignore-unknown-keys.html), which is off by default, and a build that decodes that way turns every added field into a breaking change. Check how your shipped builds decode before you call a change safe. A new enum value is the same trap in a smaller form.

# Five Ways to Keep Old Builds Working

Once a change would break an installed build, you have five ways to ship it. The table orders them from the one to reach for first to the one to hold back.

| Approach | What an old build sees | Fits when | Cost |
|---|---|---|---|
| Additive change | The old shape, untouched | Almost always | Two shapes until old builds fade |
| Per-client adaptation | The old shape, rebuilt by the server | A shape has to change | A code path per old shape |
| New endpoint or `/v2` | The old endpoint | A large redesign | Two endpoints to run and retire |
| Over-the-air update | New JavaScript after a restart | A JavaScript-only change | Only builds on its runtime version |
| Forced update | An update screen | Nothing else can work | Blocks people until they update |

An additive change is expand and contract on one field: add `dueAt` beside `due`, ship a build that reads `dueAt`, and drop `due` once no build in use reads it. It should be your default. A per-client adaptation is for the change two fields can't carry. The server recognizes old builds, by version or by a capability header the newer build sends, and rebuilds the old shape for them.

Over-the-air updates, such as Expo's EAS Update, shorten skew for JavaScript-only changes without ending it. An update runs only on builds whose [runtime version](https://docs.expo.dev/eas-update/runtime-versions/) matches its own, and by [default](https://docs.expo.dev/versions/latest/sdk/updates/) a phone downloads it at launch and applies it on the next restart. Builds without the updates library never receive one.

A forced update is the only tool that removes an old build, and it also stops people from using your app until they update, so keep it for what nothing else can fix, such as a security hole. On Android, Google Play's [in-app updates](https://developer.android.com/guide/playcore/in-app-updates) offer an immediate, full-screen flow that your update screen can start instead of opening the store page.

# How to Build a Minimum-Version Gate

A minimum-version gate has four parts: each build names itself on every request, the server compares it with a minimum, the app shows a screen when it's refused, and the release order keeps the screen ahead of the need. The code is adapted from the gate I added to a React Native app built with Expo, in front of an Express API.

## Name the Build on Every Request

Send the store version, the one people see, and the platform, because each store gets its own minimum and its own store page. Give any second HTTP client the same headers, since a token refresh is often the first request a returning user makes.

```ts
// api-client.ts
import axios from 'axios';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

// app.json's version, the one the store shows.
const version = Constants.expoConfig?.version;

export const BUILD_HEADERS: Record<string, string> = {
  'X-Client': 'mobile',
  'X-App-Platform': Platform.OS === 'ios' ? 'ios' : 'android',
  ...(version ? { 'X-App-Version': version } : {}),
};

const baseURL = process.env.EXPO_PUBLIC_API_BASE_URL;
export const api = axios.create({ baseURL });
export const refreshClient = axios.create({ baseURL, headers: BUILD_HEADERS });

api.interceptors.request.use((config) => {
  for (const [name, value] of Object.entries(BUILD_HEADERS)) {
    config.headers.set(name, value);
  }
  return config;
});
```

If you ship over-the-air updates, `Constants.expoConfig` is [the config that comes with the update](https://docs.expo.dev/versions/latest/sdk/constants/) while one runs. Under Expo's `appVersion` runtime policy it still names the store build, because an update only reaches builds of its own version. Under another policy, read the native version instead.

The `X-Client` header matters as much as the version. My builds had sent `X-Client: mobile` from the first release for an unrelated reason, and it's the only thing that tells the old, unnamed builds apart from a browser. Log all three headers: they're how you'll know when an old build's traffic is gone.

## Refuse Old Builds in One Place

Put the gate in front of every route, not only the ones you worry about. A build too old to serve is too old for all of it, and whichever request it makes first is how it finds out. Refuse with a status and code nothing else in your API uses, and put what the update screen needs in the body.

```ts
// app-version-gate.ts
import type { NextFunction, Request, Response } from 'express';
import { compareVersions, parseVersion } from './versions';

const POLICY: Record<string, { minimum: string; storeUrl: string | null }> = {
  android: {
    minimum: '1.0.0',
    storeUrl: 'https://play.google.com/store/apps/details?id=com.example.app',
  },
  ios: { minimum: '1.0.0', storeUrl: null }, // not in the App Store yet
};

// What a build from before the version header counts as (see the pitfalls).
const UNNAMED_BUILD = '1.1.0';

export function appVersionGate(req: Request, res: Response, next: NextFunction) {
  // The web is deployed with the API, so only the app is ever refused.
  if (req.get('X-Client')?.toLowerCase() !== 'mobile') return next();
  // Builds from before the headers were all Android.
  const platform = req.get('X-App-Platform')?.toLowerCase() ?? 'android';
  const policy = POLICY[platform];
  const version = parseVersion(req.get('X-App-Version') ?? UNNAMED_BUILD);
  const minimum = policy ? parseVersion(policy.minimum) : null;
  // Anything unreadable goes through: a typo must never lock people out.
  if (!policy || !version || !minimum || compareVersions(version, minimum) >= 0) {
    return next();
  }
  res.status(426).json({
    error: {
      code: 'APP_UPDATE_REQUIRED',
      message: 'This version is out of date. Update the app to carry on.',
      details: { platform, minimumVersion: policy.minimum, storeUrl: policy.storeUrl },
    },
  });
}
```

Mount it ahead of the whole router, as in `app.use('/api/v1', appVersionGate, apiRouter)`, so no route can forget it.

I used 426 Upgrade Required. Strictly, [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.22) defines 426 for a client that has to upgrade to a different protocol, and requires an `Upgrade` header, which this response doesn't send. I chose it because nothing else in the API returns it, so the app can't confuse it with the 403 it gets for a paid feature. A 403 or 410 with its own error code works as well, as long as the client matches on the code.

The gate fails open. An unreadable version, an unknown platform or a typo in the minimum lets the request through, because refusing everyone by mistake is worse than refusing no one for a day, and a unit test that parses every configured minimum catches the typo first. Write the message for builds that predate the update screen: if they show server error messages at all, that sentence is all those people will see.

Compare versions as numbers, because as text `1.10.0` sorts before `1.9.0`. These helpers are unchanged from the shipped service. Anything they can't read, such as `1.2.0-beta`, comes back as `null` and goes through.

```ts
// backend/src/modules/appVersion/appVersion.service.ts
/** `1`, `1.1` or `1.1.0`. */
const VERSION = /^(\d{1,5})(?:\.(\d{1,5}))?(?:\.(\d{1,5}))?$/;

type Version = [number, number, number];

export function parseVersion(raw: string): Version | null {
  const match = VERSION.exec(raw.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

/** Negative when `a` is older than `b`, zero when they are the same version. */
export function compareVersions(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
```

I kept the minimum as a constant in code, so raising it takes a reviewed change and a deploy. A database setting or remote config could change it without a deploy, which is faster in an emergency, but nobody reviews or tests that change.

## Show the Update Screen Without Signing Anyone Out

On the client, one response interceptor checks every failed request for the refusal and stores the policy it carries. The root component draws the update screen over the whole app once that's set, then unmounts the navigator so nothing underneath keeps calling the API.

The trap is the token refresh. Refresh code often treats any failure as a dead session and clears it, so a returning user refused for being too old is signed out and has to sign in again after updating. The refusal says nothing about the session, so check for it before clearing anything. This is the client side, adapted and trimmed from the shipped API client.

```ts
// update-required.ts
import axios from 'axios';
import { create } from 'zustand';
import { api, refreshClient } from './api-client';
import { clearSession, readRefreshToken } from './session';

type Policy = { platform: string; minimumVersion: string; storeUrl: string | null };

// Once this is set, the root draws the update screen over everything.
export const useUpdateRequired = create(() => ({ policy: null as Policy | null }));

export function noticeUpdateRequired(error: unknown): boolean {
  const res = axios.isAxiosError(error) ? error.response : undefined;
  if (res?.status !== 426) return false;
  if (res.data?.error?.code !== 'APP_UPDATE_REQUIRED') return false;
  useUpdateRequired.setState({ policy: res.data.error.details });
  return true;
}

// Any request can be the one that learns it, so check every failure.
api.interceptors.response.use(undefined, (error) => {
  noticeUpdateRequired(error);
  return Promise.reject(error);
});

export async function refreshSession(): Promise<string> {
  try {
    const refreshToken = await readRefreshToken();
    const { data } = await refreshClient.post('/auth/refresh', { refreshToken });
    return data.accessToken;
  } catch (error) {
    // Too old is not signed out: keep the session for the updated build.
    if (!noticeUpdateRequired(error)) await clearSession();
    throw error;
  }
}
```

A signed-out user may not make a single request until they try to sign in, so have the app ask a public endpoint, behind the same gate, once at launch. Don't hold the launch for the answer, or a slow network delays every launch. Let the screen fade in whenever the refusal arrives. The diagram follows a build that falls below a raised minimum, from the refusal to the update.

```mermaid
flowchart TD
  A["Minimum raised to 1.3.0"] --> B["App 1.2.0 makes any request"]
  B --> C["API refuses: 426 and policy"]
  C --> D["Update screen, session kept"]
  D --> E["Person installs 1.3.0"]
  E --> F["App opens signed in"]
```

## Release in the Right Order

The order of a release is what keeps the server ahead of every build.

1. Release the server first, compatible with every build in use. The build you submit for review will be talking to your production API.
2. Roll the new build out in stages.
3. Watch which versions still call, from the version header in your logs.
4. Raise a minimum only if you must, and only once the rollout has reached everyone. On Google Play a staged rollout offers the new version to only some users, so a raised minimum would send the rest to a store page with nothing newer. Apple's phased release lets anyone update by hand.
5. Remove the compatibility code last, once your logs show the old builds have gone.

# A Worked Example: Two Builds That Never Named Themselves

I added this gate to Examlo, an exam-prep app with a web app, an Express API and a React Native app on Google Play. Two Android builds, 1.0.0 and 1.1.0, were in people's hands, and neither sent its version. The API's only shim folded shared question stems back into the question text for builds that didn't announce the feature in an `X-Client-Features` header, and its own comment said the API could not tell one app version from another. The app doesn't validate responses at runtime, so added fields were already safe for it.

From 1.2.0 the app sends both headers on its two HTTP clients, and the gate sits in front of the whole API, right after the rate limiter. Both minimums start at 1.0.0, so it refuses nobody until someone decides it should. A refused build fades in the screen below and keeps its session.

![A full-screen update prompt with one sentence and an Update button](/content-images/articles/ship-api-changes-without-breaking-old-app-versions-1.png)

The version policy has 16 unit tests, and the backend's full suite (3,302 tests at the time) passed with the gate in place. Against a private copy of the API, a token refresh claiming version 0.9.0 got the 426 with the policy in its details, while a mobile request with no version header and a web request with an old one both got through. A refresh from 1.1.0 with an invalid token still got the ordinary 401.

To see the screen without shipping an old build, I put a small proxy between an Android emulator and a private API. It rewrote `X-App-Version` to 0.9.0 whenever a flag file existed, so I could switch the refusal on and off while the app ran, and I recorded the screen frame by frame. Normal use worked with the gate off. Refused mid-session, the screen faded in over the live tab, and refused at launch, the launch screen faded into it. With the gate off again, the test account was still signed in. I haven't tried iOS, a real phone or a store build yet.

The change is merged but not released. The server side goes out with the next backend release, and the app side with the 1.2.0 store build, which also brings over-the-air updates.

# Pitfalls That Lock Out the Wrong People

My first version counted a request without a version header as 1.0.0, the first release. But 1.1.0 had shipped without the header too, so the day the minimum went up to 1.1.0, every 1.1.0 user would have been refused along with the 1.0.0 users it was meant for. A build that doesn't name itself could be any build from before the header, so count it as the newest of them. The cost is that those builds can only be refused together, by a minimum above the newest.

This test pins the rule, unchanged from the shipped spec. In it, `raiseAndroid` sets the minimum for one test, `app('1.0.5')` is a build that names itself, and `unnamed()` is a mobile request without the version headers.

```ts
// backend/test/appVersion/appVersion.spec.ts
describe('updateRequiredFor, with Android raised to 1.1.0', () => {
  it('refuses a 1.0.x build that names itself', () => {
    raiseAndroid('1.1.0');
    expect(updateRequiredFor(app('1.0.5'))?.minimumVersion).toBe('1.1.0');
  });

  it('serves a build without the headers, because it may be 1.1.0', () => {
    raiseAndroid('1.1.0');
    expect(updateRequiredFor(unnamed())).toBeNull();
  });
});
```

Builds from before the gate also run the old refresh code, which clears the session on any failure, so refusing them signs their users out. Know that before you raise a minimum above them.

Giving two store builds the same version number defeats the gate, because no minimum can refuse one without the other. Bump the version on every store build.

# Good Practices

- **Make the server compatible first.** Add new fields beside old ones instead of renaming in place, and keep the old shape until your logs say no build reads it.
- **Name the build on every request, from the first release.** Send the version and the platform from every HTTP client and keep them in your request logs, because a build that ships without them can never be told apart from its neighbors.
- **Ship the update screen before you need it.** The server can refuse any build, but only a build that contains the screen can explain the refusal and keep the person signed in.
- **Count unnamed builds as the newest they could be.** Treating them as the oldest locks out builds you meant to keep serving.
- **Fail open, and test the policy itself.** Let unreadable versions through, compare versions as numbers, and keep a test that every configured minimum parses.

You can't make every phone update the moment your server does. You can keep the server working for the phones that don't, and make sure that on the day you have to move them, the app already knows how to ask. I'm building Examlo, a smarter way to learn, prepare, and crack an examination: https://examlo.app.

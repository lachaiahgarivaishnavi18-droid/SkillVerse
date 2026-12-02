# Skillverse

Skillverse is an offline-first Flutter learning app for Android. It includes a course catalog, structured lessons and practice files, topic quizzes, resumable timed exams, interview practice, learning goals, projects, and course completion PDFs.

## Install the private Android beta

The Phase 10 candidate is Skillverse **1.0.0, build 2** with Android package ID `com.learningapp.learning_app`. The APK requires Android API 24 or later, targets API 36, and includes ARM64, ARMv7, and x86-64 builds.

1. Copy the built `app-release.apk` to your Android phone. Open it from Files and allow installs from that source if Android asks.
2. Choose **Update** if Android recognizes the earlier APK. If Android reports a signing conflict, keep the existing install and use a spare test device or obtain an APK signed with the matching key. Uninstalling the existing app or clearing its storage erases local learning data.
3. Launch **Skillverse**, open **Profile → Settings → About Skillverse**, and check the version and build. Follow the [beta tester checklist](docs/tester-release-notes.md).

## What works offline

- Use an existing local or cached account session to browse bundled courses, read lessons, practice, take quizzes, and draft interviews.
- Learning progress, reading position, bookmarked questions, attempts, written responses, projects, goals, and certificate records stay on the current device.
- On builds with the SkillVerse API configured, signing in, creating an account, updating the cloud profile, and fetching live rankings require a connection. Scoring submissions can queue offline and sync when another result is submitted or the leaderboard opens.
- Android can generate certificate PDFs locally. The destination or app you choose to share with may require a connection.

## Feedback and data

Use **Profile → Feedback and privacy** for app bugs, first-lesson observations, and optional diagnostics. The flag button on content opens a separate report with the relevant course, lesson, quiz question, or interview question ID. Reports also include the installed version and build number. Review the report, then copy it only if you want to send it to your tester coordinator or support contact.

After the first saved lesson completion, the completion message offers a one-time, optional feedback action. There is no background event collection, automatic report delivery, or feedback server. Diagnostics are off by default and require explicit confirmation. While enabled they keep account-scoped counts of Flutter framework and unhandled Dart errors on the device. They contain no stack traces, exception messages, routing history, credentials, or written learning content. Turning diagnostics off clears the counts. They cannot measure native crashes, operating-system kills, or errors before Flutter starts.

Cloud builds use Firebase Authentication for accounts. Firestore stores profile names, lesson completions, course reset dates, and scoring records. For scoring, the app submits question IDs with selected multiple-choice indexes or reviewed written-interview completion indicators. The full result history and written text remain local. The server calculates points and ranks. Rankings show names and scores without email addresses.

Signing out ends the local session. Account-scoped drafts, history, and pending scoring submissions remain for the next sign-in on the same device. Clearing app storage in Android Settings removes all local Skillverse accounts and progress on that device. Android backup rules exclude Skillverse shared preferences. Exported documents, copied reports, and information already shared with a recipient have separate lifetimes. A SkillVerse administrator handles deletion of cloud accounts and their associated Firestore records. Cloud deletion does not remove copies already stored on learners' devices.

## Setup and build

Use an Android-capable Flutter SDK compatible with the Dart constraint in `pubspec.yaml`, Android SDK platform tools, and the JDK used by the Android Gradle configuration. Check the toolchain with `flutter doctor -v` and use the repository's locked package versions.

```sh
flutter pub get
flutter analyze
flutter test
dart run tool/validate_curriculum.dart
flutter run
flutter build apk --release
```

The release APK is written to `build/app/outputs/flutter-apk/app-release.apk`. The Android app requests internet access and uses notification and boot permissions for learning reminders. It asks for notification permission when you turn reminders on. Documents use Android's file picker.

### Android signing

If `android/key.properties` exists, Gradle uses the release keystore it points to. Provide `storeFile`, `storePassword`, `keyAlias`, and `keyPassword` in that local file. Use an absolute keystore path or a path relative to `android/`. Keep the keystore and properties file outside source control and away from APK handoffs. When the file is absent, Gradle uses the existing debug signer for private APK testing. Configure a controlled release signer before any public distribution and verify upgrade compatibility before changing the signing identity.

### Firebase and Cloudflare configuration

The connected Android build uses the Firebase project in `android/app/google-services.json`. The Firestore rules grant signed-in users read access to their own profiles and quiz receipts. Cloudflare Workers validates Firebase ID tokens and controls all score writes. Firebase stays on Spark.

Deploy the Firestore rules and the Worker using the authenticated Firebase and Wrangler CLIs. The Worker reads the matching Google service account from its encrypted `FIRESTORE_SERVICE_ACCOUNT` secret. The account needs Firestore data access. Keep the private key out of Flutter, source control, and logs.

```sh
firebase deploy --project skillverse-79ee1 --only auth,firestore:rules,firestore:indexes
node --test worker/index.test.mjs
wrangler deploy --config worker/wrangler.jsonc
flutter build apk --release --dart-define-from-file=config/production.android.json
```

Global rankings cover all time. Weekly rankings start Monday at midnight UTC and monthly rankings start on the first day at midnight UTC. The Worker awards one point per credited question and source, and retries cannot award duplicate points. Cloud accounts sign in with Firebase email and password. The offline build uses local accounts when the API URL is omitted.

The Worker catalog uses answer keys from the existing historical SQL snapshots. Run `node tool/export_worker_catalog.mjs` after updating those snapshots. The Android app does not use the historical database at runtime.

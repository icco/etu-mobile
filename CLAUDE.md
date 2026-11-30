# CLAUDE.md

Etu mobile — React Native journaling app using typed Connect clients from `@icco/etu-proto` over a native gRPC transport to etu-backend.

## Commands

- `pnpm test` / `pnpm test:coverage` (Jest, 50% coverage threshold)
- `pnpm lint` (eslint --fix) and `pnpm typecheck` (tsc --noEmit)
- `pnpm start` (Metro), `pnpm android` / `pnpm ios` to run the app

## Architecture

- `src/api/` — Connect RPC clients. `client.ts` exposes lazy `<service>Client.client` getters;
  call pattern: `<service>Client.client.<method>({...}, { headers: createHeaders(token) })`.
- `src/screens/` — one file per screen.
- `src/api/offlineQueue.ts` — new notes created offline persist in AsyncStorage; `components/OfflineSync.tsx` flushes them.
- `src/reminders/` — local daily reminders via `expo-notifications`.
- `src/context/AuthContext.tsx` — auth state + secure token storage (react-native-keychain).
- `src/navigation/` — single root stack (auth + MainTabs + note screens); deep links use `etu://`.
- Kotlin tests live in `android/app/src/test/` (`cd android && ./gradlew :app:testDebugUnitTest`).
- Tests live in `__tests__/`; `__mocks__/etu-proto.js` stands in for `@icco/etu-proto`
  (add new services there too). `jest.setup.js` mocks react-query, navigation, and native modules.

## Patterns

- `SettingsScreen.tsx` uses an internal section switcher (`activeSection: 'main' | 'apikeys' | 'stats'`)
  instead of extra navigator routes; queries are gated with `enabled` on the active section.
- Proto int64 fields arrive as `bigint` — convert with `Number(...)` at the API layer.

## Configuration

- Env via react-native-config: `GRPC_BACKEND_URL` (native gRPC).
- Android release builds: see README "Android Release Signing". `android/app/build.gradle`
  reads `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` from the env.
  Never touch `android/app/release.keystore` or `keystore.credentials.txt` (gitignored secrets).
- Releases: `.github/workflows/release.yml` runs semantic-release daily, which sets versions, updates CHANGELOG.md and publishes a signed APK.

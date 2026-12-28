# Continuous Deployment tests

Every pull request into `experimental-release` gets a sanity check of 2 to 3 minutes
(`.github/workflows/continuous-deployment-tests.yml`). The results are on the pull request, under Checks.

| Check                    | What it does                                                                                                                                                                | Fails when                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Lint and component tests | code style, `npm run test:voice-follow`                                                                                                                                     | a file has more lint errors than in `lint-known.json`, or a test fails |
| Unit tests               | `npm run test:unit`                                                                                                                                                         | one fails                                                              |
| Accuracy                 | plays short recordings through Voice Autopilot, side by side (table below): the app's own code, speech models and Gurbani database                                          | a number gets worse than in `baseline.json`                            |
| Screens                  | uses the app with real clicks and keys: search, slide settings, scroll mode (must scroll, not jump), slides, Banis, workspaces, next pangti speed, then Autopilot listening | one does not work, or a window has a new error                         |

## Accuracy

| Recording                       | What it guards                                                                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kirtan`                        | 3 minutes of Kirtan: the right Shabad and pangti, in time                                                                                                  |
| `ardas`                         | Kirtan, Ardas, Kirtan: the Waheguru slide goes up, no Shabad opens during the Ardas, and Autopilot finds the Shabad after it                               |
| `katha`                         | katha in the middle of a Shabad: the Waheguru slide goes up and no other Shabad opens                                                                      |
| `announcement`                  | the Fateh and an announcement after Kirtan: no other Shabad opens (today the last Shabad stays up, so "Waheguru slide up after" is the whole announcement) |
| `paath-0`, `paath-4`, `paath-8` | the same read Paath with "Next pangti speed" at Normal, Early and Earliest: each puts the next pangti up when it should, no later and no sooner            |

The numbers: right Shabad on screen, wrong Shabad on screen, nothing on screen, how long a Shabad takes
to come up, right pangti on screen, and how late a pangti comes. For Ardas and katha also how soon the
slide goes up and whether a Shabad opened during it. Time is the recording's time,
so every run gives the same numbers. The small allowances are in `check.js`.

**It got better:** the check prints the new numbers. Put them in `baseline.json`, so they stay.

**It got worse, and that is right** (another gain is worth it): put the new numbers in `baseline.json` and
say why in the pull request.

A few short recordings show that something broke. They do not show that a change is good: that takes the
full benchmark. **Never tune Voice Autopilot to them.**

The recordings are from the Train part of GurbaniAutopilotBench, never from Test. The keys hold database
IDs and times only, no Gurbani text.

## Claude's review

After the checks, Claude reads the change and posts a review. It approves only if it found nothing
blocking, every check passed, the author can write to this repository, and no workflow, check, packaging,
`package.json` or AI-instruction file is touched (`.github/claude-review/post.js`). It never merges.

It needs the secret `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `ANTHROPIC_API_KEY`; without
one it does nothing. To approve and not only comment, it needs Settings > Actions > General > "Allow GitHub
Actions to create and approve pull requests".

## Pull requests from a fork

The recordings may not leave Khalis Foundation, so a fork's pull request cannot have them: Accuracy
fails with a message, and Screens leaves out the listening. Push the branch to this repository instead.
For the same reason, never put a recording in the Actions cache or in an artifact.

## On your own computer

```bash
python3 test/ci/fetch_models.py
test/ci/fetch.sh database .ci/user-data
VF_HF_TOKEN=... test/ci/fetch.sh clip kirtan
VF_BANIDB_USER_DATA=$PWD/.ci/user-data \
  node test/ci/replay.js .ci/kirtan.wav test/ci/clips/kirtan.json .ci/out/kirtan.json
node test/ci/check.js kirtan .ci/out/kirtan.json      # --update writes baseline.json
# the speed goes last: node test/ci/replay.js .ci/paath.wav test/ci/clips/paath.json .ci/out/paath-8.json 8
npm run build-css && npm run build-js
node test/ci/screens.js .ci/user-data .ci/kirtan.wav test/ci/clips/kirtan.json
```

## A new speech model

`models.txt` must hold the same SHA-256 values as `build-windows.yml`. The models come out of the latest
public experimental installer, so a new one can be measured here once a release holds it.

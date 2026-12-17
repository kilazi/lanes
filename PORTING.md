# Porting changes from a private fork

Lanes started as a private dashboard. Improvements made there come here as **new, generic code**, never as a copy of private files or history.

## Rules

1. **Port the idea, not the file.** Rewrite the change against this codebase. Do not copy prompts, notes, logs, card caches or any data file.
2. **Anything specific becomes a setting with a neutral default.** Machine names, folders, hostnames, time zones, model names, people's names and product names go into `~/.lanes/config.json` (see `src/config.js`), or are dropped.
3. **No secrets, ever.** Tokens, passwords and keys are read from files under `~/.lanes/` or from environment variables at run time. They are never written into code, tests or docs.
4. **Tests use fakes.** New behaviour gets a test in `test/` with the fake agent CLIs (`test/fixtures/fake-agent.js`), not a real session.
5. **The leak gate must pass** before every push:

   ```sh
   LEAK_WORDS_FILE=/path/outside/the/repo/leak-words.txt npm run leak-gate
   npm test
   ```

   `leak-words.txt` is your private list (names, hostnames, passwords, client names), one per line. It stays outside the repo. The CI workflow in `ci/` runs the same gate with the list from the `LEAK_WORDS` repository secret on every push and pull request, once it is enabled.

## Checklist for one port

- [ ] Change rewritten in `src/` or `web/`, generic
- [ ] New settings documented in the README "Settings" block
- [ ] Test added or updated, `npm test` passes on your machine
- [ ] Leak gate passes with your private word list
- [ ] Commit message says what changed for users, not where it came from
